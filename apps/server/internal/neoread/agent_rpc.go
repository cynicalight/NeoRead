package neoread

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"time"
	"unicode/utf8"
)

// One process owns one conversation. Only the command loop writes stdout;
// stream events and input can arrive while a model or approval is pending.
type agentCommand struct {
	ID         string `json:"id"`
	Type       string `json:"type"`
	Message    string `json:"message"`
	RunID      string `json:"runId"`
	ApprovalID string `json:"approvalId"`
	Decision   string `json:"decision"`
}

func agentCommands(ctx context.Context, input io.Reader) <-chan agentCommand {
	commands := make(chan agentCommand)
	go func() {
		defer close(commands)
		reader := bufio.NewReaderSize(input, 128<<10)
		for {
			line, err := reader.ReadSlice('\n')
			if len(line) == 0 && err != nil {
				return
			}
			var cmd agentCommand
			if errors.Is(err, bufio.ErrBufferFull) {
				for errors.Is(err, bufio.ErrBufferFull) {
					_, err = reader.ReadSlice('\n')
				}
			} else if !utf8.Valid(line) || json.Unmarshal(line, &cmd) != nil {
				cmd = agentCommand{}
			}
			select {
			case commands <- cmd:
			case <-ctx.Done():
				return
			}
			if err != nil || cmd.Type == "shutdown" {
				return
			}
		}
	}()
	return commands
}

type agentRPC struct {
	*agentConversation
	out       *json.Encoder
	active    agentCommand
	run       ChatRun
	queue     []agentCommand
	approvals map[string]bool
	aborted   bool
	events    chan map[string]any
	finished  chan agentRPCResult
}

type agentRPCResult struct {
	data map[string]any
	err  error
}

func (a *agentConversation) rpc(parent context.Context, out *json.Encoder) error {
	ctx, cancel := context.WithCancel(parent)
	r := &agentRPC{agentConversation: a, out: out, events: make(chan map[string]any), approvals: make(map[string]bool)}
	defer func() {
		cancel()
		if r.finished != nil {
			// Join the cancelled worker before closing its store. Preserve the transport error.
			<-r.finished
		}
	}()
	if err := out.Encode(map[string]any{"type": "ready", "protocolVersion": 1, "sessionId": a.session.ID, "model": a.options.Model}); err != nil {
		return err
	}
	commands := agentCommands(ctx, a.options.RPCInput)
	for commands != nil || r.finished != nil {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case c, ok := <-commands:
			if !ok || c.Type == "shutdown" {
				commands = nil
				if ok {
					if err := r.reply(c, nil, nil); err != nil {
						return err
					}
				}
				// EOF drains accepted work but cannot authorize a pending operation.
				for key := range r.approvals {
					_ = r.decide(ctx, key, "deny")
				}
				continue
			}
			if err := r.command(ctx, c); err != nil {
				return err
			}
		case e := <-r.events:
			switch e["event"] {
			case "approval":
				key := e["id"].(string)
				r.approvals[key] = true
				if commands == nil {
					_ = r.decide(ctx, key, "deny")
				}
			case "approval_end":
				delete(r.approvals, e["id"].(string))
			}
			if err := out.Encode(map[string]any{"type": "event", "id": r.active.ID, "runId": r.run.ID, "data": e}); err != nil {
				return err
			}
		case result := <-r.finished:
			r.finished = nil
			if err := r.finish(ctx, result); err != nil {
				return err
			}
		}
	}
	return nil
}

func (r *agentRPC) reply(c agentCommand, data any, err error) error {
	frame := map[string]any{"type": "response", "id": c.ID, "command": c.Type, "success": err == nil}
	if err != nil {
		frame["error"] = err.Error()
	} else if data != nil {
		frame["data"] = data
	}
	return r.out.Encode(frame)
}

