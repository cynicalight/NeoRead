package neoread

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// AgentOptions contains no credentials. The key is supplied privately to Go.
type AgentOptions struct {
	Provider, Model, Prompt, Workspace, Permission, ConfirmWorkspace, Approval, Library, LibraryOut string
	APIURL, Protocol                                                                                string
	APITools                                                                                        bool
}
type AgentConfirm func(context.Context, string) bool

type agentResponse struct {
	bytes.Buffer
	code    int
	headers http.Header
}

func (w *agentResponse) Header() http.Header  { return w.headers }
func (w *agentResponse) WriteHeader(code int) { w.code = code }

type agentClient struct {
	handler http.Handler
	token   string
}

func (c agentClient) request(ctx context.Context, method, path string, body any, w http.ResponseWriter) error {
	req, err := http.NewRequestWithContext(ctx, method, "http://127.0.0.1"+path, strings.NewReader(jsonText(body)))
	if err != nil {
		return err
	}
	req.RemoteAddr = "127.0.0.1:1"
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")
	c.handler.ServeHTTP(w, req)
	return ctx.Err()
}
func (c agentClient) call(ctx context.Context, method, path string, body, target any) error {
	w := &agentResponse{headers: make(http.Header)}
	if err := c.request(ctx, method, path, body, w); err != nil {
		return err
	}
	if w.code < 200 || w.code >= 300 {
		var failure struct{ Error string }
		if json.Unmarshal(w.Bytes(), &failure) == nil && failure.Error != "" {
			return errors.New(failure.Error)
		}
		return fmt.Errorf("本机请求失败 HTTP %d", w.code)
	}
	if target != nil {
		return json.Unmarshal(w.Bytes(), target)
	}
	return nil
}

// Subscribe to the same authenticated projection as other clients. Never print
// raw Work arguments, provider response bodies or partial tool output.
type agentStream struct {
	agentResponse
	client   agentClient
	ctx      context.Context
	base     string
	output   *json.Encoder
	confirm  AgentConfirm
	terminal bool
	failure  error
}

func (w *agentStream) Flush() {
	if w.failure != nil {
		return
	}
	frame := w.String()
	w.Reset()
	var event, data string
	for _, line := range strings.Split(frame, "\n") {
		if v, ok := strings.CutPrefix(line, "event: "); ok {
			event = v
		}
		if v, ok := strings.CutPrefix(line, "data: "); ok {
			data = v
		}
	}
	switch event {
	case "done":
		w.terminal = true
	case "error":
		var e struct{ Error string }
		if json.Unmarshal([]byte(data), &e) != nil || e.Error == "" {
			e.Error = "运行中断"
		}
		w.failure = errors.New(e.Error)
	case "draft", "delta", "status", "activity":
		w.failure = w.output.Encode(map[string]any{"event": event, "data": json.RawMessage(data)})
	case "tool":
		var v ToolActivity
		if err := json.Unmarshal([]byte(data), &v); err != nil {
			w.failure = err
			return
		}
		w.failure = w.output.Encode(map[string]any{"event": "tool", "id": v.ID, "name": v.Tool, "status": v.Status, "detail": safeToolText(v.Detail), "resources": v.Resources})
	case "approval":
		var a struct {
			ID, Name string
			Args     json.RawMessage
			Deadline time.Time
		}
		if err := json.Unmarshal([]byte(data), &a); err != nil {
			w.failure = err
			return
		}
		decision := "deny"
		ctx, cancel := context.WithDeadline(w.ctx, a.Deadline)
		defer cancel()
		if w.confirm != nil && w.confirm(ctx, fmt.Sprintf("本次允许工具 %q，参数 %q？", a.Name, string(a.Args))) {
			decision = "approve"
		}
		if ctx.Err() != nil {
			decision = "timeout"
		} else if err := w.client.call(w.ctx, "POST", w.base+"/approvals/"+a.ID, map[string]string{"decision": decision}, nil); err != nil {
			w.failure = err
			return
		}
		w.failure = w.output.Encode(map[string]string{"event": "approval", "name": a.Name, "decision": decision})
	}
}
func (w *agentStream) FlushError() error { w.Flush(); return w.failure }

