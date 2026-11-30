package neoread

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"neoread.local/server/internal/runtimeenv"
)

const antigravityProvider = "antigravity"
const antigravityProbeFingerprint = "agy-probe-v2:"
const antigravityFrameLimit = 8 << 20

// Send session/cancel before force-closing the pipes. The watchdog also
// releases a blocked writer or a child that ignores cancellation.
type antigravityProcess struct {
	writeMu     sync.Mutex
	stateMu     sync.Mutex
	encoder     *json.Encoder
	cancelFrame any
	done        chan struct{}
	stopped     chan struct{}
	force       func()
}

func newAntigravityProcess(ctx context.Context, cmd *exec.Cmd, stdin io.WriteCloser, stdout io.ReadCloser) *antigravityProcess {
	p := &antigravityProcess{
		encoder: json.NewEncoder(stdin),
		done:    make(chan struct{}),
		stopped: make(chan struct{}),
		force: sync.OnceFunc(func() {
			_ = cmd.Process.Kill()
			_ = stdin.Close()
			_ = stdout.Close()
		}),
	}
	go func() {
		defer close(p.stopped)
		select {
		case <-p.done:
			return
		case <-ctx.Done():
		}
		p.stateMu.Lock()
		frame := p.cancelFrame
		p.stateMu.Unlock()
		if frame == nil {
			p.force()
			return
		}
		watchdog := time.AfterFunc(400*time.Millisecond, p.force)
		defer watchdog.Stop()
		_ = p.send(frame)
		<-p.done
	}()
	return p
}

func (p *antigravityProcess) send(frame any) error {
	p.writeMu.Lock()
	defer p.writeMu.Unlock()
	return p.encoder.Encode(frame)
}

func (p *antigravityProcess) setCancel(frame any) {
	p.stateMu.Lock()
	defer p.stateMu.Unlock()
	p.cancelFrame = frame
}

func (p *antigravityProcess) close() {
	close(p.done)
	p.force()
	<-p.stopped
}

type antigravityClient struct {
	life    *antigravityProcess
	scan    *bufio.Scanner
	nextID  int
	session string
	onText  func(string) error
}

type agyConfigOption struct {
	ID       string `json:"id"`
	Category string `json:"category"`
	Current  string `json:"currentValue"`
	Options  []struct {
		Value       string `json:"value"`
		Name        string `json:"name"`
		Description string `json:"description"`
	} `json:"options"`
}

type agySession struct {
	ID      string            `json:"sessionId"`
	Options []agyConfigOption `json:"configOptions"`
	Models  struct {
		Current   string `json:"currentModelId"`
		Available []struct {
			ID          string `json:"modelId"`
			Name        string `json:"name"`
			Description string `json:"description"`
		} `json:"availableModels"`
	} `json:"models"`
}

func openAntigravity(ctx context.Context, work, system string) (*antigravityClient, func(), error) {
	path, err := findAntigravityCLI()
	if err != nil {
		return nil, nil, generationError(ErrorConfiguration, "未找到 Antigravity CLI，请先安装 agy")
	}
	// Keep the app's reader instructions and tool scope independent of the
	// user's general-purpose coding agents, skills, hooks, and MCP servers.
	agentDir := filepath.Join(work, ".agents", "agents", "neoread-reader")
	if err := os.MkdirAll(agentDir, 0700); err != nil {
		return nil, nil, generationError(ErrorConfiguration, "无法创建 Antigravity 阅读配置")
	}
	profile := "---\nname: neoread-reader\ndescription: NeoRead document reader\nmainAgent: true\nsubagent: false\ntools: []\nskills: []\nplugins: []\n---\n" + system + "\n"
	if err := os.WriteFile(filepath.Join(agentDir, "agent.md"), []byte(profile), 0600); err != nil {
		return nil, nil, generationError(ErrorConfiguration, "无法写入 Antigravity 阅读配置")
	}

	cmd := runtimeenv.CommandContext(ctx, path, "acp",
		"--agent", "neoread-reader", "--sandbox", "--include-default-customizations=false",
		"--log-file", filepath.Join(work, "acp.log"))
	// Allow the lifecycle to send session/cancel before forcibly stopping ACP.
	cmd.Cancel = nil
	cmd.Dir, cmd.Stderr, cmd.WaitDelay = work, io.Discard, time.Second
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return nil, nil, err
	}
	if err = cmd.Start(); err != nil {
		_ = stdin.Close()
		_ = stdout.Close()
		if ctx.Err() != nil {
			return nil, nil, ctx.Err()
		}
		return nil, nil, generationError(ErrorConfiguration, "无法启动 Antigravity CLI，请检查 agy 安装路径")
	}
	life := newAntigravityProcess(ctx, cmd, stdin, stdout)
	scan := bufio.NewScanner(stdout)
	scan.Buffer(make([]byte, 4096), antigravityFrameLimit)
	return &antigravityClient{life: life, scan: scan}, func() {
		life.close()
		_ = cmd.Wait()
	}, nil
}

