package neoread

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"
)

var piCapabilities = []string{"multiplex", "checkpoints", "history", "approval", "items", "translation"}
var errPiHistoryMiss = errors.New("pi history cache miss")
var errInvalidPiFrame = generationError(ErrorProtocol, "Pi Agent Server 返回无效帧")

type piRoute struct {
	Thread  string `json:"threadId"`
	Turn    string `json:"turnId"`
	Attempt string `json:"attemptId"`
}
type piFrame struct {
	ID     string `json:"id,omitempty"`
	Method string `json:"method,omitempty"`
	Params any    `json:"params,omitempty"`
	Result any    `json:"result,omitempty"`
	Error  any    `json:"error,omitempty"`
}
type piReply struct {
	piRoute
	Content  []any  `json:"content,omitempty"`
	Decision string `json:"decision,omitempty"`
	Code     string `json:"code,omitempty"`
}
type piHint struct {
	binding, revision string
	size              int
	digest            [32]byte
}
type piRPC struct {
	mu     sync.Mutex
	routes map[string]*piInbox
	hints  map[string]piHint
	writes chan piWrite
}
type piWrite struct {
	ctx   context.Context
	frame piFrame
	done  chan error
}

func (p *piWorkerProcess) initialize(ctx context.Context, resident bool) error {
	key := id()
	frame := piFrame{ID: key, Method: "initialize", Params: map[string]any{"versions": []int{2}, "capabilities": piCapabilities}}
	if err := json.NewEncoder(p.input).Encode(frame); err != nil {
		return err
	}
	line, err := p.frames.next(ctx)
	if err != nil {
		return err
	}
	var hello struct {
		ID     string
		Result struct {
			Version      int
			Capabilities []string
		}
		Error json.RawMessage
	}
	if json.Unmarshal(line, &hello) != nil || hello.ID != key || hello.Result.Version != 2 || hello.Error != nil || !slices.Equal(hello.Result.Capabilities, piCapabilities) {
		slog.Warn("pi.rpc.incompatible", "version", hello.Result.Version, "pid", p.cmd.Process.Pid)
		return generationError(ErrorProtocol, "Pi Agent Server 协议或能力不兼容")
	}
	p.rpc.routes = make(map[string]*piInbox)
	p.rpc.hints = make(map[string]piHint)
	p.rpc.writes = make(chan piWrite, 32)
	go p.writeLoop()
	if resident {
		go p.dispatch()
	}
	return nil
}

// Only this loop touches stdin. A cancelled writer never closes a sibling's pipes.
func (p *piWorkerProcess) writeLoop() {
	encoder := json.NewEncoder(p.input)
	for {
		select {
		case <-p.ctx.Done():
			return
		case w := <-p.rpc.writes:
			if err := w.ctx.Err(); err != nil {
				w.done <- err
				continue
			}
			err := encoder.Encode(w.frame)
			w.done <- err
			if err != nil {
				p.abort()
				return
			}
		}
	}
}
func (p *piWorkerProcess) send(ctx context.Context, frame piFrame) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	w := piWrite{ctx: ctx, frame: frame, done: make(chan error, 1)}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-p.ctx.Done():
		return io.ErrClosedPipe
	case p.rpc.writes <- w:
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-p.ctx.Done():
		return io.ErrClosedPipe
	case err := <-w.done:
		return err
	}
}
func (p *piWorkerProcess) subscribe(route piRoute) *piInbox {
	inbox := &piInbox{piRoute: route, ready: make(chan struct{}, 1), closed: make(chan struct{})}
	inbox.stop = context.AfterFunc(p.ctx, inbox.close)
	p.rpc.mu.Lock()
	p.rpc.routes[route.Attempt] = inbox
	p.rpc.mu.Unlock()
	return inbox
}
func (p *piWorkerProcess) detach(route piRoute, settled bool) {
	p.rpc.mu.Lock()
	inbox := p.rpc.routes[route.Attempt]
	delete(p.rpc.routes, route.Attempt)
	p.rpc.mu.Unlock()
	if inbox.stop() {
		inbox.close()
	} else {
		<-inbox.closed
	}
	if !settled {
		ctx, cancel := context.WithTimeout(p.ctx, 2*time.Second)
		defer cancel()
		_ = p.send(ctx, piFrame{Method: "turn/interrupt", Params: route})
	}
}
func decodePiFrame(line []byte) (piEvent, error) {
	var f struct {
		ID, Method            string
		Params, Result, Error *piEvent
	}
	invalid := errInvalidPiFrame
	if json.Unmarshal(line, &f) != nil {
		return piEvent{}, invalid
	}
	var e *piEvent
	switch {
	case f.Params != nil && f.Result == nil && f.Error == nil:
		e = f.Params
		switch f.Method {
		case "thread/checkpoint":
			e.Type = "checkpoint"
		case "workspace/operation":
			e.Type = "workspace_operation"
		case "item/text/delta":
			e.Type = "draft"
		default:
			if !strings.HasPrefix(f.Method, "item/") {
				return piEvent{}, invalid
			}
			e.Type = strings.TrimPrefix(f.Method, "item/")
			if e.Type == "complete" || e.Type == "error" {
				return piEvent{}, invalid
			}
		}
		callback := e.Type == "tool" || e.Type == "checkpoint" || e.Type == "approval" || e.Type == "workspace_operation"
		if callback != (f.ID != "") {
			return piEvent{}, invalid
		}
		e.rpcID = f.ID
	case f.Method == "" && f.Params == nil && (f.Result != nil) != (f.Error != nil):
		if f.Result != nil {
			e = f.Result
			e.Type = "complete"
		} else {
			e = f.Error
			e.Type = "error"
		}
		if f.ID != e.Attempt {
			return piEvent{}, invalid
		}
	default:
		return piEvent{}, invalid
	}
	if e.Attempt == "" || e.Thread == "" || e.Turn == "" || e.Seq < 1 || e.ItemID == "" {
		return piEvent{}, invalid
	}
	return *e, nil
}
func (p *piWorkerProcess) dispatch() {
	for {
		line, err := p.frames.next(p.ctx)
		if err != nil {
			return
		}
		e, err := decodePiFrame(line)
		if err != nil {
			slog.Warn("pi.rpc.invalid_frame", "pid", p.cmd.Process.Pid)
			p.abort()
			return
		}
		p.rpc.mu.Lock()
		inbox := p.rpc.routes[e.Attempt]
		p.rpc.mu.Unlock()
		if inbox != nil {
			inbox.push(e, line)
		}
	}
}
func (p *piWorkerProcess) next(ctx context.Context, inbox *piInbox) (piEvent, error) {
	if inbox == nil {
		line, err := p.frames.next(ctx)
		if len(line) > 0 && err != nil {
			return piEvent{}, io.ErrUnexpectedEOF
		}
		if err != nil {
			return piEvent{}, err
		}
		return decodePiFrame(line)
	}
	for {
		if err := ctx.Err(); err != nil {
			return piEvent{}, err
		}
		if p.ctx.Err() != nil {
			return piEvent{}, io.ErrUnexpectedEOF
		}
		if e, ok, err := inbox.pop(); ok || err != nil {
			return e, err
		}
		select {
		case <-ctx.Done():
			return piEvent{}, ctx.Err()
		case <-p.ctx.Done():
			return piEvent{}, io.ErrUnexpectedEOF
		case <-inbox.ready:
		}
	}
}

