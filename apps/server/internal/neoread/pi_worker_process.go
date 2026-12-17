package neoread

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"neoread.local/server/internal/runtimeenv"
)

type piWorkerProcess struct {
	rpc    piRPC
	ctx    context.Context
	cancel context.CancelFunc
	cmd    *exec.Cmd
	work   string
	input  io.WriteCloser
	output io.ReadCloser
	frames *piOutputReader
	reaped chan struct{}
	log    *piWorkerLog
	// Work reaps the worker separately from stdout so inherited handles cannot
	// keep an exited worker in the registry.
	exited <-chan error
}

const (
	piWorkerLogLines     = 2000
	piWorkerLogLineBytes = 16 << 10
)

// piWorkerLog keeps what Pi, its extensions and MCP servers print, verbatim.
// They report problems only as text; the diagnostic store removes only the
// configured secrets from these lines. Each process keeps a bounded count.
type piWorkerLog struct {
	mu      sync.Mutex
	pid     int
	pending []byte
	lines   int
	dropped int
}

func (l *piWorkerLog) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.pending = append(l.pending, p...)
	for {
		end := bytes.IndexByte(l.pending, '\n')
		if end < 0 {
			if len(l.pending) > piWorkerLogLineBytes {
				l.emit("stderr", l.pending)
				l.pending = l.pending[:0]
			}
			return len(p), nil
		}
		l.emit("stderr", l.pending[:end])
		l.pending = l.pending[end+1:]
	}
}

func (l *piWorkerLog) emit(stream string, line []byte) {
	line = bytes.TrimRight(line, "\r")
	if len(bytes.TrimSpace(line)) == 0 {
		return
	}
	if l.lines >= piWorkerLogLines {
		l.dropped++
		return
	}
	l.lines++
	truncated := len(line) > piWorkerLogLineBytes
	if truncated {
		line = line[:piWorkerLogLineBytes]
	}
	slog.Warn("pi.worker.log", "pid", l.pid, "stream", stream, "line", strings.ToValidUTF8(string(line), "\uFFFD"), "truncated", truncated)
}

// finish runs after the process exited: no more stderr writes can arrive.
// mcp.log holds the messages MCP servers sent; the work directory is removed next.
func (l *piWorkerLog) finish(work string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.emit("stderr", l.pending)
	l.pending = nil
	if data, err := os.ReadFile(filepath.Join(work, "mcp.log")); err == nil {
		for _, line := range bytes.Split(data, []byte("\n")) {
			l.emit("mcp", line)
		}
	}
	if l.dropped > 0 {
		slog.Warn("pi.worker.log_dropped", "pid", l.pid, "lines", l.dropped)
	}
}

func startPiWorkerProcess(ctx context.Context, root string, workspace *piWorkspace, args ...string) (*piWorkerProcess, error) {
	node, worker, err := piRuntimePaths()
	if err != nil {
		return nil, err
	}
	if node == "" || worker == "" {
		return nil, generationError(ErrorConfiguration, "pi 运行时不可用，请重新构建或安装 NeoRead")
	}
	work, err := os.MkdirTemp(filepath.Join(root, "ai-work"), "pi-")
	if err != nil {
		return nil, err
	}
	child, cancel := context.WithCancel(ctx)
	process := &piWorkerProcess{ctx: child, cancel: cancel, work: work, reaped: make(chan struct{}), log: &piWorkerLog{}}
	started := false
	defer func() {
		if !started {
			process.abort()
			_ = os.RemoveAll(work)
		}
	}()
	cmd := runtimeenv.CommandContext(child, node, append([]string{worker}, args...)...)
	process.cmd = cmd
	// Node fetch uses the desktop proxy, while local model endpoints stay direct.
	bypass := os.Getenv("no_proxy")
	if bypass == "" {
		bypass = os.Getenv("NO_PROXY")
	}
	bypass = strings.TrimSpace(bypass)
	// Node's fetch recognizes the all-hosts bypass only as a standalone "*".
	if bypass != "*" {
		bypass = strings.Trim(bypass+",localhost,127.0.0.1,[::1]", ",")
	}
	cmd.Dir, cmd.Stderr = work, process.log
	cmd.Env = append(os.Environ(),
		"ELECTRON_RUN_AS_NODE=1",
		"NODE_USE_ENV_PROXY=1",
		"NO_PROXY="+bypass,
		"no_proxy="+bypass,
	)
	if workspace != nil {
		cmd.Env = slices.DeleteFunc(cmd.Env, func(value string) bool {
			key, _, _ := strings.Cut(value, "=")
			return strings.EqualFold(key, "NEOREAD_TOKEN") || strings.EqualFold(key, "PI_CODING_AGENT_DIR")
		})
		cmd.Env = append(cmd.Env, "PI_CODING_AGENT_DIR="+workspace.AgentDir)
	}
	cmd.WaitDelay = 3 * time.Second
	process.input, err = cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	if workspace != nil {
		// Let the Work worker close its Shell and MCP processes before force-kill.
		cmd.Cancel = process.input.Close
		isolatePiProcess(cmd)
		var reader, writer *os.File
		reader, writer, err = os.Pipe()
		if err == nil {
			defer writer.Close()
			process.output, cmd.Stdout = reader, writer
		}
	} else {
		process.output, err = cmd.StdoutPipe()
	}
	if err != nil {
		return nil, err
	}
	if err = cmd.Start(); err != nil {
		return nil, generationError(ErrorConfiguration, "无法启动 pi 运行时")
	}
	process.log.mu.Lock()
	process.log.pid = cmd.Process.Pid
	process.log.mu.Unlock()
	if workspace != nil {
		group, err := attachPiProcessGroup(cmd)
		if err != nil {
			process.abort()
			_ = cmd.Wait()
			slog.Warn("pi.worker.process_group_failed", "pid", cmd.Process.Pid)
			return nil, generationError(ErrorConfiguration, "无法隔离 Work 进程组")
		}
		process.frames = newPiProcessReader(child, process.output, slices.Contains(args, "--resident"))
		exited := make(chan error, 1)
		process.exited = exited
		go func() {
			err := cmd.Wait()
			group.kill()
			// Allow pending frames to drain, then close any pipe still held
			// open by a detached process outside the group.
			select {
			case <-process.frames.done:
			case <-time.After(250 * time.Millisecond):
				_ = process.output.Close()
			}
			exited <- err
		}()
	} else {
		process.frames = newPiProcessReader(child, process.output, slices.Contains(args, "--resident"))
	}
	started = true
	return process, nil
}

func (p *piWorkerProcess) abort() {
	p.cancel()
	if p.input != nil {
		_ = p.input.Close()
	}
	if p.output != nil {
		_ = p.output.Close()
	}
}

// Only the owner of the process waits and removes its directory.
func (p *piWorkerProcess) wait() error {
	defer close(p.reaped)
	defer p.cancel()
	defer os.RemoveAll(p.work)
	defer p.output.Close()
	<-p.frames.done
	_ = p.input.Close()
	var err error
	if p.exited != nil {
		err = <-p.exited
	} else {
		err = p.cmd.Wait()
	}
	p.log.finish(p.work)
	return err
}
