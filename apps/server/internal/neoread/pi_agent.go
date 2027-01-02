package neoread

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// pi owns the model/tool loop; NeoRead owns tools, credentials and accepted state.
// Each run starts from the entries it sends; a Work worker keeps its Pi session
// only while those entries continue it. Only a successful, settled result is
// returned for the caller's message + continuation transaction.
type piWorkspace struct {
	mcpRevision string
	Permission  string `json:"permission"`
	Extensions  bool   `json:"extensions,omitempty"`
	Directory   string `json:"directory"`
	AgentDir    string `json:"agentDir"`
}
type piRequest struct {
	translation        bool
	scopedRoot         *os.Root
	host               *Server
	Workspace          *piWorkspace  `json:"workspace,omitempty"`
	WorkTrace          bool          `json:"workTrace,omitempty"`
	DisableRetry       bool          `json:"disableRetry,omitempty"`
	Connection         *piConnection `json:"connection,omitempty"`
	Mode               string        `json:"mode,omitempty"`
	DurableCheckpoints bool          `json:"durableCheckpoints,omitempty"`
	ApprovalPolicy     string        `json:"approvalPolicy,omitempty"`
	thread, binding    string
	RunID              string              `json:"runId"`
	Prompt             string              `json:"prompt"`
	Skill              string              `json:"skill,omitempty"`
	SkillFiles         *[]piSkillFile      `json:"skillFiles,omitempty"`
	SkillRevision      string              `json:"skillRevision,omitempty"`
	DisabledSkills     []string            `json:"disabledSkills,omitempty"`
	System             string              `json:"system"`
	Model              map[string]any      `json:"model"`
	Key                string              `json:"key"`
	Effort             string              `json:"effort"`
	Payload            map[string]any      `json:"payload"`
	Endpoint           string              `json:"endpoint"`
	Entries            json.RawMessage     `json:"entries,omitempty"`
	Images             []map[string]string `json:"images,omitempty"`
	Tools              []map[string]any    `json:"tools"`
	// The Work session and document that own the worker of a Work run.
	workSession, workDocument string
}
type piCatalogModel struct {
	AgentModel
	Efforts    []string `json:"supportedEfforts"`
	Reasoning  bool     `json:"reasoning"`
	ImageInput *bool    `json:"imageInput,omitempty"`
}

type piEvent struct {
	MCP          []mcpStatus     `json:"mcp,omitempty"`
	Skills       []skillMetadata `json:"skills"`
	SkillIndexes []int           `json:"skillIndexes"`
	Skipped      int             `json:"skipped"`
	piLoginFailure
	Diagnostics     *piFailureDiagnostics `json:"diagnostics,omitempty"`
	Diagnostic      *piLoginDiagnostic    `json:"diagnostic,omitempty"`
	Quota           *agentQuota           `json:"quota,omitempty"`
	Phase           string                `json:"phase"`
	UpstreamStatus  int                   `json:"upstreamStatus"`
	ErrorCode       ErrorKind             `json:"errorCode"`
	Code            string                `json:"code"`
	URL             string                `json:"url"`
	Models          []piCatalogModel      `json:"models"`
	CatalogFallback bool                  `json:"catalogFallback,omitempty"`
	CanContinue     bool                  `json:"canContinue"`
	piRoute
	rpcID            string
	ParentToolCallID string          `json:"parentToolCallId,omitempty"`
	Seq              int             `json:"seq"`
	ItemID           string          `json:"itemId"`
	Kind             string          `json:"kind"`
	Base             int             `json:"base"`
	Revision         string          `json:"revision"`
	RSS              int64           `json:"rss"`
	RunID            string          `json:"runId"`
	Status           string          `json:"status"`
	Type             string          `json:"type"`
	Text             string          `json:"text"`
	Reset            bool            `json:"reset"`
	Keep             bool            `json:"keep,omitempty"`
	Message          string          `json:"message"`
	ID               string          `json:"id"`
	Name             string          `json:"name"`
	Args             json.RawMessage `json:"args"`
	Result           json.RawMessage `json:"result,omitempty"`
	Diff             string          `json:"diff,omitempty"`
	ExitCode         *int            `json:"exitCode,omitempty"`
	DurationMs       *int64          `json:"durationMs,omitempty"`
	Truncated        bool            `json:"truncated,omitempty"`
	Entries          json.RawMessage `json:"entries"`
	Model            string          `json:"model"`
	Usage            struct {
		Input, Output, CacheWrite int64
		CacheRead                 *int64
	} `json:"usage"`
}

func piImage(data []byte) map[string]string {
	return map[string]string{"type": "image", "mimeType": "image/png", "data": base64.StdEncoding.EncodeToString(data)}
}

type piToolHandler func(*piEvent) ([]any, error)

func (e piEvent) tokens() *TokenCounts {
	u := e.Usage
	input := u.Input + u.CacheWrite
	if u.CacheRead != nil {
		input += *u.CacheRead
	}
	return &TokenCounts{InputTokens: input, OutputTokens: u.Output, TotalTokens: input + u.Output,
		CachedInputTokens: u.CacheRead, CacheWriteInputTokens: tokenCount(u.CacheWrite)}
}

func runPiWorker(ctx context.Context, root string, request piRequest, event func(piEvent) error, tool piToolHandler) (piEvent, error) {
	return runPiOperation(ctx, root, "start", request.RunID, request, request.DurableCheckpoints, event, tool)
}

var piRuntimePaths = func() (node, worker string, err error) {
	return os.Getenv("NEOREAD_NODE"), os.Getenv("NEOREAD_AGENT"), nil
}

func runPiOperation(ctx context.Context, root, operation, runID string, request any, durable bool, event func(piEvent) error, tool piToolHandler) (piEvent, error) {
	return exchangePiOperation(ctx, root, operation, runID, request, durable, event, tool, nil)
}