func (a *antigravityClient) request(ctx context.Context, method string, params any) (result json.RawMessage, err error) {
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	defer func() {
		if ctx.Err() != nil {
			result, err = nil, ctx.Err()
		}
		if err != nil {
			level := slog.LevelError
			if errorKind(err) == ErrorCanceled {
				level = slog.LevelInfo
			}
			attempt, _ := ctx.Value(apiAttemptKey{}).(string)
			slog.Log(ctx, level, "antigravity.acp.request_ended", "phase", method,
				"errorCode", errorKind(err), "attemptId", attempt, "requestId", requestID(ctx))
		}
	}()
	a.nextID++
	id := a.nextID
	if err := a.life.send(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params}); err != nil {
		return nil, generationError(ErrorNetwork, "Antigravity ACP 连接中断")
	}
	for a.scan.Scan() {
		var msg struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params json.RawMessage `json:"params"`
			Result json.RawMessage `json:"result"`
			Error  *struct {
				Code    int    `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		line := a.scan.Bytes()
		if !utf8.Valid(line) || json.Unmarshal(line, &msg) != nil {
			return nil, generationError(ErrorProtocol, "Antigravity ACP 输出协议无效")
		}
		if msg.Method != "" && len(msg.ID) > 0 && string(msg.ID) != "null" {
			if err := a.rejectClientRequest(msg.Method, msg.ID); err != nil {
				return nil, err
			}
			continue
		}
		if msg.Method == "session/update" && method == "session/prompt" && ctx.Err() == nil {
			if err := a.update(msg.Params); err != nil {
				return nil, err
			}
		}
		if string(msg.ID) != fmt.Sprint(id) {
			continue
		}
		if msg.Error == nil {
			return msg.Result, nil
		}
		if msg.Error.Code == -32000 && msg.Error.Message == "Authentication required" {
			return nil, generationError(ErrorAuthentication, "请先在终端运行 agy 完成登录")
		}
		if method == "session/set_model" || method == "session/set_config_option" {
			return nil, generationError(ErrorModel, "Antigravity 不支持所选模型或思考强度")
		}
		return nil, generationError(ErrorUpstream, "Antigravity 请求失败，请检查终端登录、网络和额度")
	}
	if a.scan.Err() != nil {
		return nil, generationError(ErrorProtocol, "无法读取 Antigravity ACP 消息")
	}
	if method == "initialize" {
		return nil, generationError(ErrorConfiguration, "Antigravity CLI 未响应，请确认 agy acp --help 可用")
	}
	return nil, generationError(ErrorNetwork, "Antigravity ACP 提前断开")
}

func (a *antigravityClient) rejectClientRequest(method string, id json.RawMessage) error {
	reply := map[string]any{"jsonrpc": "2.0", "id": id}
	if method == "session/request_permission" {
		reply["result"] = map[string]any{"outcome": map[string]string{"outcome": "cancelled"}}
	} else {
		reply["error"] = map[string]any{"code": -32601, "message": "NeoRead does not expose this operation"}
	}
	if err := a.life.send(reply); err != nil {
		return generationError(ErrorNetwork, "Antigravity ACP 连接中断")
	}
	return nil
}

func (a *antigravityClient) update(raw json.RawMessage) error {
	var envelope struct {
		Session string          `json:"sessionId"`
		Update  json.RawMessage `json:"update"`
	}
	var update struct {
		Type string `json:"sessionUpdate"`
	}
	if json.Unmarshal(raw, &envelope) != nil || json.Unmarshal(envelope.Update, &update) != nil {
		return generationError(ErrorProtocol, "Antigravity 更新格式无效")
	}
	if envelope.Session != a.session {
		return nil
	}
	switch update.Type {
	case "tool_call", "tool_call_update":
		return generationError(ErrorCapability, "Antigravity 在阅读模式下调用了工具")
	case "agent_message_chunk":
		var chunk struct {
			Content struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		}
		if json.Unmarshal(envelope.Update, &chunk) != nil {
			return generationError(ErrorProtocol, "Antigravity 回答片段格式无效")
		}
		if chunk.Content.Type == "text" && chunk.Content.Text != "" {
			// agy sends this account error as a text chunk and then ends the turn
			// normally. Reject the notice before it reaches the answer stream.
			notice := strings.TrimSpace(chunk.Content.Text)
			if strings.HasPrefix(notice, "⚠ You do not have a valid license of this product.") &&
				strings.HasSuffix(notice, "(#3501)") {
				return generationError(ErrorPermission, "Antigravity 拒绝当前账号的模型调用（许可错误 #3501）")
			}
			return a.onText(chunk.Content.Text)
		}
	}
	return nil
}

func (a *antigravityClient) newSession(ctx context.Context, work string, images bool) (json.RawMessage, error) {
	raw, err := a.request(ctx, "initialize", map[string]any{
		"protocolVersion": 1, "clientCapabilities": map[string]any{},
		"clientInfo": map[string]string{"name": "neoread", "version": "1"},
	})
	if err != nil {
		return nil, err
	}
	var init struct {
		Version      int `json:"protocolVersion"`
		Capabilities struct {
			Prompt struct {
				Image bool `json:"image"`
			} `json:"promptCapabilities"`
		} `json:"agentCapabilities"`
	}
	if json.Unmarshal(raw, &init) != nil || init.Version != 1 {
		return nil, generationError(ErrorProtocol, "Antigravity ACP 协议版本不支持")
	}
	if images && !init.Capabilities.Prompt.Image {
		return nil, generationError(ErrorCapability, "当前 Antigravity CLI 不支持图片输入")
	}
	return a.request(ctx, "session/new", map[string]any{"cwd": work, "mcpServers": []any{}})
}

func antigravityWorkDir(root string) (string, error) {
	work, err := os.MkdirTemp(filepath.Join(root, "ai-work"), "agy-")
	if err != nil {
		return "", generationError(ErrorConfiguration, "无法创建 Antigravity 工作目录")
	}
	return work, nil
}

func discoverAntigravityModels(ctx context.Context, root string) ([]AgentModel, error) {
	work, err := antigravityWorkDir(root)
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(work)
	client, close, err := openAntigravity(ctx, work, readerSystemPrompt)
	if err != nil {
		return nil, err
	}
	defer close()
	raw, err := client.newSession(ctx, work, false)
	if err != nil {
		return nil, err
	}
	var session agySession
	if json.Unmarshal(raw, &session) != nil || session.ID == "" {
		return nil, generationError(ErrorProtocol, "Antigravity 未建立有效会话")
	}
	models := session.catalog()
	if len(models) == 0 {
		return nil, generationError(ErrorModel, "Antigravity 没有返回可用模型")
	}
	return models, nil
}

func (s agySession) catalog() []AgentModel {
	models := []AgentModel{}
	seen := map[string]bool{}
	add := func(id, name, description string, selected bool) {
		if id == "" || seen[id] {
			return
		}
		seen[id] = true
		if name == "" {
			name = id
		}
		models = append(models, AgentModel{ID: id, Name: name, Description: description, Default: selected})
	}
	for _, option := range s.Options {
		if option.Category == "model" || option.ID == "model" {
			for _, model := range option.Options {
				add(model.Value, model.Name, model.Description, model.Value == option.Current)
			}
		}
	}
	if len(models) == 0 {
		for _, model := range s.Models.Available {
			add(model.ID, model.Name, model.Description, model.ID == s.Models.Current)
		}
	}
	return models
}

func antigravityEffort(level string, choices []string) string {
	preferences := map[string][]string{
		"low":    {"low", "minimal", "none", "off", "on", "medium", "high"},
		"medium": {"medium", "on", "high", "low", "minimal"},
		"high":   {"high", "xhigh", "extra", "max", "medium", "on", "low"},
		"max":    {"max", "xhigh", "extra", "high", "medium", "on", "low"},
	}
	for _, value := range preferences[level] {
		for _, choice := range choices {
			if value == choice {
				return value
			}
		}
	}
	return ""
}

func (a *antigravityClient) configure(ctx context.Context, session agySession, model, effort string) (string, error) {
	activeModel := session.Models.Current
	options := session.Options
	for _, option := range options {
		if option.Category == "model" || option.ID == "model" {
			activeModel = option.Current
			if model != "" && model != activeModel {
				raw, err := a.setOption(ctx, option.ID, model)
				if err != nil {
					return "", err
				}
				var response agySession
				if json.Unmarshal(raw, &response) != nil {
					return "", generationError(ErrorProtocol, "Antigravity 模型配置格式无效")
				}
				options, activeModel = response.Options, model
			}
			break
		}
	}
	if model != "" && model != activeModel {
		if _, err := a.request(ctx, "session/set_model", map[string]string{"sessionId": a.session, "modelId": model}); err != nil {
			return "", err
		}
		activeModel = model
	}
	for _, option := range options {
		if option.Category != "thought_level" && option.ID != "thinking" && option.ID != "thought_level" {
			continue
		}
		var choices []string
		for _, value := range option.Options {
			choices = append(choices, value.Value)
		}
		if value := antigravityEffort(effort, choices); value != "" && value != option.Current {
			if _, err := a.setOption(ctx, option.ID, value); err != nil {
				return "", err
			}
		}
		break
	}
	return activeModel, nil
}

func (a *antigravityClient) setOption(ctx context.Context, id, value string) (json.RawMessage, error) {
	return a.request(ctx, "session/set_config_option", map[string]string{"sessionId": a.session, "configId": id, "value": value})
}

type antigravityAdapter struct {
	root   string
	config AIConfig
	task   modelTask
}

func (a antigravityAdapter) Stream(ctx context.Context, req GenerateRequest, emit func(ProviderEvent) error) (GenerateResult, error) {
	in := req.Input
	if in.Chat != nil {
		var err error
		in, err = antigravityChatInput(ctx, in)
		if err != nil {
			return GenerateResult{}, err
		}
	}
	work, err := antigravityWorkDir(a.root)
	if err != nil {
		return GenerateResult{}, err
	}
	defer os.RemoveAll(work)
	selected, efforts := a.config.Models[antigravityProvider], a.config.Efforts[antigravityProvider]
	if a.task == taskTranslation {
		selected, efforts = a.config.TranslationModels[antigravityProvider], a.config.TranslationEfforts[antigravityProvider]
	}
	run := func(send func(ProviderEvent) error) (GenerateResult, error) {
		text, err := invokeAntigravity(ctx, work, a.task, selected, efforts, in, send)
		if err != nil {
			return GenerateResult{}, err
		}
		return GenerateResult{Text: text, FinishReason: "stop"}, nil
	}
	if in.Chat == nil {
		return run(emit)
	}
	result, err := trackModelUsage(UsageCall{Provider: antigravityProvider}, in.UsageSink, emit, run)
	if err == nil && in.Chat.Agent != nil {
		return in.Chat.Agent.finishDocumentAnswer(ctx, result, emit)
	}
	return result, err
}

func invokeAntigravity(ctx context.Context, work string, task modelTask, model string, efforts map[string]string, in AIInput, emit func(ProviderEvent) error) (string, error) {
	client, close, err := openAntigravity(ctx, work, in.systemPrompt())
	if err != nil {
		return "", err
	}
	defer close()
	images := in.images()
	raw, err := client.newSession(ctx, work, len(images) > 0)
	if err != nil {
		return "", err
	}
	var session agySession
	if json.Unmarshal(raw, &session) != nil || session.ID == "" {
		return "", generationError(ErrorProtocol, "Antigravity 未建立有效会话")
	}
	client.session = session.ID
	client.life.setCancel(map[string]any{"jsonrpc": "2.0", "method": "session/cancel", "params": map[string]string{"sessionId": session.ID}})
	if model == "" {
		model = defaultTaskModel(task, antigravityProvider, session.catalog())
	}
	effort := efforts[model]
	if effort == "" {
		effort = efforts[""]
	}
	if effort == "" {
		effort = "medium"
	}
	activeModel, err := client.configure(ctx, session, model, effort)
	if err != nil {
		return "", err
	}
	if activeModel != "" && emit != nil {
		if err := emit(ProviderEvent{Metrics: []ModelTokens{{Model: activeModel}}}); err != nil {
			return "", err
		}
	}

	parts := []any{map[string]string{"type": "text", "text": in.Prompt}}
	for _, image := range images {
		parts = append(parts, map[string]string{"type": "image", "mimeType": "image/png", "data": base64.StdEncoding.EncodeToString(image)})
	}
	var text strings.Builder
	client.onText = func(part string) error {
		if text.Len()+len(part) > 1<<20 {
			return generationError(ErrorLimit, "Antigravity 回答超过 1 MiB")
		}
		text.WriteString(part)
		if emit != nil {
			return emit(ProviderEvent{Text: part})
		}
		return nil
	}
	raw, err = client.request(ctx, "session/prompt", map[string]any{"sessionId": session.ID, "prompt": parts})
	if err != nil {
		return "", err
	}
	var terminal struct {
		Stop string `json:"stopReason"`
	}
	if json.Unmarshal(raw, &terminal) != nil {
		return "", generationError(ErrorProtocol, "Antigravity 完成事件格式无效")
	}
	switch terminal.Stop {
	case "cancelled":
		return "", generationError(ErrorCanceled, "Antigravity 已取消回答")
	case "max_tokens", "max_turn_requests":
		return "", generationError(ErrorLimit, "Antigravity 回答达到生成上限")
	case "end_turn":
		if strings.TrimSpace(text.String()) != "" {
			return text.String(), nil
		}
	}
	return "", generationError(ErrorProtocol, "Antigravity 未完成回答")
}
