package neoread

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// The "api" agent calls a protocol-aware endpoint with a
// user-supplied key. Its models come from /models plus IDs the user adds, and
// each model is checked separately for text and vision. Requests use only
// models that passed: text requests the task's model, image requests the
// vision model.
type apiAgentAdapter struct {
	conn         APIConnection
	text, vision taskModelChoice
	task         modelTask
	// catalog lists the endpoint's models with this snapshot's check results.
	catalog func(context.Context) ([]AgentModel, error)
}

// An empty model picks the recommended model among those that passed.
type taskModelChoice struct{ model, level string }

func apiCapabilityKey(model string) string { return "api:" + model }

// apiModelDisabled reports a model the user disabled. It stays listed but is
// never chosen, recommended or counted as capable.
func apiModelDisabled(c AIConfig, model string) bool {
	return slices.Contains(c.APIDisabledModels, model)
}

// Look up the effort with the configured key (including "" for automatic)
// before either adapter resolves a recommended model from its catalog.
func (c AIConfig) taskChoice(provider string, task modelTask) taskModelChoice {
	models, efforts := c.Models, c.Efforts
	switch task {
	case taskTranslation:
		models, efforts = c.TranslationModels, c.TranslationEfforts
	case taskVision:
		models, efforts = c.VisionModels, c.VisionEfforts
	}
	model := models[provider]
	if provider == "api" && apiModelDisabled(c, model) {
		model = ""
	}
	return taskModelChoice{model, efforts[provider][model]}
}

// apiCapable reports whether the API agent can serve a task: the chosen model
// passed its check or, with no choice, some checked model passed.
func apiCapable(c AIConfig, task modelTask, vision bool) bool {
	if vision {
		task = taskVision
	}
	if model := c.taskChoice("api", task).model; model != "" {
		return capable(c, apiCapabilityKey(model), vision)
	}
	for key := range c.Capabilities {
		model, ok := strings.CutPrefix(key, "api:")
		if ok && !apiModelDisabled(c, model) && capable(c, key, vision) {
			return true
		}
	}
	return false
}

// primaryCapable reports whether the primary agent can serve a task. Only the
// API agent picks models by its own per-model checks; built-in agents only
// need a connection.
func primaryCapable(c AIConfig, task modelTask) bool {
	if c.Primary == "api" {
		return apiCapable(c, task, false)
	}
	return piReady(c, c.Primary, false)
}

func (s *Server) apiAgentAdapter(c AIConfig, task modelTask) piAPIAdapter {
	return piAPIAdapter{apiAgentAdapter{c.API, c.taskChoice("api", task), c.taskChoice("api", taskVision), task, func(ctx context.Context) ([]AgentModel, error) {
		return s.apiAgentModels(ctx, c)
	}}, s}
}

// resolve fixes the model and requested effort for one request. Wire mapping
// is applied by the endpoint/model profile, even when the catalog is unavailable.
func (a apiAgentAdapter) resolve(ctx context.Context, vision bool) (completionRequest, error) {
	if e := validateAgentAPI(a.conn); e != nil {
		return completionRequest{}, generationError(ErrorConfiguration, e.Error())
	}
	if a.conn.URL == "" {
		return completionRequest{}, generationError(ErrorConfiguration, "请在设置中填写 API 地址")
	}
	choice, task := a.text, a.task
	if vision {
		choice, task = a.vision, taskVision
	}
	req := completionRequest{Model: choice.model, Effort: choice.level}
	models, err := a.catalog(ctx)
	if err != nil && req.Model == "" {
		return req, err
	}
	for _, m := range models {
		if req.Model == "" && slices.Contains(m.RecommendedFor, string(task)) {
			req.Model = m.ID
		}
	}
	if req.Model == "" {
		if vision {
			return req, generationError(ErrorCapability, "没有通过图片理解检测的 API 模型")
		}
		return req, generationError(ErrorCapability, "没有通过文本推理检测的 API 模型")
	}
	for _, m := range models {
		if m.ID == req.Model {
			req.ContextWindow = m.ContextWindow
			req.SupportedEfforts = m.SupportedEfforts
			req.ThinkingMode = m.ThinkingMode
			req.MaxOutput = m.MaxOutputTokens
		}
	}
	settings := a.conn.settingsFor(req.Model)
	if settings.ContextWindow > 0 {
		req.ContextWindow = settings.ContextWindow
	}
	if settings.MaxOutput > 0 {
		req.MaxOutput = settings.MaxOutput
	}
	req.Effort = req.reasoningRule(a.conn).info().selection(choice.level)
	return req, nil
}

