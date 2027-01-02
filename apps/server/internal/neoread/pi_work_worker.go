package neoread

import (
	"context"
	"log/slog"
	"os"
	"strconv"
	"sync"
	"time"
)

// Work keeps one isolated process per side-chat session. Shutdown also waits
// for workers already removed from the map by a mode or workspace change.
type piWorkWorkers struct {
	mu      sync.Mutex
	closed  bool
	workers map[string]*piWorkWorker
	wg      sync.WaitGroup
}

type piWorkWorker struct {
	binding   string
	idle      time.Time
	timer     *time.Timer
	rss       int64
	document  string
	workspace piWorkspace
	cancel    context.CancelFunc
	done      chan struct{}
	process   *piWorkerProcess // published under mu once ready
	busy      bool
}

func (s *Server) runWorkGeneration(ctx context.Context, request piRequest, event func(piEvent) error, tool piToolHandler) (piEvent, error) {
	request.thread = request.workSession
	if request.Workspace.Extensions {
		request.Workspace.mcpRevision = s.mcpRevision()
	}
	w, err := s.workWorkers.acquire(ctx, s.Store.Root, request)
	if err != nil {
		return piEvent{}, err
	}
	result, err := runResidentPi(ctx, s.Store.Root, request, event, tool, w.process)
	s.workWorkers.release(w, result.RSS)
	if request.Workspace.Extensions && err == nil {
		s.mcp.mu.Lock()
		s.mcp.revision, s.mcp.status = request.Workspace.mcpRevision, result.MCP
		s.mcp.mu.Unlock()
	}
	return result, err
}

func (r *piWorkWorkers) acquire(ctx context.Context, root string, request piRequest) (*piWorkWorker, error) {
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	session := request.workSession
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return nil, generationError(ErrorConfiguration, "NeoRead 正在退出")
	}
	if w := r.workers[session]; w != nil {
		if w.busy {
			r.mu.Unlock()
			return nil, generationError(ErrorBusy, "当前会话正在运行")
		}
		if w.binding == request.binding && w.workspace.Directory == request.Workspace.Directory && w.workspace.AgentDir == request.Workspace.AgentDir &&
			w.workspace.mcpRevision == request.Workspace.mcpRevision && w.workspace.Extensions == request.Workspace.Extensions && w.process.ctx.Err() == nil {
			if w.timer != nil {
				w.timer.Stop()
			}
			w.busy = true
			r.mu.Unlock()
			return w, nil
		}
		w.cancel()
	}
	lifetime, stop := context.WithCancel(context.Background())
	w := &piWorkWorker{binding: request.binding, document: request.workDocument, workspace: *request.Workspace, cancel: stop, busy: true, done: make(chan struct{})}
	if r.workers == nil {
		r.workers = make(map[string]*piWorkWorker)
	}
	r.workers[session] = w
	r.wg.Add(1)
	r.mu.Unlock()

	p, err := startPiWork(ctx, lifetime, root, request.Workspace)
	if err != nil {
		r.remove(session, w)
		return nil, err
	}
	r.mu.Lock()
	w.process = p
	r.mu.Unlock()
	go r.watch(session, w)
	if lifetime.Err() != nil {
		return nil, generationError(ErrorConfiguration, "Work 会话已关闭")
	}
	return w, nil
}

func startPiWork(run, lifetime context.Context, root string, workspace *piWorkspace) (*piWorkerProcess, error) {
	started := time.Now()
	p, err := startPiWorkerProcess(lifetime, root, workspace, "--resident", "--work")
	if err != nil {
		return nil, err
	}
	readyCtx, cancel := context.WithTimeout(lifetime, 15*time.Second)
	stop := context.AfterFunc(run, cancel)
	err = p.initialize(readyCtx, true)
	stop()
	cancel()
	if err == nil {
		slog.Info("pi.work.ready", "pid", p.cmd.Process.Pid, "durationMs", time.Since(started).Milliseconds())
		return p, nil
	}
	p.abort()
	_ = p.wait()
	if run.Err() != nil {
		return nil, run.Err()
	}
	slog.Warn("pi.work.not_ready", "pid", p.cmd.Process.Pid, "durationMs", time.Since(started).Milliseconds())
	return nil, generationError(ErrorConfiguration, "无法启动 Work 运行时")
}

func (r *piWorkWorkers) watch(session string, w *piWorkWorker) {
	p := w.process
	select {
	case <-p.frames.done:
	case <-p.ctx.Done():
	}
	cancelled := p.ctx.Err() != nil
	p.abort()
	_ = p.wait()
	slog.Info("pi.work.exit", "pid", p.cmd.Process.Pid, "cancelled", cancelled, "exitCode", p.cmd.ProcessState.ExitCode())
	r.remove(session, w)
}

func (r *piWorkWorkers) remove(session string, w *piWorkWorker) {
	r.mu.Lock()
	if w.timer != nil {
		w.timer.Stop()
	}
	if r.workers[session] == w {
		delete(r.workers, session)
	}
	r.mu.Unlock()
	w.cancel()
	close(w.done)
	r.wg.Done()
}

func piLimit(key string, def int64) int64 {
	n, err := strconv.ParseInt(os.Getenv(key), 10, 64)
	if err == nil && n > 0 {
		return n
	}
	return def
}
func (r *piWorkWorkers) release(w *piWorkWorker, rss int64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	w.busy = false
	if w.process.ctx.Err() != nil {
		return
	}
	w.idle = time.Now()
	w.rss = rss
	idle := w.idle
	w.timer = time.AfterFunc(time.Duration(piLimit("NEOREAD_PI_IDLE_MS", 300000))*time.Millisecond, func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		if !w.busy && w.idle == idle {
			w.cancel()
		}
	})
	for {
		var oldest *piWorkWorker
		var total, count int64
		for _, candidate := range r.workers {
			if candidate.process == nil || candidate.process.ctx.Err() != nil {
				continue
			}
			total += candidate.rss
			count++
			if !candidate.busy && (oldest == nil || candidate.idle.Before(oldest.idle)) {
				oldest = candidate
			}
		}
		if oldest == nil || (count <= piLimit("NEOREAD_PI_WORK_LIMIT", 4) && total <= piLimit("NEOREAD_PI_WORK_BYTES", 768<<20)) {
			break
		}
		oldest.cancel()
	}
}

func (r *piWorkWorkers) closeSession(session string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if w := r.workers[session]; w != nil {
		delete(r.workers, session)
		w.cancel()
	}
}

func (r *piWorkWorkers) closeDocument(document string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for session, w := range r.workers {
		if w.document == document {
			delete(r.workers, session)
			w.cancel()
		}
	}
}

func (r *piWorkWorkers) close() {
	r.mu.Lock()
	r.closed = true
	for _, w := range r.workers {
		w.cancel()
	}
	r.mu.Unlock()
	r.wg.Wait()
}