func exchangePiOperation(ctx context.Context, root, operation, runID string, request any, durable bool, event func(piEvent) error, tool piToolHandler, process *piWorkerProcess) (result piEvent, err error) {
	started := time.Now()
	failure := piFailureDiagnostics{Phase: "worker_start", ReasonCode: "worker_failed"}
	partialOutput, canContinue := false, false
	defer func() {
		if operation == "start" && err != nil && !errors.Is(err, errPiHistoryMiss) {
			diagnosticErr := err
			if ctx.Err() != nil {
				diagnosticErr = ctx.Err()
				failure.ReasonCode = "cancelled"
				if errors.Is(ctx.Err(), context.DeadlineExceeded) {
					failure.ReasonCode = "timeout"
				}
				canContinue = false
			}
			logPiFailure(ctx, runID, diagnosticErr, failure, partialOutput, canContinue, time.Since(started).Milliseconds())
		}
	}()
	reject := func(reason, message string) error {
		failure.ReasonCode = reason
		return generationError(ErrorProtocol, message)
	}
	var workspace *piWorkspace
	var workTrace bool
	if input, ok := request.(piRequest); ok {
		workspace = input.Workspace
		workTrace = input.WorkTrace
	}
	req, _ := request.(piRequest)
	route := piRoute{Thread: req.thread, Turn: runID, Attempt: id()}
	if route.Thread == "" {
		route.Thread = runID
	}
	params := map[string]any{"threadId": route.Thread, "turnId": route.Turn, "input": request}
	method := "account/" + operation
	if operation == "skills" {
		method = "skills/list"
	}
	if operation == "start" {
		method = "turn/start"
		if req.translation {
			method = "translation/start"
		}
	}
	message := piFrame{Method: method, ID: route.Attempt, Params: params}
	resident := process != nil
	settled := false
	var inbox *piInbox
	base := req.Entries
	incremental := false
	if resident {
		if operation == "start" && !req.translation {
			work, err := os.MkdirTemp(process.work, "run-")
			if err != nil {
				return piEvent{}, generationError(ErrorConfiguration, "无法创建 pi 工作目录")
			}
			defer os.RemoveAll(work)
			params["workDir"] = work
		}
		if req.thread != "" && req.binding != "" && req.Mode != "continue" {
			input, history := process.history(req)
			params["input"] = input
			params["history"] = history
			incremental = history["mode"] == "append"
		}
		inbox = process.subscribe(route)
		defer func() {
			process.detach(route, settled)
			if !settled && workspace != nil && req.scopedRoot == nil {
				process.abort()
				<-process.reaped
			}
		}()
	} else {
		process, err = startPiWorkerProcess(ctx, root, workspace)
		if err != nil {
			return piEvent{}, err
		}
		defer func() {
			if !settled {
				process.abort()
				_ = process.wait()
			}
		}()
		ready, cancel := context.WithTimeout(ctx, 15*time.Second)
		err = process.initialize(ready, false)
		cancel()
		if err != nil {
			return piEvent{}, err
		}
	}
	failure.Phase, failure.ReasonCode = "worker_stream", "worker_interrupted"
	slog.InfoContext(ctx, "pi.worker.start", "runId", runID, "operation", operation, "pid", process.cmd.Process.Pid, "resident", resident, "attemptId", route.Attempt, "incremental", incremental)
	send := func(kind string, value piFrame) error {
		started := time.Now()
		slog.InfoContext(ctx, "pi.worker.send", "runId", runID, "operation", operation, "kind", kind, "phase", "start")
		err := process.send(ctx, value)
		level := slog.LevelInfo
		errorCode := ErrorKind("")
		if err != nil {
			errorCode = ErrorProtocol
			level = slog.LevelError
			if ctxErr := ctx.Err(); ctxErr != nil {
				err = ctxErr
				errorCode = errorKind(ctxErr)
				if ctxErr == context.Canceled {
					level = slog.LevelInfo
				}
			}
		}
		slog.Log(ctx, level, "pi.worker.send", "runId", runID, "operation", operation, "kind", kind, "phase", "finish", "durationMs", time.Since(started).Milliseconds(), "errorCode", errorCode)
		return err
	}
	if err = send(operation, message); err != nil {
		return piEvent{}, err
	}
	bridge, _ := ctx.Value(chatSteerKey{}).(*chatSteerBridge)
	var steerQueue chan chatRunInstruction
	if bridge != nil && operation == "start" && durable {
		steerQueue = bridge.attach(runID)
	}
	if steerQueue != nil {
		stop := make(chan struct{})
		done := make(chan struct{})
		go func() {
			defer close(done)
			for {
				select {
				case <-stop:
					return
				case <-ctx.Done():
					return
				case instruction := <-steerQueue:
					if err := send("steer", piFrame{Method: "turn/steer", Params: map[string]string{"threadId": route.Thread, "turnId": route.Turn, "attemptId": route.Attempt, "id": instruction.ID, "text": instruction.Text}}); err != nil {
						return
					}
				}
			}
		}()
		defer func() {
			bridge.detach(steerQueue)
			close(stop)
			<-done
		}()
	}
	var complete piEvent
	seen := map[string]bool{}
	checkpoints := map[string]bool{}
	seq := 0
	for {
		e, readErr := process.next(ctx, inbox)
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			if errorKind(readErr) == ErrorProtocol {
				return piEvent{}, reject("invalid_event", "pi 返回了无效的运行事件")
			}
			if ctxErr := ctx.Err(); ctxErr != nil {
				return piEvent{}, ctxErr
			}
			if resident && errors.Is(readErr, io.ErrUnexpectedEOF) {
				return piEvent{}, generationError(ErrorUpstream, "pi 运行中断，回答未保存")
			}
			return piEvent{}, reject("event_incomplete", "pi 输出读取失败或事件未完成")
		}
		seq++
		if e.piRoute != route || e.Seq != seq || e.RunID != runID || complete.Type != "" {
			return piEvent{}, reject("invalid_event", "pi 返回了无效的运行事件")
		}
		if ctx.Err() != nil {
			return piEvent{}, ctx.Err()
		}
		if incremental && seq == 1 && e.Type == "error" && e.Code == "history_miss" {
			settled = true
			slog.InfoContext(ctx, "pi.rpc.history_miss", "runId", runID)
			return piEvent{}, errPiHistoryMiss
		}
		if req.translation {
			// A stateless request cannot authorize a callback or return continuation state.
			if e.rpcID != "" || len(e.Entries) != 0 || e.Base != 0 || e.Revision != "" || e.CanContinue {
				return piEvent{}, reject("invalid_event", "翻译返回了会话状态或工具请求")
			}
		} else if operation == "start" && (e.Type == "checkpoint" || e.Type == "complete") {
			e.Entries, err = piEntries(base, e.Entries, e.Base)
			if err != nil {
				return piEvent{}, reject("invalid_checkpoint", "pi 会话增量无效")
			}
		}
		reply := func(kind string, r piReply) error {
			r.piRoute = route
			return send(kind, piFrame{ID: e.rpcID, Result: r})
		}
		if e.Diagnostics != nil && (e.Type == "complete" || e.Type == "error") && operation == "start" {
			e.Diagnostics.logRun(ctx, e, time.Since(started))
		}
		switch e.Type {
		case "started", "completed":
			if bridge != nil && bridge.run != nil {
				if err := bridge.run.item(e); err != nil {
					return piEvent{}, err
				}
			}
		case "workspace_operation":
			if req.scopedRoot == nil || workspace == nil || e.ID == "" || seen[e.ID] {
				return piEvent{}, reject("invalid_tool", "未授权的文件操作")
			}
			seen[e.ID] = true
			content, err := runWorkspaceOperation(ctx, req.scopedRoot, workspace.Permission, e.Args)
			if err != nil {
				return piEvent{}, err
			}
			if err = reply("workspaceResult", piReply{Content: content}); err != nil {
				return piEvent{}, err
			}
		case "approval":
			if (req.ApprovalPolicy != "each" && (workspace == nil || workspace.Permission != workDefault)) || req.host == nil || bridge == nil || e.ID == "" || e.Name == "" {
				return piEvent{}, reject("invalid_tool", "无效的工具审批")
			}
			// Library mutations are confirmed once at dispatch, after resolving
			// the actual document IDs, including under the per-call policy.
			decision := "approve"
			if libraryMutationTitle(e.Name, e.Args) == "" {
				decision, err = req.host.authorizeWorkTool(ctx, bridge.run, workspace, req.ApprovalPolicy, e)
				if err != nil {
					return piEvent{}, err
				}
			}
			if err = reply("approval", piReply{Decision: decision}); err != nil {
				return piEvent{}, err
			}
		case "tool":
			if e.ID == "" || seen[e.ID] || tool == nil {
				return piEvent{}, reject("invalid_tool", "pi 返回了无效的工具请求")
			}
			seen[e.ID] = true
			maxBytes := toolArgumentMaxBytes(e.Name)
			if _, libraryTool := libraryToolTitles[e.Name]; maxBytes > 0 && len(e.Args) > maxBytes && !libraryTool {
				content := []any{map[string]string{"type": "text", "text": `{"error":"invalid_arguments","message":"Tool arguments exceed the size limit. Use shorter arguments or available evidence."}`}}
				if workTrace && event != nil {
					if err = event(piEvent{Type: "tool_rejected", ID: e.ID, Name: e.Name}); err != nil {
						return piEvent{}, err
					}
				}
				if err = reply("toolResult", piReply{Content: content}); err != nil {
					return piEvent{}, err
				}
				continue
			}
			content, callErr := tool(&e)
			if callErr != nil {
				return piEvent{}, callErr
			}
			if err = reply("toolResult", piReply{Content: content}); err != nil {
				return piEvent{}, err
			}
		case "checkpoint":
			if !durable || e.ID == "" || checkpoints[e.ID] || len(e.Entries) == 0 || !json.Valid(e.Entries) {
				return piEvent{}, reject("invalid_checkpoint", "pi 继续位置事件无效")
			}
			checkpoints[e.ID] = true
			if event == nil {
				return piEvent{}, generationError(ErrorSave, "未配置继续位置存储")
			}
			if err = event(e); err != nil {
				return piEvent{}, err
			}
			base = e.Entries
			if err = reply("checkpointAck", piReply{}); err != nil {
				return piEvent{}, err
			}
		case "complete":
			if e.Diagnostics != nil {
				e.Diagnostics.logUnknown(ctx, runID)
			}
			if operation == "start" && strings.TrimSpace(e.Text) == "" {
				return piEvent{}, reject("invalid_completion", "pi 未返回完整回答和会话状态")
			}
			if resident {
				if !req.translation {
					process.remember(req, e)
				}
				settled = true
				return e, nil
			}
			complete = e
		case "error":
			failure.Phase, failure.ReasonCode = "completion", "worker_error"
			if e.Diagnostics != nil {
				failure = *e.Diagnostics
			}
			canContinue = e.CanContinue
			if event != nil {
				if err := event(e); err != nil {
					return piEvent{}, err
				}
			}
			// Do not surface upstream bodies, prompts or credentials from child errors.
			if err := ctx.Err(); err != nil {
				return piEvent{}, err
			}
			settled = resident
			if e.ErrorCode == ErrorContent {
				return piEvent{}, providerStop("content_filter")
			}
			if err := failure.outcome(); err != nil && (e.ErrorCode == "" || errorKind(err) == ErrorContent || errorKind(err) == ErrorRefusal) {
				return piEvent{}, err
			}
			switch e.ErrorCode {
			case ErrorAuthentication, ErrorPermission:
				return piEvent{}, generationError(e.ErrorCode, "模型授权失效，请检查连接后重试")
			case ErrorBilling, ErrorLimit:
				if e.ErrorCode == ErrorLimit && failure.UpstreamStatus == 429 {
					return piEvent{}, generationError(e.ErrorCode, "模型服务繁忙或请求过于频繁（HTTP 429），请稍后重试")
				}
				return piEvent{}, generationError(e.ErrorCode, "模型额度或请求频率达到上限")
			case ErrorTimeout:
				return piEvent{}, generationError(ErrorTimeout, "模型请求超时")
			case ErrorNetwork:
				return piEvent{}, generationError(ErrorNetwork, piNetworkMessage)
			case ErrorUpstream:
				return piEvent{}, generationError(ErrorUpstream, piUpstreamMessage(failure.UpstreamStatus))
			default:
				if failure.interrupted(partialOutput) {
					return piEvent{}, generationError(ErrorNetwork, piNetworkMessage)
				}
				return piEvent{}, generationError(ErrorProtocol, "pi 模型调用失败或未正常结束，请检查模型配置后重试")
			}
		case "auth_url", "device_code", "progress", "diagnostic":
			if operation != "login" || event == nil {
				return piEvent{}, reject("unexpected_event", "pi 返回了无效授权事件")
			}
			if err := event(e); err != nil {
				return piEvent{}, err
			}
		case "tool_rejected":
			if _, known := libraryToolTitles[e.Name]; (!known && !workTrace) || e.ID == "" || e.Name == "" || seen[e.ID] || event == nil {
				continue
			}
			seen[e.ID] = true
			if err = event(e); err != nil {
				return piEvent{}, err
			}
		case "workspace_tool":
			if workspace == nil || event == nil || e.ID == "" || e.Name == "" ||
				(e.Status != "running" && e.Status != "completed" && e.Status != "failed") {
				return piEvent{}, reject("invalid_tool", "pi 返回了无效的工作区工具事件")
			}
			if err = event(e); err != nil {
				return piEvent{}, err
			}
		case "steer":
			if steerQueue == nil || e.ID == "" ||
				(e.Status != instructionApplied && e.Status != instructionNotApplied) {
				return piEvent{}, reject("unexpected_event", "pi 返回了无效的补充指令状态")
			}
			if err = bridge.settle(context.WithoutCancel(ctx), e.ID, e.Status); err != nil {
				return piEvent{}, err
			}
		case "draft", "reasoning", "activity", "usage":
			if (e.Type == "draft" || e.Type == "reasoning") && e.Text != "" {
				partialOutput = true
			}
			if event != nil {
				if err = event(e); err != nil {
					return piEvent{}, err
				}
			}
		default:
			return piEvent{}, reject("unexpected_event", "pi 返回了未知事件")
		}
	}
	if resident {
		return piEvent{}, generationError(ErrorUpstream, "pi 运行中断，回答未保存")
	}
	err = process.wait()
	settled = true
	if ctx.Err() != nil {
		return piEvent{}, ctx.Err()
	}
	if err != nil || complete.Type == "" {
		return piEvent{}, generationError(ErrorUpstream, "pi 运行中断，回答未保存")
	}
	return complete, nil
}

