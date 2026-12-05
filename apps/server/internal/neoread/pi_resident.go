package neoread

import (
	"context"
	"encoding/json"
	"log/slog"
	"sync"
	"time"
)

// A resident worker runs one generation at a time. Concurrent requests can
// start a private process immediately, so they never queue behind a long turn.
type piResidentWorker struct {
	mu      sync.Mutex
	process *piWorkerProcess
	busy    bool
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
	if err := ctx.Err(); err != nil {
		return piEvent{}, err
	}
	if request.Workspace != nil {
		// Work can load project code and launch MCP servers. Keep it out of the shared process.
		if request.workSession != "" {
			return s.runWorkGeneration(ctx, request, event, tool)
		}
		return runPiWorker(ctx, s.Store.Root, request, event, tool)
	}
	process := s.piWorker.acquire()
	if process == nil {
		return runPiWorker(ctx, s.Store.Root, request, event, tool)
	}
	defer s.piWorker.release(process)
	return exchangePiOperation(ctx, s.Store.Root, "start", request.RunID, request, request.DurableCheckpoints, event, tool, process)
}

func (r *piResidentWorker) start(parent context.Context, root string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.done != nil {
		return
	}
	ctx, cancel := context.WithCancel(parent)
	r.cancel, r.done = cancel, make(chan struct{})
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
	if p == nil || r.busy || p.ctx.Err() != nil {
		return nil
	}
	select {
	case <-p.frames.done:
		return nil
	default:
		r.busy = true
		return p
	}
}

func (r *piResidentWorker) release(p *piWorkerProcess) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.process == p {
		r.busy = false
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
			line, readErr := p.frames.next(readyCtx)
			cancel()
			var event piEvent
			if readErr == nil && json.Unmarshal(line, &event) == nil && event.Version == 1 && event.Type == "ready" && event.RunID == "" {
				r.mu.Lock()
				r.process, r.busy = p, false
				r.mu.Unlock()
				slog.Info("pi.resident.ready", "pid", p.cmd.Process.Pid, "durationMs", time.Since(started).Milliseconds())
				select {
				case <-p.frames.done:
				case <-ctx.Done():
				}
				r.mu.Lock()
				r.process = nil
				r.mu.Unlock()
				cancelled := p.ctx.Err() != nil
				p.abort()
				_ = p.wait()
				slog.Info("pi.resident.exit", "pid", p.cmd.Process.Pid, "cancelled", cancelled, "exitCode", p.cmd.ProcessState.ExitCode())
				if cancelled {
					delay = time.Second
					continue
				}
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
