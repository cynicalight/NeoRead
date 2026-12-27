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

// AgentOptions describes one isolated chat conversation. Secrets never cross
// the JSON boundary or get saved as desktop settings.
type AgentOptions struct {
	Provider, Model, Workspace, Permission, ConfirmWorkspace, Approval, Library, LibraryOut string
	Prompts                                                                                 []string
	APIURL, Protocol                                                                        string
	APITools                                                                                bool
	APIVision, APICatalog, APICheckTools                                                    bool
	Effort, Skill                                                                           string
	WebSearch                                                                               *bool
	SearchProvider, SearchURL                                                               string
	SearchKeyStdin                                                                          bool   `json:"-"`
	SearchKey                                                                               string `json:"-"`
	Attachments, Documents, Seeds, Steer                                                    []string
	FocusDocument, Href                                                                     string
	Page                                                                                    int
	AskContinue, TrustExtensions                                                            bool
	ApprovalAnswers                                                                         []string
	Terminal                                                                                AgentTerminal `json:"-"`
	RPCInput                                                                                io.Reader     `json:"-"`
}

type AgentConfirm func(ctx context.Context, message string, canRemember bool) string

// AgentTerminal owns the user-facing prompt and rendering, never the model connection.
type AgentTerminal interface {
	Prompt(context.Context) (string, error)
	Event(map[string]any) error
}

// ValidateWorkOptions rejects invalid permissions before the CLI reads credentials.
func (o AgentOptions) ValidateWorkOptions() error {
	if strings.TrimSpace(o.Model) == "" || len(o.Model) > 200 {
		return errors.New("请指定 --model")
	}
	if o.RPCInput != nil {
		if len(o.Prompts) > 0 || o.Terminal != nil || o.AskContinue || len(o.ApprovalAnswers) > 0 {
			return errors.New("--mode rpc 请通过协议提问和审批，不能预设问题、审批答案或交互续跑")
		}
	} else if o.Terminal == nil && len(o.Prompts) == 0 {
		return errors.New("非交互终端请指定 --prompt 或 --mode rpc")
	}
	for i, prompt := range o.Prompts {
		if !validAgentPrompt(prompt) {
			return fmt.Errorf("第 %d 个 --prompt 不能为空、含空字符或超过 16000 字节", i+1)
		}
	}
	if !validWorkPermission(o.Permission) {
		return errors.New("--permission 必须是 default、full-access、read-only 或 workspace-write")
	}
	if o.TrustExtensions && o.Permission != workFullAccess {
		return errors.New("--trust-extensions 仅适用于 --permission full-access")
	}
	if (o.Permission == workFullAccess || o.Permission == workWorkspaceWrite) && o.Workspace == "" {
		return errors.New("full-access 和 workspace-write 需要指定 --workspace")
	}
	if o.FocusDocument != "" && o.Workspace == "" {
		return errors.New("--focus-document 需要指定 --workspace")
	}
	ext := strings.ToLower(filepath.Ext(o.FocusDocument))
	if o.Page < 0 || o.Page != 0 && ext != ".pdf" {
		return errors.New("--page 需要用 --focus-document 指定 PDF，页码从 1 开始")
	}
	if o.Href != "" {
		if _, err := safeResource(o.Href); err != nil || ext != ".epub" {
			return errors.New("--href 需要用 --focus-document 指定 EPUB 和有效的章节路径")
		}
	}
	if o.Approval != "default" && o.Approval != "each" {
		return errors.New("--approval 必须是 default 或 each")
	}
	for _, answer := range o.ApprovalAnswers {
		switch answer {
		case "approve", "deny", "session", "cancel":
		default:
			return errors.New("--approval-answer 必须是 approve、deny、session 或 cancel")
		}
	}
	return nil
}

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
	var reader io.Reader
	contentType := "application/json"
	if form, ok := body.(*agentForm); ok {
		reader, contentType = &form.Buffer, form.contentType
	} else {
		reader = strings.NewReader(jsonText(body))
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://127.0.0.1"+path, reader)
	if err != nil {
		return err
	}
	req.RemoteAddr = "127.0.0.1:1"
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", contentType)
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
	output   func(map[string]any) error
	rpc      bool
	confirm  AgentConfirm
	answers  []string
	terminal bool
	failed   bool
	seq      int
	steer    []string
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
	if event == "" {
		return
	} // heartbeat
	w.seq++
	if len(w.steer) > 0 && (event == "draft" || event == "tool" || event == "approval" || event == "item" || event == "reasoning") {
		for _, text := range w.steer {
			if err := w.client.call(w.ctx, "POST", w.base+"/steer", map[string]string{"id": id(), "text": text}, nil); err != nil {
				w.failure = err
				return
			}
		}
		w.steer = nil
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
		w.failed = true
	case "draft", "delta", "status", "activity", "item", "run_instruction", "attempt_end":
		w.failure = w.output(map[string]any{"event": event, "data": json.RawMessage(data)})
	case "tool":
		var v ToolActivity
		if err := json.Unmarshal([]byte(data), &v); err != nil {
			w.failure = err
			return
		}
		w.failure = w.output(map[string]any{"event": "tool", "id": v.ID, "name": v.Tool, "status": v.Status, "detail": safeToolText(v.Detail), "resources": v.Resources})
	case "approval":
		w.failure = w.approve([]byte(data))
	case "approval_end":
		var end struct{ ID, Decision string }
		if err := json.Unmarshal([]byte(data), &end); err != nil {
			w.failure = err
			return
		}
		w.failure = w.output(map[string]any{"event": event, "id": end.ID, "decision": end.Decision})
	}
}