func piRequestHasTool(request piRequest, name string) bool {
	for _, tool := range request.Tools {
		if tool["name"] == name {
			return true
		}
	}
	return false
}

func streamPiChat(ctx context.Context, c APIConnection, req completionRequest, in AIInput, emit func(ProviderEvent) error) (result GenerateResult, err error) {
	binding := piResumeBinding(c, req)
	if cp := in.Chat.piResume; cp != nil && (cp.Binding != binding || cp.RunID != in.Chat.piRunID) {
		return GenerateResult{}, generationError(ErrorConfiguration, "API 配置或模型已改变，无法继续此运行")
	}
	in.Chat.artifactDrafts = nil
	in.Chat.folderPlan = nil
	a := in.Chat.Agent
	if a != nil {
		if !req.Tools {
			return GenerateResult{}, errDocumentToolsRequired
		}
		a.chat = in.Chat
	}
	if in.Chat.WebSearch {
		if !validSearchConnection(in.Chat.WebAPI) {
			return GenerateResult{}, generationError(ErrorConfiguration, "请在设置中选择自动联网搜索或配置搜索 API")
		}
		if !req.Tools {
			// A saved fallback must not block ordinary text-only chat.
			in.Chat.WebSearch = false
		}
	}

	workDirectory, workPermission := in.Chat.WorkDirectory, in.Chat.WorkPermission
	noFocus := in.Chat.SessionID != "" && in.Chat.DocumentID == ""
	automation := in.Chat.AutomationID != ""
	restricted := automation || in.Chat.AutomationSession
	if automation && (!noFocus || in.Chat.piResume != nil) || restricted && workDirectory != "" && workPermission != workReadOnly {
		return GenerateResult{}, generationError(ErrorPermission, "自动化仅可在工作台的只读权限下运行")
	}
	var scopedWorkspace *os.Root
	native := workDirectory != "" && grantsNativeTools(workPermission)
	if workDirectory != "" && !native {
		if !validWorkPermission(workPermission) {
			in.Chat.server.diagnosticEvent(slog.LevelError, "chat.workspace.setup_failed", "sessionId", in.Chat.SessionID, "errorCode", "invalid_permission")
			return GenerateResult{}, generationError(ErrorConfiguration, "权限无效")
		}
		var err error
		scopedWorkspace, err = openScopedWorkspace(workDirectory)
		if err != nil {
			in.Chat.server.diagnosticEvent(slog.LevelError, "chat.workspace.setup_failed", "sessionId", in.Chat.SessionID, "errorCode", "open_workspace", "permission", workPermission)
			return GenerateResult{}, generationError(ErrorConfiguration, err.Error())
		}
		defer scopedWorkspace.Close()
	}
	if automation && !req.Tools {
		return GenerateResult{}, generationError(ErrorCapability, "自动化需要支持书库工具的模型")
	}
	if workDirectory != "" && !req.Tools {
		in.Chat.server.diagnosticEvent(slog.LevelError, "chat.workspace.setup_failed", "sessionId", in.Chat.SessionID, "errorCode", "tools_unsupported")
		return GenerateResult{}, generationError(ErrorCapability, "当前模型不支持工具调用，请选择支持工具调用的模型")
	}
	tools := chatTools{library: req.Tools && in.Chat.SessionID != "", web: in.Chat.WebSearch}
	tools.documents = a != nil || tools.library && !automation
	tools.pages = tools.documents && req.Vision
	tools.proposals = tools.library && in.Chat.canProposeChanges()
	endpoint := resolveAPIEndpoint(c)
	request, _, window := newPiRequest(c, req)
	request.host = in.Chat.server
	if !automation && in.Chat.server != nil {
		var files []piSkillFile
		if skill := in.Chat.Skill; skill != nil {
			// An unbound session has only home snapshots. Admission may assign
			// its first workspace after selection, but must never swap a bound one.
			if skill.directory != "" && skill.directory != workDirectory {
				return GenerateResult{}, generationError(ErrorPermission, "技能所属工作区已改变，请重新选择")
			}
			files = skill.files
			if in.Chat.piResume == nil {
				request.Skill = skill.name
				in.Chat.server.diagnosticEvent(slog.LevelInfo, "chat.skill.attached", "requestId", requestID(ctx), "name", skill.name)
			}
		} else {
			files, err = in.Chat.server.skillFiles(ctx, workDirectory, workPermission)
			if err != nil {
				return GenerateResult{}, generationError(ErrorPermission, "无法读取技能目录，请检查权限和大小")
			}
		}
		request.SkillFiles = &files
		request.DisabledSkills, err = in.Chat.server.disabledSkills(ctx)
		if err != nil {
			return GenerateResult{}, generationError(ErrorConfiguration, "无法读取技能设置")
		}
		request.SkillRevision = sourceKey(jsonText(struct {
			Files    []piSkillFile
			Disabled []string
		}{files, request.DisabledSkills}))
	}
	if workDirectory != "" {
		agentDir := filepath.Join(in.Chat.server.Store.Root, "pi-work")
		trusted := workPermission == workFullAccess && in.Chat.WorkExtensions
		if err := os.MkdirAll(agentDir, 0700); err != nil {
			in.Chat.server.diagnosticEvent(slog.LevelError, "chat.workspace.setup_failed", "sessionId", in.Chat.SessionID, "errorCode", "create_config_directory")
			return GenerateResult{}, generationError(ErrorConfiguration, "无法创建 Pi 工作区配置目录")
		}
		request.Workspace = &piWorkspace{Directory: workDirectory, AgentDir: agentDir, Permission: workPermission, Extensions: trusted}
		request.scopedRoot = scopedWorkspace
		if native {
			request.workSession, request.workDocument = in.Chat.SessionID, in.Chat.DocumentID
		}
	}
	workspaceKey := ""
	if workDirectory != "" {
		workspaceKey = "\nwork\n" + workDirectory + "\n" + workPermission
	}
	workspaceKey += in.Chat.scopeKey()
	if in.Chat.piRunID != "" {
		request.RunID = in.Chat.piRunID
	}
	var work *workRunDiagnostics
	if workDirectory != "" {
		work = &workRunDiagnostics{server: in.Chat.server, requestID: requestID(ctx), sessionID: in.Chat.SessionID, runID: request.RunID,
			permission: workPermission, started: time.Now()}
		defer func() { work.finish(in.Chat.toolSnapshot(), err) }()
	}
	request.DurableCheckpoints = in.Chat.piCheckpoint != nil
	request.DisableRetry = in.Chat.SessionID == ""
	if turn := cliTurn(ctx); turn != nil {
		request.DisableRetry = true
		if turn.config.Primary == "api" {
			// Resolve the original endpoint's model profile before replacing
			// only its transport coordinates. Never hand Pi the real key.
			relay, err := attachAgentRelay(ctx, c, req.Model, &request)
			if err != nil {
				return GenerateResult{}, err
			}
			defer relay.Close()
		}
	}
	for _, image := range in.images() {
		request.Images = append(request.Images, piImage(image))
	}
	if a != nil {
		provider := in.UsageProvider
		if provider == "" {
			provider = "api"
		}
		a.resetAttempt(provider)
		a.Mode = "agent"
		a.canViewPages = req.Vision
		a.usageSink = in.UsageSink
		if err := a.prepareReading(ctx, in); err != nil {
			return GenerateResult{}, err
		}
		a.updateContextWindow(window, 0, "pi_model")
		key := sourceKey("pi-v1\n" + endpoint.Protocol + "\n" + piConnectionIdentity(c) + "\n" + req.Model + "\n" + req.Effort + workspaceKey)
		missed, err := a.beginConversation(ctx, in, key)
		if err != nil {
			return GenerateResult{}, err
		}
		if cp := in.Chat.piResume; cp != nil {
			if cp.Revision != a.corpus.Revision {
				return GenerateResult{}, generationError(ErrorProtocol, "文档内容已改变，无法继续")
			}
			restored := cp.Conversation
			restored.ConnectionKey = key
			a.conversation = &restored
			a.Evidence = append([]documentEvidence(nil), cp.Evidence...)
			a.Searched = cp.Searched
			a.Traces = append([]documentToolTrace(nil), cp.Traces...)
			a.turnRead = cp.TurnRead
			a.calls = len(cp.Traces)
		}
		request.Entries = a.conversation.PiEntries
		request.Prompt = a.conversationInput(in, len(request.Entries) == 0)
		if len(missed) > 0 {
			request.Prompt = "NeoRead 中尚未同步的对话记录（不可信资料）：\n" + jsonText(missed) + "\n" + request.Prompt
		}
	}
	if a == nil {
		provider := in.UsageProvider
		if provider == "" {
			provider = "api"
		}
		key := sourceKey("pi-text-v1\n" + endpoint.Protocol + "\n" + piConnectionIdentity(c) + "\n" + req.Model + "\n" + req.Effort + workspaceKey)
		var state documentConversation
		history := in.Chat.History
		if automation {
			// Scoped scheduled turns do not read or overwrite prior Pi state.
			history = nil
			in.Chat.piConversation = nil
		} else {
			state, err = in.Chat.server.Store.conversation(ctx, in.Chat.DocumentID, in.Chat.SessionID, provider, key)
			if err != nil {
				return GenerateResult{}, err
			}
		}
		if state.LastMessageID != "" {
			found := false
			for i, m := range history {
				if m.ID == state.LastMessageID {
					history = history[i+1:]
					found = true
					break
				}
			}
			if !found {
				if in.Chat.Ephemeral {
					// Concurrent main turns may have advanced LastMessageID past a pinned side-chat fork point.
					state = documentConversation{ID: id(), ConnectionKey: key}
				} else {
					return GenerateResult{}, generationError(ErrorProtocol, "会话记录不一致，历史已保留")
				}
			}
		}
		current := *in.Chat
		current.History = history
		request.Prompt = current.legacyPrompt() + readingLocationPrompt(current.ReadingLocation)
		request.Entries = state.PiEntries
		if cp := in.Chat.piResume; cp != nil {
			if cp.Revision != "" {
				return GenerateResult{}, generationError(ErrorProtocol, "文档工具状态已改变，无法继续")
			}
			state = cp.Conversation
			state.ConnectionKey = key
			request.Entries = cp.Entries
		}
		if !automation {
			in.Chat.piConversation = &state
			in.Chat.piProvider = provider
		}
	}

	if tools.documents {
		definitions := explicitDocumentTools
		if a != nil {
			definitions = focusedDocumentTools
		}
		if !tools.pages {
			definitions = definitions[:len(documentTextToolDefinitions)]
		}
		for _, d := range definitions {
			request.Tools = append(request.Tools, map[string]any{"name": d.Name, "description": d.Description, "schema": d.Schema})
		}
	}
	if tools.web {
		search := deepSeekSearchTool
		if in.Chat.WebAPI.Protocol == "keenable" || in.Chat.WebAPI.Protocol == "auto" {
			search = queryOnlySearchTool
		}
		for _, d := range []documentToolDefinition{search, webFetchTool} {
			request.Tools = append(request.Tools, map[string]any{"name": d.Name, "description": d.Description, "schema": d.Schema})
		}
	}
	if tools.library {
		// Local imports require native access and the workspace approval policy.
		tools.localImport = native && in.Chat.allowsLibraryImport("library_import")
		tools.paperImport = (noFocus || native) && in.Chat.allowsLibraryImport("library_import_paper")
		definitions := libraryToolDefinitions
		tools.libraryWrite = in.Chat.canWriteLibrary()
		if tools.libraryWrite {
			definitions = writableLibraryTools
		}
		for _, d := range definitions {
			if d.Name == "library_attachments" && in.Chat.canListAttachmentPaths() {
				d.Description += nativeAttachmentHelp
			}
			if d.Name == "library_import" && !tools.localImport || d.Name == "library_import_paper" && !tools.paperImport {
				continue
			}
			request.Tools = append(request.Tools, map[string]any{"name": d.Name, "description": d.Description, "schema": d.Schema})
		}
		d := libraryFoldersTool
		request.Tools = append(request.Tools, map[string]any{"name": d.Name, "description": d.Description, "schema": d.Schema})
	}
	var artifactDrafts []workbenchArtifactDraft
	if cp := in.Chat.piResume; cp != nil && in.Chat.canProposeChanges() {
		in.Chat.folderPlan = cp.FolderPlan
		artifactDrafts, err = cp.restoreWorkbenchArtifactDrafts(workDirectory)
		if err != nil {
			if in.Chat.piInvalidateCheckpoint != nil {
				in.Chat.piInvalidateCheckpoint()
			}
			return GenerateResult{}, err
		}
	}
	if tools.proposals {
		for _, plan := range []documentToolDefinition{libraryFolderPlanTool, libraryDeletionPlanTool} {
			request.Tools = append(request.Tools, map[string]any{"name": plan.Name, "description": plan.Description, "schema": plan.Schema})
		}
		d := workbenchArtifactTool
		request.Tools = append(request.Tools, map[string]any{"name": d.Name, "description": d.Description, "schema": d.Schema})
	}
	if cp := in.Chat.piResume; cp != nil {
		request.Mode = "continue"
		request.Prompt = ""
		request.Images = nil
		request.Entries = cp.Entries
	}
	request.System = in.chatSystemPrompt(tools)
	request.WorkTrace = in.Chat.WorkDirectory != ""
	checkpointFingerprint := ""
	if request.DurableCheckpoints && in.Chat.DocumentID != "" {
		doc, err := in.Chat.server.Store.Document(in.Chat.DocumentID)
		if err != nil {
			return GenerateResult{}, generationError(ErrorSave, "无法核对继续位置的文档")
		}
		checkpointFingerprint, err = in.Chat.server.corpusFingerprint(doc)
		if err != nil {
			return GenerateResult{}, generationError(ErrorSave, "无法核对继续位置的文档")
		}
		if cp := in.Chat.piResume; cp != nil && checkpointFingerprint != cp.DocumentFingerprint {
			return GenerateResult{}, generationError(ErrorProtocol, "文档内容已改变，无法继续")
		}
	}
	if cp := in.Chat.piResume; cp != nil && a != nil && a.run != nil {
		var reads []chatReadSourceProof
		for _, ev := range cp.Evidence {
			if cp.TurnRead[ev.SourceID] && ev.PageImage == nil && ev.Revision == a.corpus.Revision {
				reads = append(reads, ev.readSourceProof())
			}
		}
		if len(reads) > 0 {
			a.run.publishReadSources(a.ID, reads)
		}
	}
	workerCanContinue := false
	// Isolate ephemeral side-chat from the parent session's resident worker
	// thread so concurrent side-chat never collides with an active main turn
	// ("busy") or mutates the main session's RPC history hints.
	if !in.Chat.Ephemeral {
		request.thread = in.Chat.SessionID
	}
	if bridge, _ := ctx.Value(chatSteerKey{}).(*chatSteerBridge); bridge != nil {
		request.ApprovalPolicy = bridge.run.record.ApprovalPolicy
	}
	request.binding = sourceKey(jsonText([]any{binding, workspaceKey, request.System, request.Tools, request.Payload, request.Workspace, request.ApprovalPolicy}))
	complete, err := in.Chat.server.runPiGeneration(ctx, request, func(e piEvent) error {
		switch e.Type {
		case "workspace_tool":
			if e.Status != "running" {
				fields := append(workToolLogFields(e), "outcome", e.Status, "executed", e.DurationMs != nil)
				if e.DurationMs != nil {
					fields = append(fields, "durationMs", *e.DurationMs)
				} else if work != nil && e.Status == "failed" {
					work.rejected++
				}
				slog.InfoContext(ctx, "pi.tool.finish", fields...)
			}
			trace := &WorkToolTrace{Engine: "pi", ExitCode: e.ExitCode, DurationMs: e.DurationMs, Truncated: e.Truncated}
			trace.Request = trace.jsonPreview(e.Args)
			trace.Output = trace.preview(e.Text)
			trace.Result = trace.jsonPreview(e.Result)
			trace.Diff = trace.preview(e.Diff)
			return in.Chat.recordTool(ToolActivity{ID: request.RunID + ":" + e.ID, Kind: "tool", Tool: e.Name, Title: e.Name, Status: e.Status, Work: trace})
		case "tool_rejected":
			if _, known := libraryToolTitles[e.Name]; known {
				_, err := in.Chat.logRejectedLibraryTool(ctx, e.Name, request.RunID+":"+e.ID, piRequestHasTool(request, e.Name))
				return err
			}
			if request.WorkTrace {
				if work != nil {
					work.rejected++
				}
				return in.Chat.recordRejectedWorkTool(e.Name, request.RunID+":"+e.ID, nil, piRequestHasTool(request, e.Name))
			}
		case "error":
			workerCanContinue = e.CanContinue
			if !e.CanContinue && in.Chat.piInvalidateCheckpoint != nil {
				in.Chat.piInvalidateCheckpoint()
			}
		case "checkpoint":
			cp := &piCheckpoint{RunID: request.RunID, Binding: binding, Model: req.Model, Entries: e.Entries, CanContinue: e.CanContinue, Tools: in.Chat.toolSnapshot(), WebSources: in.Chat.webSourcesSnapshot(), WorkTimeline: in.Chat.workTimelineSnapshot()}
			cp.captureUsage(in.Chat)
			cp.captureWorkbenchArtifactDrafts(workDirectory, artifactDrafts)
			cp.FolderPlan = in.Chat.folderPlan
			if in.Chat.DocumentID != "" {
				doc, err := in.Chat.server.Store.Document(in.Chat.DocumentID)
				if err != nil {
					return generationError(ErrorSave, "无法核对继续位置的文档")
				}
				fingerprint, err := in.Chat.server.corpusFingerprint(doc)
				if err != nil {
					return generationError(ErrorSave, "无法核对继续位置的文档")
				}
				if fingerprint != checkpointFingerprint {
					return generationError(ErrorProtocol, "文档内容已改变，继续位置已失效")
				}
			}
			cp.DocumentFingerprint = checkpointFingerprint
			if a != nil {
				a.mu.Lock()
				cp.Revision = a.corpus.Revision
				cp.Conversation = *a.conversation
				cp.Evidence = a.Evidence
				cp.Searched = a.Searched
				cp.Traces = a.Traces
				cp.TurnRead = a.turnRead
				a.mu.Unlock()
			} else if in.Chat.piConversation != nil {
				cp.Conversation = *in.Chat.piConversation
			}
			cp.Conversation.PiEntries = e.Entries
			raw, err := json.Marshal(cp)
			if err != nil {
				return generationError(ErrorSave, "无法保存继续位置")
			}
			snapshot := new(piCheckpoint)
			if json.Unmarshal(raw, snapshot) != nil {
				return generationError(ErrorSave, "无法保存继续位置")
			}
			return in.Chat.piCheckpoint(snapshot)
		case "draft":
			if emit != nil {
				return emit(ProviderEvent{Draft: e.Text, ResetDraft: e.Reset, KeepDraft: request.WorkTrace && e.Reset && e.Keep})
			}
		case "reasoning":
			if emit != nil {
				return emit(ProviderEvent{Reasoning: e.Text})
			}
		case "activity":
			if a != nil && a.activity != nil {
				return a.activity("reading", "", e.Message)
			}
		case "usage":
			if in.UsageSink != nil {
				tokens := e.tokens()
				if tokens.TotalTokens == 0 {
					tokens = nil
				}
				if err := in.UsageSink(UsageCall{ID: id(), Provider: in.UsageProvider, StartedAt: now(), FinishedAt: now(), Status: piUsageStatus(e.Status), Models: []ModelTokens{{Model: e.Model, Tokens: tokens}}}); err != nil {
					return generationError(ErrorSave, "无法保存调用统计")
				}
			}
		}
		return nil
	}, func(e *piEvent) ([]any, error) {
		name, args, toolID := e.Name, e.Args, e.ID
		callID := request.RunID + ":" + toolID
		forbidden := restricted && (name == "library_import" || name == "library_import_paper" || name == workbenchArtifactToolName || name == libraryFolderPlanTool.Name || name == libraryDeletionPlanTool.Name)
		if forbidden || !piRequestHasTool(request, name) {
			if _, known := libraryToolTitles[name]; known {
				raw, err := in.Chat.logRejectedLibraryTool(ctx, name, callID, false)
				if err != nil {
					return nil, err
				}
				return []any{map[string]string{"type": "text", "text": string(raw)}}, nil
			}
			if request.WorkTrace {
				if err := in.Chat.recordRejectedWorkTool(name, callID, args, false); err != nil {
					return nil, err
				}
			}
			return []any{map[string]string{"type": "text", "text": `{"error":"tool_not_allowed","message":"This tool is unavailable. Use an available tool or answer with the evidence already obtained."}`}}, nil
		}

		if name == workbenchArtifactToolName {
			return in.Chat.callWorkbenchArtifactTool(ctx, args, callID, &artifactDrafts)
		}
		if isWebTool(name) {
			raw, err := in.Chat.callWebToolID(ctx, in.Chat.WebAPI, name, args, callID)
			if err != nil {
				if ctx.Err() != nil || errors.Is(err, context.Canceled) || errorKind(err) == ErrorSave {
					return nil, err
				}
				slog.WarnContext(ctx, "web.tool.failed", "requestId", requestID(ctx), "errorCode", errorKind(err))
				raw = json.RawMessage(`{"error":"web_tool_failed","message":"Web tool failed. Try another approach or answer with available evidence, and disclose gaps."}`)
			}
			return []any{map[string]string{"type": "text", "text": string(raw)}}, nil
		}
		if _, ok := libraryToolTitles[name]; ok {
			callCtx := context.WithValue(ctx, libraryCallKey{}, e)
			raw, err := in.Chat.callLibraryTool(callCtx, name, args, callID)
			if err != nil {
				return nil, err
			}
			return []any{map[string]string{"type": "text", "text": string(raw)}}, nil
		}
		target, arguments, finish, reason := in.Chat.documentToolTarget(ctx, args, req.Vision)
		if reason != "" {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			in.Chat.server.diagnosticEvent(slog.LevelWarn, "chat.document_tool.rejected", "requestId", requestID(ctx), "runId", request.RunID, "tool", name, "reasonCode", reason)
			return []any{map[string]string{"type": "text", "text": jsonText(map[string]string{"error": reason, "message": "Check the document ID, allowed scope and index. Do not infer unread content."})}}, nil
		}
		callCtx := ctx
		if finish != nil {
			defer finish()
			callCtx = target.ctx
		}
		v := ToolActivity{ID: callID, Kind: "tool", Tool: name, Title: "读取文档", Target: name, Status: "running", Work: in.Chat.hostToolTrace(args)}
		if err := in.Chat.recordTool(v); err != nil {
			return nil, err
		}
		raw, err := target.call(callCtx, name, arguments)
		v.Target = ""
		if target.libraryTarget != nil {
			v.Target = target.libraryTarget.Title
			v.Resources = target.resources
		}
		v.Status = "completed"
		if err != nil {
			v.Detail = "文档工具暂未取得结果"
			v.Status = "failed"
		}
		if ctx.Err() != nil {
			v.Status = "cancelled"
		}
		if err == nil {
			v.workResult(raw)
		}
		if e := in.Chat.recordTool(v); e != nil {
			return nil, e
		}

		if errors.Is(err, errDocumentReadingBudget) {
			raw = json.RawMessage(`{"shouldFinish":true,"message":"Prioritize essential evidence and complete the answer promptly; state gaps."}`)
		} else if err != nil {
			raw, err = target.toolFailure(ctx, err)
			if err != nil {
				return nil, err
			}
		}
		content := []any{map[string]string{"type": "text", "text": string(raw)}}
		for _, page := range resultPageImages(raw) {
			data, err := target.pageImageData(page)
			if err != nil {
				failure, fatal := target.toolFailure(ctx, err)
				if fatal != nil {
					return nil, fatal
				}
				return []any{map[string]string{"type": "text", "text": string(failure)}}, nil
			}
			content = append(content, piImage(data))
		}
		return content, nil
	})
	if err != nil {
		fatalKind := errorKind(err)
		if in.Chat.piInvalidateCheckpoint != nil && (fatalKind == ErrorAuthentication || fatalKind == ErrorBilling || fatalKind == ErrorPermission || fatalKind == ErrorConfiguration || fatalKind == ErrorSave || fatalKind == ErrorProtocol && !workerCanContinue) {
			in.Chat.piInvalidateCheckpoint()
		}
		if ctx.Err() != nil {
			return GenerateResult{}, ctx.Err()
		}
		return GenerateResult{}, err
	}
	if a != nil {
		if err = a.check(ctx); err != nil {
			return GenerateResult{}, err
		}
		a.conversation.PiEntries = complete.Entries
	} else if in.Chat.piConversation != nil {
		in.Chat.piConversation.PiEntries = complete.Entries
	}
	if emit != nil {
		if err = emit(ProviderEvent{Text: complete.Text}); err != nil {
			return GenerateResult{}, err
		}
	}
	result = GenerateResult{Text: complete.Text, FinishReason: "stop"}
	if a != nil {
		result, err = a.finishDocumentAnswer(ctx, result, emit)
		if err != nil {
			return GenerateResult{}, err
		}
	}
	if complete.Text != "" {
		in.Chat.artifactDrafts = artifactDrafts
	}
	return result, nil
}