func (a apiAgentAdapter) Stream(ctx context.Context, req GenerateRequest, emit func(ProviderEvent) error) (GenerateResult, error) {
	completion, err := a.resolve(ctx, len(req.Input.images()) > 0)
	if err != nil {
		return GenerateResult{}, err
	}
	if req.Input.Chat != nil && req.Input.Chat.Agent != nil && a.task == taskChat && (len(req.Input.images()) == 0 || req.Input.Chat.SessionID != "") {
		agent := req.Input.Chat.Agent
		capability, err := agent.server.ensureDocumentTools(ctx, a.conn, completion.Model, agent.activity)
		if err != nil {
			return GenerateResult{}, err
		}
		completion.Tools = capability.Tools == "passed"
		completion.Vision = capability.Vision
		if req.Input.Chat.SessionID != "" || req.Input.Chat.WebSearch {
			return streamPiChat(ctx, a.conn, completion, req.Input, emit)
		}
		return streamAPIDocumentChat(ctx, a.conn, completion, req.Input, emit)
	}
	if a.task == taskChat && req.Input.Chat != nil && (req.Input.Chat.SessionID != "" || req.Input.Chat.WebSearch) {
		return streamPiChat(ctx, a.conn, completion, req.Input, emit)
	}
	return streamCompletion(ctx, a.conn, completion, req.Input, emit)
}

// apiAgentModels lists the endpoint's models and the user's added IDs, each
// with its current check result. Recommendations consider only models that
// passed what the task needs. Added IDs still list when /models fails.
func (s *Server) apiAgentModels(ctx context.Context, c AIConfig) ([]AgentModel, error) {
	return s.modelCatalog(ctx, "api", c)
}

func apiCatalogKey(c APIConnection) string {
	sum := sha256.Sum256([]byte(c.URL + "\x00" + c.Key + "\x00" + c.Protocol))
	return "api:" + hex.EncodeToString(sum[:])
}

// apiCatalog binds model discovery to one endpoint snapshot. The cache key
// covers the URL and key, so an edited connection never reuses another list.
func (s *Server) apiCatalog(c APIConnection) func(context.Context) ([]AgentModel, error) {
	key := apiCatalogKey(c)
	return func(ctx context.Context) ([]AgentModel, error) {
		return s.cachedCatalog(ctx, key, func(ctx context.Context) ([]AgentModel, error) {
			return discoverAPIModels(ctx, c)
		})
	}
}

func discoverAPIModels(ctx context.Context, c APIConnection) (models []AgentModel, err error) {
	ctx, _ = traceAPI(ctx, c, "")
	started := time.Now()
	apiLog(ctx, slog.LevelInfo, "api.start", "operation", "models")
	defer func() { logAPIFinish(ctx, started, err) }()

	if e := validateAgentAPI(c); e != nil {
		return nil, generationError(ErrorConfiguration, e.Error())
	}
	endpoint := resolveAPIEndpoint(c)
	path := "/models"
	if endpoint.Protocol == "gemini" {
		path = "/models?pageSize=1000"
	}
	response, err := apiRequest(ctx, c, "GET", path, nil)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, 4<<20))
	if err != nil {
		return nil, generationError(ErrorNetwork, "API 模型列表读取失败")
	}
	if hasAPIError(body) {
		return nil, providerFailure(ctx, c, response.StatusCode, response.Header, body, "catalog")
	}
	if endpoint.Protocol == "gemini" {
		return decodeGeminiModels(body)
	}
	models, err = decodeAPIModels(body)
	if err == nil && endpoint.Vendor == "google" {
		for i := range models {
			models[i].ID = geminiModelID(models[i].ID)
		}
	}
	return models, err
}

// Only id is standard. DeepSeek context_window and OpenRouter context_length
// are optional metadata, never inferred from a model name.
func decodeAPIModels(body []byte) ([]AgentModel, error) {
	var result struct {
		Data []struct {
			ID              string `json:"id"`
			DisplayName     string `json:"display_name"`
			Name            string `json:"name"`
			ContextWindow   int    `json:"context_window"`
			ContextLength   int    `json:"context_length"`
			MaxOutputTokens int    `json:"max_output_tokens"`
			TopProvider     struct {
				ContextLength   int `json:"context_length"`
				MaxOutputTokens int `json:"max_completion_tokens"`
			} `json:"top_provider"`
			modelEffortMetadata
		} `json:"data"`
	}
	if !utf8.Valid(body) || json.Unmarshal(body, &result) != nil || result.Data == nil {
		return nil, generationError(ErrorProtocol, "API 模型列表格式无效")
	}
	seen := map[string]bool{}
	models := []AgentModel{}
	for _, m := range result.Data {
		id := strings.TrimSpace(m.ID)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		name := strings.TrimSpace(m.Name)
		if name == "" {
			name = strings.TrimSpace(m.DisplayName)
		}
		if name == "" {
			name = id
		}
		window := validContextWindow(m.ContextWindow)
		if window == 0 {
			window = validContextWindow(m.ContextLength)
		}
		if n := validContextWindow(m.TopProvider.ContextLength); n > 0 && (window == 0 || n < window) {
			window = n
		}
		output := validContextWindow(m.MaxOutputTokens)
		if output == 0 {
			output = validContextWindow(m.TopProvider.MaxOutputTokens)
		}
		models = append(models, AgentModel{ID: id, Name: name, ContextWindow: window, MaxOutputTokens: output, SupportedEfforts: m.levels(), ThinkingMode: m.thinkingMode()})
	}
	if len(models) == 0 {
		return nil, errEmptyCatalog
	}
	return models, nil
}