// The digest is local to this process; revisions are opaque tokens issued by Node.
// Compare the exact accepted prefix, not just its length, last ID or model.
func (p *piWorkerProcess) history(req piRequest) (piRequest, map[string]string) {
	p.rpc.mu.Lock()
	hint := p.rpc.hints[req.thread]
	delete(p.rpc.hints, req.thread)
	p.rpc.mu.Unlock()
	meta := map[string]string{"mode": "full", "binding": req.binding}
	if hint.binding != req.binding || hint.size == 0 {
		return req, meta
	}
	raw, _ := json.Marshal(req.Entries)
	if len(raw) < hint.size+1 || sha256.Sum256(raw[:hint.size]) != hint.digest {
		return req, meta
	}
	switch raw[hint.size] {
	case ']':
		req.Entries = nil
	case ',':
		raw[hint.size] = '['
		req.Entries = raw[hint.size:]
	default:
		return req, meta
	}
	meta["mode"] = "append"
	meta["revision"] = hint.revision
	return req, meta
}
func (p *piWorkerProcess) remember(req piRequest, e piEvent) {
	if e.Revision == "" || req.thread == "" {
		return
	}
	raw, _ := json.Marshal(e.Entries)
	size := len(raw) - 1
	if size < 1 {
		return
	}
	hint := piHint{req.binding, e.Revision, size, sha256.Sum256(raw[:size])}
	p.rpc.mu.Lock()
	defer p.rpc.mu.Unlock()
	if len(p.rpc.hints) >= 64 {
		for k := range p.rpc.hints {
			delete(p.rpc.hints, k)
			break
		}
	}
	p.rpc.hints[req.thread] = hint
}
func piEntries(base, delta json.RawMessage, n int) (json.RawMessage, error) {
	delta = bytes.TrimSpace(delta)
	if len(delta) < 2 || delta[0] != '[' || delta[len(delta)-1] != ']' {
		return nil, generationError(ErrorProtocol, "Pi 会话状态无效")
	}
	if n == 0 {
		return delta, nil
	}
	var entries []json.RawMessage
	if n < 0 || json.Unmarshal(base, &entries) != nil || len(entries) != n {
		return nil, generationError(ErrorProtocol, "Pi 会话修订号不匹配")
	}
	if len(delta) == 2 {
		return base, nil
	}
	out := make([]byte, 0, len(base)+len(delta)-1)
	out = append(out, base[:len(base)-1]...)
	out = append(out, ',')
	return append(out, delta[1:]...), nil
}
