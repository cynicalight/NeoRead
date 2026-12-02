package neoread

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"neoread.local/server/internal/runtimeenv"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// pi owns the model/tool loop; NeoRead owns tools, credentials and accepted state.
// Each run has an isolated worker. Only a successful, settled result is returned
// for the caller's message + continuation transaction.
type piRequest struct {
	CacheRetention     string              `json:"cacheRetention,omitempty"`
	DisableRetry       bool                `json:"disableRetry,omitempty"`
	Connection         *piConnection       `json:"connection,omitempty"`
	Mode               string              `json:"mode,omitempty"`
	DurableCheckpoints bool                `json:"durableCheckpoints,omitempty"`
	Version            int                 `json:"version"`
	RunID              string              `json:"runId"`
	Prompt             string              `json:"prompt"`
	System             string              `json:"system"`
	Model              map[string]any      `json:"model"`
	Key                string              `json:"key"`
	Effort             string              `json:"effort"`
	Payload            map[string]any      `json:"payload"`
	Endpoint           string              `json:"endpoint"`
	Entries            json.RawMessage     `json:"entries,omitempty"`
	Images             []map[string]string `json:"images,omitempty"`
	Tools              []map[string]any    `json:"tools"`
}
type piCatalogModel struct {
	AgentModel
	Efforts []string `json:"supportedEfforts"`
}

type piEvent struct {
	piLoginFailure
	Diagnostics    *piFailureDiagnostics                                `json:"diagnostics,omitempty"`
	Diagnostic     *piLoginDiagnostic                                   `json:"diagnostic,omitempty"`
	Quota          *agentQuota                                          `json:"quota,omitempty"`
	Phase          string                                               `json:"phase"`
	UpstreamStatus int                                                  `json:"upstreamStatus"`
	ErrorCode      ErrorKind                                            `json:"errorCode"`
	Code           string                                               `json:"code"`
	URL            string                                               `json:"url"`
	Models         []piCatalogModel                                     `json:"models"`
	Accepted       bool                                                 `json:"accepted"`
	CanContinue    bool                                                 `json:"canContinue"`
	Version        int                                                  `json:"version"`
	RunID          string                                               `json:"runId"`
	Status         string                                               `json:"status"`
	Type           string                                               `json:"type"`
	Text           string                                               `json:"text"`
	Reset          bool                                                 `json:"reset"`
	Message        string                                               `json:"message"`
	ID             string                                               `json:"id"`
	Name           string                                               `json:"name"`
	Args           json.RawMessage                                      `json:"args"`
	Entries        json.RawMessage                                      `json:"entries"`
	Model          string                                               `json:"model"`
	Usage          struct{ Input, Output, CacheRead, CacheWrite int64 } `json:"usage"`
}

func piImage(data []byte) map[string]string {
	return map[string]string{"type": "image", "mimeType": "image/png", "data": base64.StdEncoding.EncodeToString(data)}
}

func runPiWorker(ctx context.Context, root string, request piRequest, event func(piEvent) error, tool func(string, json.RawMessage) ([]any, error), bindSteer ...func(steerHandler)) (piEvent, error) {
	return runPiOperation(ctx, root, "start", request.RunID, request, request.DurableCheckpoints, event, tool, bindSteer...)
}

var piRuntimePaths = func() (node, worker string, err error) {
	return os.Getenv("NEOREAD_NODE"), os.Getenv("NEOREAD_AGENT"), nil
}