func (w *agentStream) approve(data []byte) error {
	var a struct {
		ID, Name, Reason, Script string
		Args                     json.RawMessage
		Deadline                 time.Time
		CanRemember              bool
	}
	if err := json.Unmarshal(data, &a); err != nil {
		return err
	}
	reason := safeToolText(a.Reason)
	if err := w.output(map[string]any{"event": "approval", "id": a.ID, "name": a.Name, "deadline": a.Deadline, "reason": reason, "canRemember": a.CanRemember}); err != nil || w.rpc {
		return err
	}
	ctx, cancel := context.WithDeadline(w.ctx, a.Deadline)
	defer cancel()
	decision := "deny"
	switch {
	case len(w.answers) > 0:
		decision, w.answers = w.answers[0], w.answers[1:]
	case w.answers == nil && w.confirm != nil:
		message := fmt.Sprintf("本次允许工具 %q，参数 %q？", a.Name, toolSecretPattern.ReplaceAll(a.Args, []byte("[redacted]")))
		if a.Script != "" {
			message += fmt.Sprintf("\n%q", toolSecretPattern.ReplaceAllString(a.Script, "[redacted]"))
		}
		if reason != "" {
			message = reason + "\n" + message
		}
		decision = w.confirm(ctx, message, a.CanRemember)
	}
	if ctx.Err() != nil {
		return w.ctx.Err() // The server reports expiration in approval_end.
	}
	if decision == "session" && !a.CanRemember {
		return errors.New("该工具不允许记住审批，请选择单次批准或拒绝")
	}
	// A timeout or cancellation may have won the race. Only approval_end
	// reports the effective decision; never retry a stale approval.
	response := &agentResponse{headers: make(http.Header)}
	if err := w.client.request(w.ctx, "POST", w.base+"/approvals/"+a.ID, map[string]string{"decision": decision}, response); err != nil {
		return err
	}
	if response.code != http.StatusOK && response.code != http.StatusConflict {
		return fmt.Errorf("无法提交审批结果 HTTP %d", response.code)
	}
	return nil
}
func (w *agentStream) FlushError() error { w.Flush(); return w.failure }

