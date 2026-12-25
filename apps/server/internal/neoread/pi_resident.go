package neoread

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"
)

// The trusted process multiplexes independent attempts. Work never joins it.
type piResidentWorker struct {
	mu      sync.Mutex
	process *piWorkerProcess
	ready   chan struct{}
	cancel  context.CancelFunc
	done    chan struct{}
}

// StartPiWorker starts the resident worker in the background after desktop
// startup. Standalone servers without a configured runtime need no worker.
func (s *Server) StartPiWorker(ctx context.Context) {
	node, worker, err := piRuntimePaths()
	if err != nil || node == "" || worker == "" {
		return
	}
	s.piWorker.start(ctx, s.Store.Root)
}

func (s *Server) runPiGeneration(ctx context.Context, request piRequest, event func(piEvent) error, tool piToolHandler) (piEvent, error) {
	if request.Workspace != nil && request.scopedRoot == nil {
		// Work can load project code and launch MCP servers. Keep it out of the shared process.
		if request.workSession != "" {
			return s.runWorkGeneration(ctx, request, event, tool)
		}
		return runPiWorker(ctx, s.Store.Root, request, event, tool)
	}
	if err := ctx.Err(); err != nil {
		return piEvent{}, err
	}
	process := s.piWorker.acquire()
	if process == nil {
		s.piWorker.mu.Lock()
		ready, done := s.piWorker.ready, s.piWorker.done
		s.piWorker.mu.Unlock()
		if done == nil {
			return runPiWorker(ctx, s.Store.Root, request, event, tool)
		}
		select {
		case <-ctx.Done():
			return piEvent{}, ctx.Err()
		case <-ready:
		case <-done:
		case <-time.After(15 * time.Second):
		}
		process = s.piWorker.acquire()
		if process == nil {
			return piEvent{}, generationError(ErrorUpstream, "Pi Agent Server 尚未就绪")
		}
	}
	return runResidentPi(ctx, s.Store.Root, request, event, tool, process)
}

func runResidentPi(ctx context.Context, root string, request piRequest, event func(piEvent) error, tool piToolHandler, process *piWorkerProcess) (piEvent, error) {
	run := func() (piEvent, error) {
		return exchangePiOperation(ctx, root, "start", request.RunID, request, request.DurableCheckpoints, event, tool, process)
	}
	result, err := run()
	if errors.Is(err, errPiHistoryMiss) {
		return run()
	}
	return result, err
}

func (r *piResidentWorker) start(parent context.Context, root string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.done != nil {
		return
	}
	ctx, cancel := context.WithCancel(parent)
	r.cancel, r.done = cancel, make(chan struct{})
	r.ready = make(chan struct{})
	go r.supervise(ctx, root, r.done)
}

func (r *piResidentWorker) close() {
	r.mu.Lock()
	cancel, done := r.cancel, r.done
	r.mu.Unlock()
	if cancel != nil {
		cancel()
		<-done
	}
}

func (r *piResidentWorker) acquire() *piWorkerProcess {
	r.mu.Lock()
	defer r.mu.Unlock()
	p := r.process
	if p == nil || p.ctx.Err() != nil {
		return nil
	}
	select {
	case <-p.frames.done:
		return nil
	default:
		return p
	}
}

func (r *piResidentWorker) supervise(ctx context.Context, root string, done chan struct{}) {
	defer close(done)
	delay := time.Second
	for ctx.Err() == nil {
		started := time.Now()
		p, err := startPiWorkerProcess(ctx, root, nil, "--resident")
		if err == nil {
			readyCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
			readErr := p.initialize(readyCtx, true)
			cancel()
			if readErr == nil {
				r.mu.Lock()
				r.process = p
				close(r.ready)
				r.mu.Unlock()
				slog.Info("pi.resident.ready", "pid", p.cmd.Process.Pid, "durationMs", time.Since(started).Milliseconds())
				select {
				case <-p.frames.done:
				case <-ctx.Done():
				}
				r.mu.Lock()
				r.process = nil
				r.ready = make(chan struct{})
				r.mu.Unlock()
				cancelled := p.ctx.Err() != nil
				p.abort()
				_ = p.wait()
				slog.Info("pi.resident.exit", "pid", p.cmd.Process.Pid, "cancelled", cancelled, "exitCode", p.cmd.ProcessState.ExitCode())
				if time.Since(started) >= time.Minute {
					delay = time.Second
				}
			} else {
				p.abort()
				_ = p.wait()
				if ctx.Err() == nil {
					slog.Warn("pi.resident.not_ready", "pid", p.cmd.Process.Pid, "durationMs", time.Since(started).Milliseconds())
				}
			}
		} else if ctx.Err() == nil {
			slog.Warn("pi.resident.start_failed", "durationMs", time.Since(started).Milliseconds())
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		delay = min(delay*2, 30*time.Second)
	}
}