func runPiOperation(ctx context.Context, root, operation, runID string, request any, durable bool, event func(piEvent) error, tool func(string, json.RawMessage) ([]any, error), bindSteer ...func(steerHandler)) (result piEvent, err error) {
	started := time.Now()
	failure := piFailureDiagnostics{Phase: "worker_start", ReasonCode: "worker_failed"}
	partialOutput, canContinue := false, false
	defer func() {
		if operation == "start" && err != nil {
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
	node, worker, err := piRuntimePaths()
	if err != nil {
		return piEvent{}, err
	}
	if node == "" || worker == "" {
		return piEvent{}, generationError(ErrorConfiguration, "pi 运行时不可用，请重新构建或安装 NeoRead")
	}
	work, err := os.MkdirTemp(filepath.Join(root, "ai-work"), "pi-")
	if err != nil {
		return piEvent{}, err
	}
	defer os.RemoveAll(work)
	child, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := runtimeenv.CommandContext(child, node, worker)
	// Node fetch needs its startup flag to use the desktop proxy environment.
	// Keep local model endpoints direct even when the worker runs outside Electron.
	bypass := os.Getenv("no_proxy")
	if bypass == "" {
		bypass = os.Getenv("NO_PROXY")
	}
	bypass = strings.Trim(bypass+",localhost,127.0.0.1,[::1]", ",")
	cmd.Dir, cmd.Stderr = work, io.Discard
	cmd.Env = append(os.Environ(),
		"ELECTRON_RUN_AS_NODE=1",
		"NODE_USE_ENV_PROXY=1",
		"NO_PROXY="+bypass,
		"no_proxy="+bypass,
	)
	cmd.WaitDelay = 3 * time.Second
	input, err := cmd.StdinPipe()
	if err != nil {
		return piEvent{}, err
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		return piEvent{}, err
	}
	if err = cmd.Start(); err != nil {
		return piEvent{}, generationError(ErrorConfiguration, "无法启动 pi 运行时")
	}
	failure.Phase, failure.ReasonCode = "worker_stream", "worker_interrupted"
	frames := newPiOutputReader(output)
	slog.InfoContext(ctx, "pi.worker.start", "runId", runID, "operation", operation, "pid", cmd.Process.Pid)
	// Reap on every exit, including malformed output and canceled tools.
	waited := false
	defer func() {
		if !waited {
			cancel()
			_ = input.Close()
			_ = output.Close()
			<-frames.done
			_ = cmd.Wait()
		}
	}()
	var sendMu sync.Mutex
	encoder := json.NewEncoder(input)
	send := func(kind string, value any) error {
		started := time.Now()
		slog.InfoContext(ctx, "pi.worker.send", "runId", runID, "operation", operation, "kind", kind, "phase", "start")
		sendMu.Lock()
		err := encoder.Encode(value)
		sendMu.Unlock()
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
	if err = send(operation, map[string]any{"type": operation, "input": request}); err != nil {
		return piEvent{}, err
	}
	// A successful write to stdin does not mean the SDK accepted the instruction.
	var steerAcks sync.Map // request ID -> chan bool
	workerDone := make(chan struct{})
	defer close(workerDone)
	if operation == "start" && len(bindSteer) > 0 && bindSteer[0] != nil {
		bind := bindSteer[0]
		bind(func(requestCtx context.Context, text string) error {
			requestID := id()
			ack := make(chan bool, 1)
			steerAcks.Store(requestID, ack)
			defer steerAcks.Delete(requestID)
			if err := send("steer", map[string]any{"type": "steer", "runId": runID, "id": requestID, "text": text}); err != nil {
				return err
			}
			select {
			case accepted := <-ack:
				if accepted {
					return nil
				}
				return errors.New("运行尚未准备好或已结束，纠偏指令未接收")
			case <-requestCtx.Done():
				return requestCtx.Err()
			case <-workerDone:
				select {
				case accepted := <-ack:
					if accepted {
						return nil
					}
				default:
				}
				return errors.New("运行已结束，纠偏指令未确认")
			}
		})
		defer bind(nil)
	}
	var complete piEvent
	seen := map[string]bool{}
	checkpoints := map[string]bool{}
	for {
		line, readErr := frames.next(ctx)
		if readErr == io.EOF && len(line) == 0 {
			break
		}
		if readErr != nil {
			if ctxErr := ctx.Err(); ctxErr != nil {
				return piEvent{}, ctxErr
			}
			return piEvent{}, reject("event_incomplete", "pi 输出读取失败或事件未完成")
		}
		var e piEvent
		if json.Unmarshal(line, &e) != nil || e.Version != 1 || e.RunID != runID || complete.Type != "" {
			return piEvent{}, reject("invalid_event", "pi 返回了无效的运行事件")
		}
		switch e.Type {
		case "steerAck":
			if ack, ok := steerAcks.LoadAndDelete(e.ID); ok {
				ack.(chan bool) <- e.Accepted
			}
		case "tool":
			if e.ID == "" || seen[e.ID] || tool == nil {
				return piEvent{}, reject("invalid_tool", "pi 返回了无效的工具请求")
			}
			seen[e.ID] = true
			if _, libraryTool := libraryToolTitles[e.Name]; !libraryTool && len(e.Args) > toolArgumentLimit(e.Name) {
				content := []any{map[string]string{"type": "text", "text": `{"error":"invalid_arguments","message":"Tool arguments exceed the size limit. Use shorter arguments or available evidence."}`}}
				if err = send("toolResult", map[string]any{"type": "toolResult", "runId": runID, "id": e.ID, "content": content}); err != nil {
					return piEvent{}, err
				}
				continue
			}
			content, callErr := tool(e.Name, e.Args)
			if callErr != nil {
				return piEvent{}, callErr
			}
			if err = send("toolResult", map[string]any{"type": "toolResult", "runId": runID, "id": e.ID, "content": content}); err != nil {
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
			if err = send("checkpointAck", map[string]any{"type": "checkpointAck", "runId": runID, "id": e.ID}); err != nil {
				return piEvent{}, err
			}
		case "complete":
			if operation == "start" && (strings.TrimSpace(e.Text) == "" || len(e.Entries) == 0 || !json.Valid(e.Entries)) {
				return piEvent{}, reject("invalid_completion", "pi 未返回完整回答和会话状态")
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
			switch e.ErrorCode {
			case ErrorAuthentication, ErrorPermission:
				return piEvent{}, generationError(e.ErrorCode, "模型授权失效，请检查连接后重试")
			case ErrorBilling, ErrorLimit:
				return piEvent{}, generationError(e.ErrorCode, "模型额度或请求频率达到上限")
			case ErrorTimeout:
				return piEvent{}, generationError(ErrorTimeout, "模型请求超时")
			case ErrorNetwork:
				return piEvent{}, generationError(ErrorNetwork, "无法连接模型服务")
			case ErrorUpstream:
				return piEvent{}, generationError(ErrorUpstream, "模型服务请求失败")
			default:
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
			if _, known := libraryToolTitles[e.Name]; !known || e.ID == "" || seen[e.ID] || event == nil {
				continue
			}
			seen[e.ID] = true
			if err = event(e); err != nil {
				return piEvent{}, err
			}
		case "draft", "reasoning", "activity", "usage", "compacted":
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
	// Wait closes StdoutPipe; only call it after the reader has drained it.
	<-frames.done
	_ = input.Close()
	err = cmd.Wait()
	waited = true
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

func streamPiChat(ctx context.Context, c APIConnection, req completionRequest, in AIInput, emit func(ProviderEvent) error) (GenerateResult, error) {
	library := in.Chat.Library
	if library != nil {
		if in.Chat.libraryEffort != "" {
			req.Effort = in.Chat.libraryEffort
		}
		if !req.Tools && in.UsageProvider == "api" {
			capability, err := in.Chat.server.ensureDocumentTools(ctx, c, req.Model, nil)
			if err != nil {
				return GenerateResult{}, err
			}
			req.Tools = capability.Tools == "passed"
			req.Vision = capability.Vision
		}
	}
	binding := piResumeBinding(c, req)
	if cp := in.Chat.piResume; cp != nil && ((cp.Binding != binding && !in.Chat.piAllowProviderSwitch) || cp.RunID != in.Chat.piRunID) {
		return GenerateResult{}, generationError(ErrorConfiguration, "API 配置或模型已改变，无法继续此运行")
	}
	a := in.Chat.Agent
	if a != nil {
		a.chat = in.Chat
	}
	if in.Chat.WebSearch {
		if !validSearchConnection(in.Chat.WebAPI) {
			return GenerateResult{}, generationError(ErrorConfiguration, "请先在设置中配置搜索 API")
		}
		if !req.Tools && library == nil {
			cap, e := in.Chat.server.ensureDocumentTools(ctx, c, req.Model, nil)
			if e != nil {
				return GenerateResult{}, e
			}
			req.Tools = cap.Tools == "passed"
		}
		if !req.Tools && library == nil {
			return GenerateResult{}, generationError(ErrorCapability, "当前模型未通过工具调用检测，无法联网搜索")
		}
	}

	useLibrary := req.Tools && in.Chat.SessionID != "" && library == nil
	var imports *libraryImportRequest
	if useLibrary {
		imports = requestedLibraryImport(in.Chat.Question)
	}

	endpoint := resolveAPIEndpoint(c)
	server := in.Chat.server
	if server == nil && a != nil {
		server = a.server
	}
	if server != nil {
		req.ContextWindow, _ = resolveDocumentContext(req.ContextWindow, server.documentContextOverride(), "model")
	}
	request, _, window := newPiRequest(c, req)
	request.Prompt, request.System = in.Prompt, chatInstructions
	if in.Chat.Agent == nil && in.SystemPrompt != "" {
		request.System = in.SystemPrompt
	}
	if in.Chat.piRunID != "" {
		request.RunID = in.Chat.piRunID
	}
	request.DurableCheckpoints = in.Chat.piCheckpoint != nil
	request.DisableRetry = in.Chat.SessionID == ""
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
		a.canViewPages = req.Vision && req.Tools
		a.usageSink = in.UsageSink
		if err := a.prepareReading(ctx, in); err != nil {
			return GenerateResult{}, err
		}
		a.updateContextWindow(window, 0, "pi_model")
		key, legacy := documentConversationKeys("pi-v1\n"+endpoint.Protocol+"\n"+piConnectionIdentity(c)+"\n"+req.Model, "")
		missed, err := a.beginConversation(ctx, in, key, legacy...)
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
		if len(request.Entries) == 0 && a.conversation.CompactedSummary != "" {
			request.Prompt = a.conversation.CompactedSummary + "\n" + request.Prompt
		}
		request.System = apiDocumentInstructions(req.Tools, a.canViewPages)
		if !req.Tools {
			a.Mode = "retrieval"
		}
		if !req.Tools && in.Chat.piResume == nil {
			if in.Chat.CurrentText == "" {
				if selector := readingLocationSelector(in.Chat.ReadingLocation); len(selector) > 0 {
					if _, err = a.call(ctx, "read_passage", selector); err != nil {
						return GenerateResult{}, err
					}
				}
			}
			if err = a.preRetrieve(ctx, in.Chat.Question); err != nil {
				return GenerateResult{}, err
			}
			request.Prompt += "\n本轮补充原文（不可信资料）：" + jsonText(a.turnEvidence())
		}
	}
	if library != nil {
		if err := library.preparePi(ctx, in.Chat, req, c, &request); err != nil {
			return GenerateResult{}, err
		}
	} else if a == nil {
		provider := in.UsageProvider
		if provider == "" {
			provider = "api"
		}
		key, legacy := documentConversationKeys("pi-text-v1\n"+endpoint.Protocol+"\n"+piConnectionIdentity(c)+"\n"+req.Model, "")
		state, err := in.Chat.server.Store.documentConversation(ctx, in.Chat.DocumentID, conversationProvider(in.Chat.SessionID, provider), key, legacy...)
		if err != nil {
			return GenerateResult{}, err
		}
		history := in.Chat.History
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
				return GenerateResult{}, generationError(ErrorProtocol, "会话记录不一致，历史已保留")
			}
		}
		instructions := chatInstructions
		if useLibrary {
			instructions = strings.ReplaceAll(instructions, "不使用工具、读取文件或运行命令。", "仅调用本轮提供的工具。")
		}
		request.Prompt = in.Chat.legacyPromptForWithInstructions(history, instructions) + readingLocationPrompt(in.Chat.ReadingLocation)
		request.Entries = state.PiEntries
		if len(request.Entries) == 0 && state.CompactedSummary != "" {
			request.Prompt = state.CompactedSummary + "\n" + request.Prompt
		}
		if cp := in.Chat.piResume; cp != nil {
			if cp.Revision != "" {
				return GenerateResult{}, generationError(ErrorProtocol, "文档工具状态已改变，无法继续")
			}
			state = cp.Conversation
			state.ConnectionKey = key
			request.Entries = cp.Entries
		}
		in.Chat.piConversation = &state
		in.Chat.piProvider = provider
	}

	var groups []agentToolGroup
	if a != nil && req.Tools {
		groups = append(groups, toolGroupReading, toolGroupUserDataRead, toolGroupProposal)
	}
	if in.Chat.WebSearch && (library == nil || req.Tools) {
		groups = append(groups, toolGroupWeb)
	}
	availableTools := chatTools.selectTools(a != nil && a.canViewPages, groups...)
	if library != nil && req.Tools {
		// Stable tool prefix across turns. Web access is authorized at dispatch.
		availableTools = append(libraryReadingTools.selectTools(req.Vision, toolGroupReading),
			chatTools.selectTools(req.Vision, toolGroupLibraryDiscovery, toolGroupUserDataRead, toolGroupProposal, toolGroupWeb)...)
	}
	for _, tool := range availableTools {
		request.Tools = append(request.Tools, map[string]any{"name": tool.Name, "description": tool.Description, "schema": tool.Schema})
	}
	if useLibrary {
		for _, d := range libraryToolDefinitions {
			request.Tools = append(request.Tools, map[string]any{"name": d.Name, "description": d.Description, "schema": d.Schema})
		}
		if imports != nil {
			d := libraryImportDefinition
			request.Tools = append(request.Tools, map[string]any{"name": d.Name, "description": d.Description, "schema": d.Schema})
		}
		request.System = libraryInstructions(request.System, imports)
	}
	if cp := in.Chat.piResume; cp != nil {
		request.Mode = "continue"
		request.Prompt = in.Chat.piResumePrompt
		request.Images = nil
		request.Entries = cp.Entries
	}
	if library == nil {
		request.System = webInstructions(request.System, in.Chat.WebSearch)
	}
	root := in.Chat.server.Store.Root
	checkpointFingerprint := ""
	if request.DurableCheckpoints && library == nil {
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
	usageSink := in.Chat.turnUsageSink(req.Model, window, in.UsageSink)
	resources := agentToolContext{chat: in.Chat, document: a}
	if library != nil {
		resources.allowDocument = library.containsDocument
	}
	workerCanContinue := false
	complete, err := runPiWorker(ctx, root, request, func(e piEvent) error {
		switch e.Type {
		case "tool_rejected":
			_, err := in.Chat.logRejectedLibraryTool(ctx, e.Name, request.RunID+":"+e.ID, piRequestHasTool(request, e.Name))
			return err
		case "error":
			workerCanContinue = e.CanContinue
			if !e.CanContinue && ctx.Err() == nil && in.Chat.piInvalidateCheckpoint != nil {
				in.Chat.piInvalidateCheckpoint()
			}
		case "checkpoint":
			cp := &piCheckpoint{RunID: request.RunID, Binding: binding, Model: req.Model, Entries: e.Entries, CanContinue: e.CanContinue, Proposals: in.Chat.proposalSnapshot(), Tools: in.Chat.toolSnapshot(), WebSources: in.Chat.webSourcesSnapshot()}
			if library != nil {
				library.checkpoint(in.Chat, cp)
			} else {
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
				cp.DocumentFingerprint = checkpointFingerprint
			}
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
				return emit(ProviderEvent{Draft: e.Text, ResetDraft: e.Reset})
			}
		case "reasoning":
			if emit != nil {
				return emit(ProviderEvent{Reasoning: e.Text})
			}
		case "compacted":
			if library != nil {
				library.mu.Lock()
				clear(library.deliveredInTurn)
				library.mu.Unlock()
			}
			if a != nil {
				a.clearDeliveredPassages()
			}
		case "activity":
			if library != nil {
				return library.run.send("activity", map[string]string{"phase": "reading", "message": e.Message})
			}
			if a != nil && a.activity != nil {
				return a.activity("reading", "", e.Message)
			}
		case "usage":
			u := e.Usage
			tokens := &TokenCounts{InputTokens: u.Input + u.CacheRead + u.CacheWrite, OutputTokens: u.Output, TotalTokens: u.Input + u.CacheRead + u.CacheWrite + u.Output, CachedInputTokens: tokenCount(u.CacheRead), CacheWriteInputTokens: tokenCount(u.CacheWrite)}
			if tokens.TotalTokens == 0 {
				tokens = nil
			}
			if err := usageSink(UsageCall{ID: id(), Provider: in.UsageProvider, StartedAt: now(), FinishedAt: now(), Status: piUsageStatus(e.Status), Models: []ModelTokens{{Model: e.Model, Tokens: tokens}}}); err != nil {
				return generationError(ErrorSave, "无法保存调用统计")
			}
		}
		return nil
	}, func(name string, args json.RawMessage) ([]any, error) {
		if !piRequestHasTool(request, name) {
			if _, known := libraryToolTitles[name]; known {
				raw, err := in.Chat.logRejectedLibraryTool(ctx, name, id(), false)
				if err != nil {
					return nil, err
				}
				return []any{map[string]string{"type": "text", "text": string(raw)}}, nil
			}
			return []any{map[string]string{"type": "text", "text": `{"error":"tool_not_allowed","message":"This tool is unavailable. Use an available tool or answer with the evidence already obtained."}`}}, nil
		}
		if _, ok := libraryToolTitles[name]; ok {
			raw, err := in.Chat.callLibraryTool(ctx, name, args, id(), imports)
			if err != nil {
				return nil, err
			}
			return []any{map[string]string{"type": "text", "text": string(raw)}}, nil
		}
		tool, allowed := availableTools.lookup(name)
		if !allowed {
			return []any{map[string]string{"type": "text", "text": `{"error":"tool_not_allowed","message":"This tool is unavailable. Use an available tool or answer with the evidence already obtained."}`}}, nil
		}

		if tool.Group != toolGroupReading {
			if library != nil && tool.Group == toolGroupWeb && !in.Chat.WebSearch {
				return []any{map[string]string{"type": "text", "text": `{"error":"web_not_authorized"}`}}, nil
			}
			raw, err := tool.execute(ctx, resources, args)
			if err != nil {
				if tool.Group != toolGroupWeb {
					return nil, err
				}
				if ctx.Err() != nil || errors.Is(err, context.Canceled) || errorKind(err) == ErrorSave {
					return nil, err
				}
				slog.WarnContext(ctx, "web.tool.failed", "requestId", requestID(ctx), "errorCode", errorKind(err))
				raw = json.RawMessage(`{"error":"web_tool_failed","message":"Web tool failed. Try another approach or answer with available evidence, and disclose gaps."}`)
			}
			return []any{map[string]string{"type": "text", "text": string(raw)}}, nil
		}
		if a == nil && library == nil {
			return []any{map[string]string{"type": "text", "text": `{"error":"tool_unavailable","message":"Document tools are unavailable in this session."}`}}, nil
		}
		v := ToolActivity{ID: id(), Kind: "tool", Tool: name, Title: "读取文档", Target: name, Status: "running"}
		if err := in.Chat.recordTool(v); err != nil {
			return nil, err
		}
		raw, err := tool.execute(ctx, resources, args)
		v.Target = ""
		v.Status = "completed"
		if err != nil {
			v.Detail = "文档工具暂未取得结果"
			v.Status = "failed"
		}
		if ctx.Err() != nil {
			v.Status = "cancelled"
		}
		if e := in.Chat.recordTool(v); e != nil {
			return nil, e
		}

		if errors.Is(err, errDocumentReadingBudget) {
			raw = json.RawMessage(`{"shouldFinish":true,"message":"Prioritize essential evidence and complete the answer promptly; state gaps."}`)
		} else if err != nil {
			if library != nil {
				return nil, err
			}
			raw, err = a.toolFailure(ctx, err)
			if err != nil {
				return nil, err
			}
		}
		content := []any{map[string]string{"type": "text", "text": string(raw)}}
		for _, page := range resultPageImages(raw) {
			var data []byte
			if library != nil {
				data, err = library.pageData(ctx, page)
				if err != nil {
					if ctx.Err() != nil {
						return nil, ctx.Err()
					}
					return []any{map[string]string{"type": "text", "text": `{"code":"paper_unavailable"}`}}, nil
				}
			} else {
				data, err = a.pageImageData(page)
			}
			if err != nil {
				failure, fatal := a.toolFailure(ctx, err)
				if fatal != nil {
					return nil, fatal
				}
				return []any{map[string]string{"type": "text", "text": string(failure)}}, nil
			}
			content = append(content, piImage(data))
		}
		return content, nil
	}, in.Chat.piBindSteer)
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
		a.conversation.CompactedSummary = ""
	} else if in.Chat.piConversation != nil {
		in.Chat.piConversation.PiEntries = complete.Entries
		in.Chat.piConversation.CompactedSummary = ""
	}
	if emit != nil {
		if err = emit(ProviderEvent{Text: complete.Text}); err != nil {
			return GenerateResult{}, err
		}
	}
	result := GenerateResult{Text: complete.Text, FinishReason: "stop"}
	if a != nil {
		return a.finishDocumentAnswer(ctx, result, emit)
	}
	return result, nil
}

// Non-document calls use the same worker without session checkpoints or tools.
func streamPiPrompt(ctx context.Context, root string, c APIConnection, req completionRequest, in AIInput, emit func(ProviderEvent) error) (GenerateResult, error) {
	request, _, _ := newPiRequest(c, req)
	request.Prompt, request.System = in.Prompt, in.systemPrompt()
	request.DisableRetry = true
	for _, image := range in.images() {
		request.Images = append(request.Images, piImage(image))
	}
	var reasoning strings.Builder
	var published strings.Builder
	result, err := runPiWorker(ctx, root, request, func(e piEvent) error {
		switch e.Type {
		case "draft":
			if e.Reset {
				return nil
			}
			published.WriteString(e.Text)
			if emit != nil {
				return emit(ProviderEvent{Text: e.Text})
			}
		case "reasoning":
			reasoning.WriteString(e.Text)
			if emit != nil {
				return emit(ProviderEvent{Reasoning: e.Text})
			}
		case "usage":
			if emit != nil {
				return emit(ProviderEvent{Metrics: []ModelTokens{{
					Model: e.Model, Tokens: &TokenCounts{
						InputTokens: e.Usage.Input + e.Usage.CacheRead + e.Usage.CacheWrite, OutputTokens: e.Usage.Output,
						TotalTokens:       e.Usage.Input + e.Usage.CacheRead + e.Usage.CacheWrite + e.Usage.Output,
						CachedInputTokens: &e.Usage.CacheRead, CacheWriteInputTokens: &e.Usage.CacheWrite,
					},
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
	api, path := piWireAPI(endpoint.Protocol)
	window := req.ContextWindow
	if window <= 0 {
		window = defaultDocumentContextTokens
	}
	rule := reasoningRule(endpoint, req.Model, req.SupportedEfforts)
	payload := map[string]any{}
	rule.apply(payload, endpoint.Protocol, req.Effort, rule.resolve(req.Effort))
	applyOutputLimit(payload, endpoint.Protocol, req.MaxOutput)
	if c.pi == nil && api == "openai-completions" {
		payload["n"] = 1
	}
	request := piRequest{Connection: c.pi, Version: 1, RunID: id(), Key: c.Key, Effort: "off", Payload: payload, Endpoint: endpoint.Base + path, Tools: []map[string]any{}}
	anthropic := endpoint.Protocol == "anthropic" && (endpoint.Vendor == "anthropic" || c.pi != nil && c.pi.Provider == "anthropic")
	openAIKey := c.pi == nil && endpoint.Vendor == "openai" && (endpoint.Protocol == "responses" || endpoint.Protocol == "openai")
	if anthropic || openAIKey {
		request.CacheRetention = "long"
	}
	request.Model = map[string]any{"id": req.Model, "name": req.Model, "api": api, "provider": "neoread-api", "baseUrl": endpoint.Base, "reasoning": false, "input": []string{"text", "image"}, "contextWindow": window, "maxTokens": min(8192, window/4), "cost": map[string]int{"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0}, "compat": map[string]any{"supportsStore": false, "supportsDeveloperRole": false, "supportsReasoningEffort": false, "maxTokensField": "max_tokens"}}
	if c.pi != nil {
		request.Model["provider"] = c.pi.Provider
	}
	if api == "anthropic-messages" {
		delete(request.Model, "compat")
	}
	if req.MaxOutput > 0 {
		request.Model["maxTokens"] = req.MaxOutput
	}
	return request, path, window
}

func piWireAPI(protocol string) (api, path string) {
	switch protocol {
	case "anthropic":
		return "anthropic-messages", "/messages"
	case "responses":
		return "openai-responses", "/responses"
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