// RunAgent only accepts an explicitly chosen API. Each invocation gets a new
// store; only an explicitly requested, previously absent output directory survives.
func RunAgent(ctx context.Context, o AgentOptions, apiKey string, out io.Writer, confirm AgentConfirm) error {
	start := time.Now()
	if strings.TrimSpace(o.Model) == "" || len(o.Model) > 200 || strings.TrimSpace(o.Prompt) == "" || len(o.Prompt) > 16000 {
		return errors.New("请指定 --model 和 --prompt（最多 16000 字节）")
	}
	if !validWorkPermission(o.Permission) || o.Approval != "default" && o.Approval != "each" {
		return errors.New("权限、审批策略或书库范围无效")
	}
	cfg := AIConfig{Primary: o.Provider, Models: map[string]string{o.Provider: o.Model}}
	var api *agentAPI
	var protocol string
	switch o.Provider {
	case "api":
		c := APIConnection{URL: o.APIURL, Protocol: o.Protocol, Model: o.Model, Key: apiKey}
		if err := validateAPI(c); err != nil {
			return err
		}
		if !o.APITools {
			return errors.New("仅支持工具模型，请在确认模型能力后显式指定 --api-tools；不会发送付费探测")
		}
		protocol = resolveAPIEndpoint(c).Protocol
		api = &agentAPI{endpoint: c, tools: o.APITools}
	default:
		return errors.New("不支持的模型来源")
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	var root string
	var err error
	if o.LibraryOut == "" {
		root, err = os.MkdirTemp("", "neoread-agent-library-")
		if err == nil {
			defer os.RemoveAll(root)
		}
	} else {
		root = o.LibraryOut
		if !filepath.IsAbs(root) {
			return errors.New("输出书库需要绝对路径")
		}
		err = os.Mkdir(root, 0700)
	}
	if err != nil {
		return errors.New("无法创建独立书库，--library-out 必须指向尚不存在的目录")
	}
	store, err := OpenStore(root)
	if err != nil {
		return errors.New("无法打开独立书库")
	}
	defer store.DB.Close()
	s := NewServer(store, id(), "")
	defer s.Close()
	libraries := strings.Split(o.Library, ",")
	if err = s.validateWorkbenchScope(libraries, nil); err != nil {
		return err
	}
	dir := o.Workspace
	if dir == "" {
		if o.Permission != workReadOnly {
			return errors.New("非只读权限需要指定 --workspace")
		}
		dir = filepath.Join(root, "workspace")
	}
	if !filepath.IsAbs(dir) {
		return errors.New("工作区路径无效")
	}
	if _, err = os.Stat(dir); os.IsNotExist(err) {
		if err = os.Mkdir(dir, 0700); err != nil {
			return errors.New("无法创建工作区目录")
		}
	}
	dir, err = resolveChatWorkDirectory(dir)
	if err != nil {
		return err
	}
	fields := map[string]string{"workPermission": o.Permission}
	if grantsNativeTools(o.Permission) {
		if o.ConfirmWorkspace == "" && confirm != nil && confirm(ctx, fmt.Sprintf("在 %q 启用完全系统权限（非沙箱，允许执行命令和扩展）？", dir)) {
			o.ConfirmWorkspace = dir
		}
		if o.ConfirmWorkspace != dir {
			return errors.New("需要明确确认完全系统权限：--confirm-workspace 必须等于工作区真实绝对路径")
		}
		fields["trustedDirectory"] = dir
	}
	client := agentClient{s.Handler(), s.Token}
	var ws chatWorkspace
	if err = client.call(ctx, "POST", "/api/chat-workspaces", map[string]string{"directory": dir}, &ws); err != nil {
		return err
	}
	var session ChatSession
	if err = client.call(ctx, "POST", "/api/chat-sessions", map[string]string{"provider": o.Provider, "workspaceId": ws.ID}, &session); err != nil {
		return err
	}
	path := "/api/chat-sessions/" + session.ID
	if err = client.call(ctx, "PATCH", path, fields, &session); err != nil {
		return err
	}
	if session.WorkDirectory != dir || session.WorkPermission != o.Permission {
		return errors.New("工作目录或权限已变化")
	}
	if !grantsNativeTools(o.Permission) {
		s.StartPiWorker(ctx)
	}
	ctx = context.WithValue(ctx, agentRunKey{}, api)
	if o.Approval == "each" {
		ctx = context.WithValue(ctx, approvalPolicyKey{}, "each")
	}
	user := Message{Role: "user", Content: o.Prompt, CreatedAt: now(), Libraries: libraries}
	run, _, err := s.startManagedSessionChat(ctx, ctx, session.ID, Document{}, cfg, user, nil, "", nil, nil)
	if err != nil {
		return err
	}
	base := path + "/runs/" + run.ID
	enc := json.NewEncoder(out)
	stream := &agentStream{agentResponse: agentResponse{headers: make(http.Header)}, ctx: ctx, client: client, base: base, output: enc, confirm: confirm}
	if err = enc.Encode(map[string]any{"event": "started", "sessionId": session.ID, "runId": run.ID, "model": o.Model, "provider": o.Provider, "protocol": protocol, "permission": session.WorkPermission, "workspace": dir, "approval": o.Approval, "library": o.Library, "temporary": o.LibraryOut == ""}); err == nil {
		err = client.request(ctx, "GET", base+"/events?items=1", nil, stream)
	}
	if err != nil || !stream.terminal || stream.failure != nil {
		stop, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		_ = client.call(stop, "POST", base+"/cancel", nil, nil)
		if err != nil {
			return err
		}
		if stream.failure != nil {
			return stream.failure
		}
		return errors.New("未收到已持久化的终态")
	}
	messages, err := store.chatHistory("", session.ID)
	if err != nil || len(messages) != 2 || messages[1].Role != "assistant" {
		return errors.New("无法确认已保存的回答")
	}
	docs, err := store.Documents()
	if err != nil {
		return errors.New("无法核实书库")
	}
	items := make([]map[string]string, 0, len(docs))
	for _, d := range docs {
		items = append(items, map[string]string{"id": d.ID, "title": d.Title, "author": d.Author, "library": d.Library})
	}
	return enc.Encode(map[string]any{"event": "done", "runId": run.ID, "text": messages[1].Content, "durationMs": time.Since(start).Milliseconds(), "tokens": messages[1].Usage, "documents": items, "libraryOut": o.LibraryOut})
}