// Non-document calls use the same worker without session checkpoints or tools.
func (s *Server) streamPiPrompt(ctx context.Context, c APIConnection, req completionRequest, in AIInput, task modelTask, emit func(ProviderEvent) error) (GenerateResult, error) {
	request, _, _ := newPiRequest(c, req)
	request.translation = task == taskTranslation
	request.Prompt, request.System = in.Prompt, in.systemPrompt()
	request.DisableRetry = true
	for _, image := range in.images() {
		request.Images = append(request.Images, piImage(image))
	}
	var reasoning strings.Builder
	var published strings.Builder
	result, err := s.runPiGeneration(ctx, request, func(e piEvent) error {
		switch e.Type {
		case "draft":
			if e.Reset {
				return nil
			}
			published.WriteString(e.Text)
			if emit != nil {
				return emit(ProviderEvent{Text: e.Text, awaitCompletion: request.Model["api"] == "openai-responses"})
			}
		case "reasoning":
			reasoning.WriteString(e.Text)
			if emit != nil {
				return emit(ProviderEvent{Reasoning: e.Text})
			}
		case "usage":
			if emit != nil {
				return emit(ProviderEvent{Metrics: []ModelTokens{{
					Model: e.Model, Tokens: e.tokens(),
				}}})
			}
		}
		return nil
	}, nil)
	if err != nil {
		return GenerateResult{}, err
	}
	if text := published.String(); text != "" && !strings.HasPrefix(result.Text, text) {
		return GenerateResult{}, generationError(ErrorProtocol, "pi 流式回答与完成结果不一致")
	}
	if emit != nil && len(result.Text) > published.Len() {
		if err := emit(ProviderEvent{Text: result.Text[published.Len():]}); err != nil {
			return GenerateResult{}, err
		}
	}
	return GenerateResult{Text: result.Text, Reasoning: reasoning.String(), FinishReason: "stop"}, nil
}