// RunAgent only accepts an explicitly chosen API. Each invocation gets a new
// store; only an explicitly requested, previously absent output directory survives.
func RunAgent(ctx context.Context, o AgentOptions, apiKey string, out io.Writer, confirm AgentConfirm) error {
	start := time.Now()
	if err := o.ValidateWorkOptions(); err != nil {
		return err
	}
	if o.Effort == "" {
		o.Effort = "medium"
	}
	if !validEffort(o.Provider, o.Effort) {
		return errors.New("推理强度无效")
	}
	efforts := map[string]map[string]string{o.Provider: {o.Model: o.Effort}}
	cfg := AIConfig{Primary: o.Provider, Models: map[string]string{o.Provider: o.Model}, Efforts: efforts}
	turn := &agentTurn{catalog: o.APICatalog, tools: o.APITools}
	var protocol string
	switch o.Provider {
	case "api":
		c := APIConnection{URL: o.APIURL, Protocol: o.Protocol, Model: o.Model, Key: apiKey}
		if err := validateAPI(c); err != nil {
			return err
		}
		if !o.APITools && !o.APICheckTools {
			return errors.New("仅支持工具模型，请在确认模型能力后显式指定 --api-tools；不会发送付费探测")
		}
		protocol = resolveAPIEndpoint(c).Protocol
		cfg.API = c
		cfg.APIModels = []string{o.Model}
		cfg.VisionModels = map[string]string{"api": o.Model}
		cfg.VisionEfforts = efforts
		key := apiCapabilityKey(o.Model)
		cfg.Capabilities = map[string]Capability{key: {Text: true, Vision: o.APIVision, Fingerprint: configPrint(cfg, key)}}
		if err := o.configureSearch(&cfg); err != nil {
			return err
		}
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
	// OpenStore has one SQLite connection. Keep per-turn trust in memory;
	// reopening an exported library must not grant native tools or writes.
	if _, err := store.DB.ExecContext(ctx, `PRAGMA temp_store=MEMORY;
		CREATE TEMP TABLE chat_work_permissions(session_id TEXT PRIMARY KEY, permission TEXT NOT NULL, work_extensions INTEGER NOT NULL DEFAULT 0);`); err != nil {
		return errors.New("无法隔离本轮工作区授权")
	}
	dir := o.Workspace
	if dir == "" {
		// An exported library must not reference a workspace deleted on exit.
		if o.LibraryOut != "" {
			if _, err = store.DB.ExecContext(ctx, `
				CREATE TEMP TABLE chat_workspaces(session_id TEXT PRIMARY KEY, directory TEXT NOT NULL);
				CREATE TEMP TABLE chat_workspace_registry(id TEXT PRIMARY KEY, directory TEXT NOT NULL UNIQUE, is_default INTEGER NOT NULL DEFAULT 0);`); err != nil {
				return errors.New("无法隔离临时工作区")
			}
		}
		dir, err = os.MkdirTemp("", "neoread-agent-workspace-")
		if err != nil {
			return errors.New("无法创建临时工作区")
		}
		defer os.RemoveAll(dir)
	}
	s := NewServer(store, id(), "")
	defer s.Close()
	libraries := strings.Split(o.Library, ",")
	if err = s.validateWorkbenchScope(libraries, nil); err != nil {
		return err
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
	fields := map[string]any{"workPermission": o.Permission}
	if o.Permission == workFullAccess {
		if o.ConfirmWorkspace != dir {
			return errors.New("完全访问的工作区未指定或真实路径已变化")
		}
		fields["trustedDirectory"] = dir
		fields["workExtensions"] = o.TrustExtensions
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
	if session.WorkDirectory != dir || session.WorkPermission != o.Permission || session.WorkExtensions != o.TrustExtensions {
		return errors.New("工作目录或权限已变化")
	}
	if !grantsNativeTools(o.Permission) {
		s.StartPiWorker(ctx)
	}
	turn.config = cfg
	ctx = context.WithValue(ctx, agentRunKey{}, turn)
	q := chatRequest{Provider: o.Provider, Context: new(string), Libraries: libraries, WebSearch: o.WebSearch, Skill: o.Skill}
	if o.Approval == "each" {
		q.ApprovalPolicy = "each"
	}
	form, err := s.prepareAgentInputs(ctx, turn, o, dir, &q)
	if err != nil {
		return err
	}
	if o.APICheckTools {
		probe, cancel := context.WithTimeout(ctx, time.Minute)
		status, probeErr := probeAPIDocumentTools(probe, cfg.API, o.Model)
		cancel()
		if probeErr != nil || status != "passed" {
			return errors.New("API 模型未通过工具检测，未提交任务")
		}
		turn.tools = true
	}
	a := agentConversation{
		options: o, client: client, store: store, path: path, session: session, question: q, form: form,
		confirm: confirm, protocol: protocol, webSearch: o.searchEnabled(cfg),
	}
	enc := json.NewEncoder(out)
	if o.RPCInput != nil {
		return a.rpc(ctx, enc)
	}
	emit := func(event map[string]any) error { return enc.Encode(event) }
	if o.Terminal != nil {
		emit = o.Terminal.Event
	}
	for i := 0; ; i++ {
		var prompt string
		switch {
		case o.Terminal != nil:
			prompt, err = o.Terminal.Prompt(ctx)
			if errors.Is(err, io.EOF) {
				return nil
			}
			if err != nil {
				return err
			}
		case i < len(o.Prompts):
			prompt = o.Prompts[i]
		default:
			return nil
		}
		if i > 0 || o.Terminal != nil {
			start = time.Now()
		}
		run, err := a.begin(ctx, prompt)
		if err == nil {
			err = a.answer(ctx, run, start, emit)
		}
		if err != nil {
			if o.Terminal == nil || ctx.Err() != nil {
				return err
			}
			if err := emit(map[string]any{"event": "error", "error": err.Error()}); err != nil {
				return err
			}
		}
	}
}

type agentConversation struct {
	options        AgentOptions
	client         agentClient
	store          *Store
	path, protocol string
	session        ChatSession
	question       chatRequest
	form           *agentForm
	confirm        AgentConfirm
	webSearch      bool
	number         int
}

func validAgentPrompt(prompt string) bool {
	return len(prompt) <= 16000 && strings.TrimSpace(prompt) != "" && !strings.ContainsRune(prompt, 0)
}

func (a *agentConversation) begin(ctx context.Context, prompt string) (ChatRun, error) {
	var run ChatRun
	if err := ctx.Err(); err != nil {
		return run, err
	}
	if !validAgentPrompt(prompt) {
		return run, errors.New("问题不能为空、含空字符或超过 16000 字节")
	}
	a.question.Prompt = strings.TrimSpace(prompt)
	var body any = &a.question
	if a.form != nil {
		if err := a.form.writer.WriteField("input", jsonText(a.question)); err != nil {
			return run, err
		}
		if err := a.form.writer.Close(); err != nil {
			return run, err
		}
		body, a.form = a.form, nil
	}
	if err := a.client.call(ctx, "POST", a.path+"/chat", body, &run); err != nil {
		return run, err
	}
	a.number++
	a.question.Skill = ""
	return run, nil
}

func (a *agentConversation) answer(ctx context.Context, run ChatRun, start time.Time, emit func(map[string]any) error) error {
	o := &a.options
	stream := agentStream{
		agentResponse: agentResponse{headers: make(http.Header)}, ctx: ctx, client: a.client,
		base: a.path + "/runs/" + run.ID, output: emit, confirm: a.confirm, rpc: o.RPCInput != nil,
	}
	err := emit(map[string]any{
		"event": "started", "turn": a.number, "turnCount": len(o.Prompts), "sessionId": run.SessionID, "runId": run.ID,
		"focusedDocumentId": run.DocumentID,
		"model":             o.Model, "provider": o.Provider, "protocol": a.protocol, "effort": o.Effort, "webSearch": a.webSearch,
		"permission": a.session.WorkPermission, "workspace": a.session.WorkDirectory, "workExtensions": a.session.WorkExtensions,
		"approval": o.Approval, "library": o.Library, "temporary": o.LibraryOut == "",
	})
	if err == nil {
		err = stream.follow(*o, a.store, run)
		// 脚本审批答案按会话消费，失败后也不能重复使用。
		o.ApprovalAnswers = stream.answers
		o.Steer = nil
	}
	if err != nil || !stream.terminal {
		stop, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		_ = a.client.call(stop, "POST", stream.base+"/cancel", nil, nil)
		if err != nil {
			return err
		}
		return errors.New("未收到已持久化的终态")
	}
	return stream.writeResult(a.store, run, a.number, len(o.Prompts), o.LibraryOut, start)
}

func (w *agentStream) writeResult(store *Store, run ChatRun, turn, count int, libraryOut string, start time.Time) error {
	// 只取当前问题紧邻的已保存回答，不能把上一轮的成功当作本轮结果。
	var raw, location []byte
	var answer Message
	err := store.DB.QueryRowContext(w.ctx, `SELECT a.body, json_extract(q.body,'$.readingLocation')
		FROM messages q JOIN messages a ON a.rowid > q.rowid
		WHERE q.id=?1 AND json_extract(q.body,'$.sessionId')=?2 AND json_extract(q.body,'$.role')='user'
		AND COALESCE(q.document_id,'')=?3 AND json_extract(a.body,'$.sessionId')=?2
		ORDER BY a.rowid LIMIT 1`, run.UserMessageID, run.SessionID, run.DocumentID).Scan(&raw, &location)
	if err != nil || json.Unmarshal(raw, &answer) != nil || answer.Role != "assistant" || answer.DocumentID != run.DocumentID {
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
	var artifacts []workbenchArtifact
	if err := w.client.call(w.ctx, "GET", "/api/workbench/artifacts", nil, &artifacts); err != nil {
		return err
	}
	var cacheHitRate *float64
	if u := answer.Usage; u != nil && u.InputTokens > 0 && u.CachedInputTokens != nil && *u.CachedInputTokens <= u.InputTokens {
		cacheHitRate = new(float64(*u.CachedInputTokens) / float64(u.InputTokens))
	}
	return w.output(map[string]any{
		"event": "done", "turn": turn, "turnCount": count, "sessionId": run.SessionID, "runId": run.ID,
		"messageId": answer.ID, "focusedDocumentId": answer.DocumentID,
		"readingLocation": json.RawMessage(location), "references": answer.References,
		"text": answer.Content, "durationMs": time.Since(start).Milliseconds(), "tokens": answer.Usage, "cacheHitRate": cacheHitRate,
		"documents": items, "libraryOut": libraryOut, "webSources": answer.WebSources, "artifacts": artifacts,
		"report": answer.WorkbenchReportDraft, "plan": answer.WorkbenchFolderPlan, "instructions": answer.AppliedInstructions,
	})
}