func (r *agentRPC) command(ctx context.Context, c agentCommand) error {
	busy := r.finished != nil
	if len(c.ID) > 128 || c.Type == "" || len(c.Type) > 48 {
		return r.reply(agentCommand{Type: "parse"}, nil, errors.New("无效的 JSONL 命令"))
	}
	var err error
	switch c.Type {
	case "get_state":
		return r.reply(c, map[string]any{"sessionId": r.session.ID, "model": r.options.Model, "isStreaming": busy, "runId": r.run.ID, "turn": r.number, "pendingMessageCount": len(r.queue)}, nil)
	case "prompt", "follow_up":
		if !validAgentPrompt(c.Message) {
			return r.reply(c, nil, errors.New("问题不能为空、含空字符或超过 16000 字节"))
		}
		if !busy {
			return r.start(ctx, c, false)
		}
		if c.Type == "prompt" {
			return r.reply(c, nil, errors.New("正在回答，请等待结果或使用 follow_up"))
		}
		if len(r.queue) >= 16 || r.aborted {
			return r.reply(c, nil, errors.New("当前不能追加问题"))
		}
		if c.ID != "" {
			if c.ID == r.active.ID {
				return r.reply(c, nil, errors.New("重复的请求 ID"))
			}
			for _, queued := range r.queue {
				if queued.ID == c.ID {
					return r.reply(c, nil, errors.New("重复的请求 ID"))
				}
			}
		}
		r.queue = append(r.queue, c)
		return r.reply(c, map[string]bool{"queued": true}, nil)
	case "steer", "abort", "approval_response":
		if !busy || c.RunID != r.run.ID {
			return r.reply(c, nil, errors.New("运行编号无效或已结束"))
		}
		base := r.path + "/runs/" + r.run.ID
		switch c.Type {
		case "steer":
			err = r.client.call(ctx, "POST", base+"/steer", map[string]string{"id": id(), "text": c.Message}, nil)
		case "abort":
			err = r.client.call(ctx, "POST", base+"/cancel", nil, nil)
			if err == nil {
				r.aborted = true
			}
		case "approval_response":
			err = r.decide(ctx, c.ApprovalID, c.Decision)
		}
	default:
		err = errors.New("不支持的命令")
	}
	return r.reply(c, nil, err)
}

func (r *agentRPC) decide(ctx context.Context, key, decision string) error {
	if !r.approvals[key] {
		return errors.New("审批已失效")
	}
	if err := r.client.call(ctx, "POST", r.path+"/runs/"+r.run.ID+"/approvals/"+key, map[string]string{"decision": decision}, nil); err != nil {
		return err
	}
	delete(r.approvals, key)
	if decision == "cancel" {
		r.aborted = true
	}
	return nil
}

func (r *agentRPC) start(ctx context.Context, c agentCommand, queued bool) error {
	start := time.Now()
	run, err := r.begin(ctx, c.Message)
	if err != nil {
		if !queued {
			return r.reply(c, nil, err)
		}
		r.active = c
		return r.finish(ctx, agentRPCResult{err: err})
	}
	r.active, r.run = c, run
	r.finished = make(chan agentRPCResult, 1)
	go func() {
		var result agentRPCResult
		result.err = r.answer(ctx, run, start, func(e map[string]any) error {
			if e["event"] == "done" {
				result.data = e
				return nil
			}
			select {
			case r.events <- e:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		})
		r.finished <- result
	}()
	if queued {
		return nil
	}
	return r.reply(c, map[string]any{"runId": run.ID, "turn": r.number}, nil)
}

func (r *agentRPC) finish(ctx context.Context, result agentRPCResult) error {
	frame := map[string]any{"type": "prompt_result", "id": r.active.ID, "runId": r.run.ID, "status": "completed"}
	if result.err != nil {
		frame["status"], frame["error"] = "error", result.err.Error()
		if r.aborted {
			frame["status"] = "aborted"
		}
	} else {
		frame["data"] = result.data
	}
	if err := r.out.Encode(frame); err != nil {
		return err
	}
	advance := !r.aborted && result.err == nil
	r.active, r.run, r.aborted = agentCommand{}, ChatRun{}, false
	clear(r.approvals)
	for len(r.queue) > 0 {
		c := r.queue[0]
		r.queue = r.queue[1:]
		if advance {
			return r.start(ctx, c, true)
		}
		if err := r.out.Encode(map[string]any{"type": "prompt_result", "id": c.ID, "status": "skipped", "error": "上一轮未完成"}); err != nil {
			return err
		}
	}
	return nil
}