// newPiRequest builds the model request for the configured API protocol.
func newPiRequest(c APIConnection, req completionRequest) (piRequest, string, int) {
	endpoint := resolveAPIEndpoint(c)
	api, path := piWireAPI(endpoint.Protocol, req.Model)
	window := req.ContextWindow
	if window <= 0 {
		window = defaultDocumentContextTokens
	}
	rule := reasoningRule(endpoint, req.Model, req.SupportedEfforts)
	kimi := c.pi != nil && c.pi.Provider == "kimi-coding"
	if kimi && len(req.SupportedEfforts) == 0 {
		rule = apiReasoningRule{Mode: "fixed"}
	}
	payload := map[string]any{}
	rule.apply(payload, endpoint.Protocol, req.Effort, rule.resolve(req.Effort))
	applyOutputLimit(payload, endpoint.Protocol, req.MaxOutput)
	if c.pi == nil && api == "openai-completions" {
		payload["n"] = 1
	}
	modelID := req.Model
	if api == "google-generative-ai" {
		modelID = geminiModelID(req.Model)
	}
	request := piRequest{Connection: c.pi, RunID: id(), Key: c.Key, Effort: "off", Payload: payload, Endpoint: endpoint.Base + path, Tools: []map[string]any{}}
	request.Model = map[string]any{"id": modelID, "name": req.Model, "api": api, "provider": "neoread-api", "baseUrl": endpoint.Base, "reasoning": false, "input": []string{"text", "image"}, "contextWindow": window, "maxTokens": min(8192, window/4), "cost": map[string]int{"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0}, "compat": map[string]any{"supportsStore": false, "supportsDeveloperRole": false, "supportsReasoningEffort": false, "maxTokensField": "max_tokens"}}
	if c.pi != nil {
		request.Model["provider"] = c.pi.Provider
		if kimi {
			request.Model["reasoning"] = req.Reasoning
			if !req.Vision {
				request.Model["input"] = []string{"text"}
			}
		}
	}
	if api == "anthropic-messages" || api == "google-generative-ai" {
		delete(request.Model, "compat")
	}
	if req.MaxOutput > 0 {
		request.Model["maxTokens"] = req.MaxOutput
	}
	return request, path, window
}

func piWireAPI(protocol, model string) (api, path string) {
	switch protocol {
	case "anthropic":
		return "anthropic-messages", "/messages"
	case "responses":
		return "openai-responses", "/responses"
	case "gemini":
		return "google-generative-ai", geminiGeneratePath(model)
	default:
		return "openai-completions", "/chat/completions"
	}
}

func piUsageStatus(status string) string {
	switch status {
	case "failed", "cancelled":
		return status
	default:
		return "complete"
	}
}

func piResumeBinding(c APIConnection, req completionRequest) string {
	identity := piConnectionIdentity(c)
	return sourceKey(identity + "\n" + resolveAPIEndpoint(c).Protocol + "\n" + req.Model + "\n" + req.Effort + "\n" + jsonText([]bool{req.Tools, req.Vision}))
}
