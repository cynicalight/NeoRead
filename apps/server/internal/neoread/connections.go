package neoread

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type APIConnection struct {
	pi       *piConnection
	Protocol string `json:"protocol,omitempty"`
	URL      string `json:"url"`
	Model    string `json:"model"`
	Key      string `json:"key,omitempty"`
	HasKey   bool   `json:"hasKey"`
	// AllowInsecureHTTP records the user's explicit confirmation that a
	// non-loopback http:// endpoint is trusted.
	AllowInsecureHTTP bool `json:"allowInsecureHTTP,omitempty"`
}
type Capability struct {
	TextFirstOutputMs   *int64 `json:"textFirstOutputMs,omitempty"`
	VisionFirstOutputMs *int64 `json:"visionFirstOutputMs,omitempty"`
	Tools               string `json:"tools,omitempty"`
	ToolSchemaVersion   string `json:"toolSchemaVersion,omitempty"`
	ToolError           string `json:"toolError,omitempty"`
	PendingVision       bool   `json:"pendingVision,omitempty"`
	Text                bool   `json:"text"`
	Vision              bool   `json:"vision"`
	CheckedAt           string `json:"checkedAt"`
	Error               string `json:"error,omitempty"`
	Fingerprint         string `json:"-"`
}
type AIConfig struct {
	piConnections map[string]APIConnection
	WebSearch     *WebSearchConfig             `json:"webSearch,omitempty"`
	Primary       string                       `json:"primary"`
	Models        map[string]string            `json:"models"`
	Efforts       map[string]map[string]string `json:"efforts,omitempty"`
	// Translation choices are independent of chat. An empty model means
	// NeoRead picks the fast tier from the live catalog.
	TranslationModels  map[string]string            `json:"translationModels,omitempty"`
	TranslationEfforts map[string]map[string]string `json:"translationEfforts,omitempty"`
	TranslationPrompt  *string                      `json:"translationPrompt,omitempty"`
	// The API agent also picks a model for image input. Other agents send
	// images to their chat model.
	VisionModels  map[string]string            `json:"visionModels,omitempty"`
	VisionEfforts map[string]map[string]string `json:"visionEfforts,omitempty"`
	// API is the endpoint of the "api" agent; API.Model is unused. APIModels
	// are model IDs the user added beside the endpoint's /models list.
	// Disabled models stay listed but are never chosen or recommended.
	API               APIConnection         `json:"api"`
	APIModels         []string              `json:"apiModels"`
	APIDisabledModels []string              `json:"apiDisabledModels,omitempty"`
	APIProfiles       []APIProfile          `json:"apiProfiles,omitempty"`
	ActiveAPIProfile  string                `json:"activeAPIProfile,omitempty"`
	TextAPI           APIConnection         `json:"textAPI"`
	ImageAPI          APIConnection         `json:"imageAPI"`
	Capabilities      map[string]Capability `json:"capabilities"`
}
type savedConfig struct {
	Config       AIConfig          `json:"config"`
	Fingerprints map[string]string `json:"fingerprints"`
}
type AIInput struct {
	SourceOnly    bool
	ContextInfo   func(window, used int)
	UsageSink     func(UsageCall) error
	UsageProvider string
	Chat          *chatInput
	Effort        string
	Prompt        string
	// Set only by internal tasks; HTTP callers cannot supply system instructions.
	SystemPrompt string
	Image        []byte
	Images       [][]byte
}

func (in AIInput) images() [][]byte {
	if len(in.Images) > 0 {
		return in.Images
	}
	if len(in.Image) > 0 {
		return [][]byte{in.Image}
	}
	return nil
}

type AIResult struct {
	Reasoning string
	Text      string
	Provider  string
	Fallback  bool
}

func validAgent(p string) bool {
	_, ok := piProviders[p]
	return p == "api" || ok
}
func (s *Server) aiConfig() AIConfig {
	s.configMu.Lock()
	defer s.configMu.Unlock()
	return s.readAIConfig()
}
func (s *Server) readAIConfig() AIConfig {
	connections := map[string]APIConnection{}
	for provider := range piProviders {
		if c, ok := s.piAPIConnection(provider); ok {
			connections[provider] = c
		}
	}
	c := AIConfig{piConnections: connections, Models: map[string]string{}, Capabilities: map[string]Capability{}}
	b, err := os.ReadFile(filepath.Join(s.Store.Root, "ai-connections.json"))
	if err != nil {
		return c
	}
	var stored savedConfig
	if json.Unmarshal(b, &stored) != nil {
		return c
	}
	c = stored.Config
	if c.WebSearch != nil && c.WebSearch.Provider == "" {
		// Legacy off joins automatic search on upgrade. New opt-outs use "off".
		c.WebSearch.Provider = "auto"
	}
	c.piConnections = connections
	if c.Models == nil {
		c.Models = map[string]string{}
	}
	if c.Capabilities == nil {
		c.Capabilities = map[string]Capability{}
	}
	if c.APIModels == nil {
		c.APIModels = []string{}
	}
	for k, v := range c.Capabilities {
		v.Fingerprint = stored.Fingerprints[k]
		if _, native := piProviders[k]; native && v.Fingerprint == legacyPiPrint(c, k) {
			// Earlier results also covered the selected model; keep them.
			v.Fingerprint = configPrint(c, k)
		}
		if v.ToolSchemaVersion != documentToolSchemaVersion {
			v.Tools = ""
			v.ToolError = ""
			v.ToolSchemaVersion = ""
		}
		if v.Tools == "unsupported" && v.ToolError == legacyAnthropicToolError {
			v.Tools = ""
			v.ToolError = ""
		}
		c.Capabilities[k] = v
	}
	s.migrateRetiredAPI(&c)
	c.migrateAPIProfile()
	return c
}
func (s *Server) writeAIConfig(c AIConfig) error {
	saved := savedConfig{Config: c, Fingerprints: map[string]string{}}
	for k, v := range c.Capabilities {
		saved.Fingerprints[k] = v.Fingerprint
	}
	b, e := json.MarshalIndent(saved, "", "  ")
	if e != nil {
		return e
	}
	return atomicFile(filepath.Join(s.Store.Root, "ai-connections.json"), b)
}
func atomicFile(path string, b []byte) error {
	if e := os.MkdirAll(filepath.Dir(path), 0700); e != nil {
		return e
	}
	f, e := os.CreateTemp(filepath.Dir(path), ".write-*")
	if e != nil {
		return e
	}
	name := f.Name()
	defer os.Remove(name)
	if _, e = f.Write(b); e != nil {
		f.Close()
		return e
	}
	if e = f.Sync(); e != nil {
		f.Close()
		return e
	}
	if e = f.Close(); e != nil {
		return e
	}
	return os.Rename(name, path)
}
func configPrint(c AIConfig, p string) string {
	var value any
	if p == "text-api" {
		value = c.TextAPI
	} else if p == "image-api" {
		value = c.ImageAPI
	} else if model, ok := strings.CutPrefix(p, "api:"); ok {
		value = []string{"api", c.API.URL, c.API.Key, c.API.Protocol, apiRulesVersion, model}
	} else if p == "api" {
		// Checked per model, never as a whole.
		return ""
	} else {
		// A built-in agent's result belongs to its login, not the selected
		// model: switching models must not invalidate it.
		value = []string{p, piConnectionIdentity(c.piConnections[p])}
	}
	b, _ := json.Marshal(value)
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}
func legacyPiPrint(c AIConfig, p string) string {
	b, _ := json.Marshal([]string{p, piConnectionIdentity(c.piConnections[p]), c.Models[p], c.VisionModels[p]})
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

// Checks inform the Settings status. A connected built-in agent serves
// requests regardless; failed answers trigger a new check instead.
func piConnected(c AIConfig, p string) bool {
	_, ok := c.piConnections[p]
	return ok
}
func piReady(c AIConfig, p string, vision bool) bool {
	return piConnected(c, p) || capable(c, p, vision)
}
func capable(c AIConfig, p string, vision bool) bool {
	if p == "api" {
		return apiCapable(c, taskChat, false) && (!vision || apiCapable(c, taskChat, true))
	}
	v := c.Capabilities[p]
	return v.Fingerprint == configPrint(c, p) && v.Text && (!vision || v.Vision)
}
func publicConfig(c AIConfig) AIConfig {
	capabilities := make(map[string]Capability, len(c.Capabilities))
	for provider, capability := range c.Capabilities {
		if _, retired := retiredAPIProviders[provider]; retired || provider == retiredKimiCodeKey {
			continue
		}
		if _, native := piProviders[provider]; native && capability.Fingerprint != configPrint(c, provider) {
			continue
		}
		capabilities[provider] = capability
	}
	c.Capabilities = capabilities
	if c.WebSearch != nil {
		search := *c.WebSearch
		search.HasKey = search.Key != ""
		search.Key = ""
		c.WebSearch = &search
	}
	c.API.HasKey = c.API.Key != ""
	c.API.Key = ""
	// 设置页只显示三种协议；旧配置按地址推断出的实际协议展示。
	if c.API.URL != "" {
		c.API.Protocol = resolveAPIEndpoint(c.API).Protocol
	}
	c.APIProfiles = slices.Clone(c.APIProfiles)
	for i := range c.APIProfiles {
		profile := &c.APIProfiles[i]
		profile.Protocol = resolveAPIEndpoint(profile.connection()).Protocol
		profile.HasKey = profile.Key != ""
		profile.Key = ""
	}
	c.TextAPI.HasKey = c.TextAPI.Key != ""
	c.TextAPI.Key = ""
	c.ImageAPI.HasKey = c.ImageAPI.Key != ""
	c.ImageAPI.Key = ""
	return c
}
func validateAPI(c APIConnection) error {
	if e := validateAPIProtocol(c.Protocol); e != nil {
		return e
	}
	if c.URL == "" && c.Model == "" && c.Key == "" {
		return nil
	}
	if e := validateConnectionURL(c.URL, c.AllowInsecureHTTP); e != nil {
		return e
	}
	if strings.TrimSpace(c.Model) == "" {
		return errors.New("请填写 API 模型")
	}
	return nil
}

// The API agent chooses models per task, so only the endpoint is required.
func validateAgentAPI(c APIConnection) error {
	if e := validateAPIProtocol(c.Protocol); e != nil {
		return e
	}
	if c.URL == "" && c.Key == "" {
		return nil
	}
	return validateConnectionURL(c.URL, c.AllowInsecureHTTP)
}

// 旧配置的空值和 auto 仍按地址推断；新保存的连接由用户明确选择三种协议之一。
func validateAPIProtocol(protocol string) error {
	if protocol != "" && protocol != "auto" && !validAPIProtocol(protocol) {
		return errors.New("无效的 API 协议")
	}
	return nil
}
func parseAPIURL(raw string) (*url.URL, error) {
	u, e := url.Parse(raw)
	if e != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("API 地址无效")
	}
	return u, nil
}

func isLocalAPIHost(host string) bool {
	switch strings.ToLower(host) {
	case "localhost", "127.0.0.1", "::1":
		return true
	}
	return false
}

func validateAPIURL(raw string) error {
	u, e := parseAPIURL(raw)
	if e != nil {
		return e
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && isLocalAPIHost(u.Hostname())) {
		return errors.New("API 需要 HTTPS，本机服务可使用 HTTP")
	}
	return nil
}

// validateConnectionURL accepts loopback HTTP, or plain HTTP to another host
// after the user explicitly confirmed the address as trusted.
func validateConnectionURL(raw string, allowInsecureHTTP bool) error {
	u, e := parseAPIURL(raw)
	if e != nil {
		return e
	}
	if u.Scheme == "https" || (u.Scheme == "http" && (allowInsecureHTTP || isLocalAPIHost(u.Hostname()))) {
		return nil
	}
	if u.Scheme == "http" {
		return errors.New("API 需要 HTTPS，本机服务可使用 HTTP；如需使用明文 HTTP，请先确认地址安全")
	}
	return errors.New("API 需要 HTTPS，本机服务可使用 HTTP")
}

// isInsecureHTTP reports whether raw is a non-loopback plain-HTTP endpoint.
func isInsecureHTTP(raw string) bool {
	u, e := parseAPIURL(raw)
	return e == nil && u.Scheme == "http" && !isLocalAPIHost(u.Hostname())
}
func (s *Server) getAIConfig(w http.ResponseWriter, r *http.Request) {
	respond(w, 200, publicConfig(s.aiConfig()))
}

func (s *Server) putAIConfig(w http.ResponseWriter, r *http.Request) {
	var body struct {
		AIConfig
		API       *APIConnection `json:"api"`
		WebSearch *struct {
			WebSearchConfig
			// Ignore the retired switch in requests from older clients.
			CLIEnabled bool `json:"cliEnabled"`
		} `json:"webSearch"`
	}
	if !decode(w, r, &body) {
		return
	}
	c := body.AIConfig
	if body.WebSearch != nil {
		c.WebSearch = &body.WebSearch.WebSearchConfig
	}
	if c.Primary != "" && !validAgent(c.Primary) {
		fail(w, 400, "请选择主 Agent")
		return
	}
	if c.TranslationPrompt != nil {
		value := strings.TrimSpace(*c.TranslationPrompt)
		if utf8.RuneCountInString(value) > 6000 {
			fail(w, 400, "翻译提示词不能超过 6000 个字符")
			return
		}
		c.TranslationPrompt = &value
	}
	for _, efforts := range []map[string]map[string]string{c.Efforts, c.TranslationEfforts, c.VisionEfforts} {
		for provider, models := range efforts {
			// Preserve settings from providers unavailable in this build when
			// clients round-trip the shared configuration.
			if !validAgent(provider) {
				continue
			}
			for _, effort := range models {
				if !validEffort(provider, effort) {
					fail(w, 400, "无效的 Effort 档位")
					return
				}
			}
		}
	}
	s.configMu.Lock()
	defer s.configMu.Unlock()
	old := s.readAIConfig()
	c.piConnections = old.piConnections
	if c.WebSearch == nil {
		c.WebSearch = old.WebSearch
	} else if err := mergeWebSearchConfig(c.WebSearch, old.WebSearch); err != nil {
		s.diagnosticEvent(slog.LevelWarn, "web.search.config_rejected", "requestId", requestID(r.Context()), "reason", "invalid_config")
		fail(w, 400, err.Error())
		return
	}
	if c.TranslationPrompt == nil {
		c.TranslationPrompt = old.TranslationPrompt
	}
	if c.Efforts == nil {
		c.Efforts = old.Efforts
	}
	if c.TranslationModels == nil {
		c.TranslationModels = old.TranslationModels
	}
	if c.TranslationEfforts == nil {
		c.TranslationEfforts = old.TranslationEfforts
	}
	if c.VisionModels == nil {
		c.VisionModels = old.VisionModels
	}
	if c.VisionEfforts == nil {
		c.VisionEfforts = old.VisionEfforts
	}
	if c.APIModels == nil {
		c.APIModels = old.APIModels
	}
	if c.APIDisabledModels == nil {
		c.APIDisabledModels = old.APIDisabledModels
	}
	var ok bool
	if c.APIModels, ok = modelIDs(c.APIModels, 50); !ok {
		fail(w, 400, "手动添加的模型过多或名称过长")
		return
	}
	// Upstream catalogs can list hundreds of models.
	if c.APIDisabledModels, ok = modelIDs(c.APIDisabledModels, 2000); !ok {
		fail(w, 400, "停用的模型过多或名称过长")
		return
	}
	// Omitted keys preserve secrets; hasKey=false plus empty key explicitly clears one.
	if c.TextAPI.Key == "" && c.TextAPI.HasKey {
		c.TextAPI.Key = old.TextAPI.Key
	}
	if c.ImageAPI.Key == "" && c.ImageAPI.HasKey {
		c.ImageAPI.Key = old.ImageAPI.Key
	}
	c.API = old.API
	if body.API != nil {
		c.API = *body.API
	}
	if err := c.mergeAPIProfiles(old); err != nil {
		fail(w, 400, err.Error())
		return
	}
	c.TextAPI.HasKey = false
	c.ImageAPI.HasKey = false
	for _, a := range []APIConnection{c.TextAPI, c.ImageAPI} {
		if e := validateAPI(a); e != nil {
			fail(w, 400, e.Error())
			return
		}
	}
	c.Capabilities = old.Capabilities
	if c.Models == nil {
		c.Models = map[string]string{}
	}
	for k, v := range c.Capabilities {
		if v.Fingerprint != configPrint(c, k) {
			delete(c.Capabilities, k)
		}
	}
	if e := s.writeAIConfig(c); e != nil {
		fail(w, 500, "无法保存连接配置")
		return
	}
	if c.ActiveAPIProfile != old.ActiveAPIProfile && c.ActiveAPIProfile != "" {
		s.modelMu.Lock()
		delete(s.modelCache, apiCatalogKey(c.API))
		s.modelMu.Unlock()
	}
	respond(w, 200, publicConfig(c))
	if c.WebSearch != nil {
		s.diagnosticEvent(slog.LevelInfo, "web.search.config_saved", "requestId", requestID(r.Context()), "searchProvider", c.WebSearch.Provider, "hasKey", c.WebSearch.Key != "")
	}
	s.wakeProcessing()
}
func (s *Server) testConnection(w http.ResponseWriter, r *http.Request) {
	p := r.PathValue("provider")
	if !validAgent(p) && p != "text-api" && p != "image-api" {
		fail(w, 400, "未知连接")
		return
	}
	if p == "api" {
		// The API agent is checked one model at a time.
		model := strings.TrimSpace(r.URL.Query().Get("model"))
		if model == "" || len(model) > 200 {
			fail(w, 400, "请选择要检测的 API 模型")
			return
		}
		p = apiCapabilityKey(model)
	}
	mode := r.URL.Query().Get("capability")
	textTimeout, visionTimeout := 45*time.Second, 90*time.Second
	if raw := r.URL.Query().Get("timeoutSeconds"); raw != "" {
		seconds, err := strconv.Atoi(raw)
		if err != nil || seconds < 0 || seconds > 600 || !strings.HasPrefix(p, "api:") || mode == "tools" {
			fail(w, 400, "检测等待上限须为 0–600 秒的整数，仅用于 API 模型的文本和图片检测")
			return
		}
		if seconds > 0 {
			textTimeout, visionTimeout = time.Duration(seconds)*time.Second, time.Duration(seconds)*time.Second
		}
	}
	if mode == "tools" {
		s.testDocumentToolConnection(w, r, p)
		return
	}
	if mode != "" && mode != "text" && mode != "vision" || mode == "vision" && p == "text-api" {
		fail(w, 400, "无效的检测能力")
		return
	}
	cap, err := s.probeCapability(r.Context(), p, mode, textTimeout, visionTimeout)
	if r.Context().Err() != nil {
		return
	}
	switch {
	case errors.Is(err, errProbeNeedsText):
		fail(w, 409, "请先完成文本检测")
	case errors.Is(err, errProbeStale):
		fail(w, 409, "配置已改变，请重新检测")
	case err != nil:
		fail(w, 500, "无法保存测试结果")
	default:
		respond(w, 200, cap)
	}
}

var (
	errProbeNeedsText = errors.New("text check required")
	errProbeStale     = errors.New("configuration changed during check")
)

// probeCapability runs the text check and then, unless mode limits it, the
// vision check. The result is saved only if the connection is unchanged.
func (s *Server) probeCapability(ctx context.Context, p, mode string, textTimeout, visionTimeout time.Duration) (Capability, error) {
	c := s.aiConfig()
	fingerprint := configPrint(c, p)
	cap := Capability{CheckedAt: now(), Fingerprint: fingerprint}
	if previous := c.Capabilities[p]; previous.Fingerprint == fingerprint {
		cap.Tools, cap.ToolError = previous.Tools, previous.ToolError
		cap.ToolSchemaVersion = previous.ToolSchemaVersion
		if mode == "vision" {
			cap.TextFirstOutputMs = previous.TextFirstOutputMs
		}
	}
	if mode == "vision" {
		if !capable(c, p, false) {
			return cap, errProbeNeedsText
		}
		cap.Text = true
	} else {
		// A completed, nonempty model response establishes text availability.
		// Formatting and CLI subscription-login metadata are not capability gates.
		answer, firstOutput, err := s.probeConnection(ctx, c, p, AIInput{Prompt: "Reply with exactly NEOREAD_OK. Do not use any tools."}, textTimeout)
		cap.TextFirstOutputMs = firstOutput
		if err != nil {
			cap.Error = err.Error()
		} else if strings.TrimSpace(answer) == "" {
			cap.Error = "测试未返回文字"
		} else {
			cap.Text = true
		}
	}
	cap.PendingVision = mode == "text" && cap.Text && p != "text-api"
	if cap.Text && p != "text-api" && mode != "text" {
		// The challenge still requires evidence from pixels; tolerate prose/formatting.
		data, expected, probeErr := visionProbe()
		if probeErr != nil {
			cap.Error = "无法生成图片测试"
		} else {
			answer, firstOutput, err := s.probeConnection(ctx, c, p, AIInput{Prompt: visionPrompt, Image: data}, visionTimeout)
			cap.VisionFirstOutputMs = firstOutput
			if err != nil {
				cap.Error = "文字可用；识图测试失败：" + err.Error()
			} else if !matchesVisionProbe(answer, expected) {
				cap.Error = "文字可用；识图测试未通过"
			} else {
				cap.Vision = true
			}
		}
	}
	if err := ctx.Err(); err != nil {
		return cap, err
	}
	s.configMu.Lock()
	latest := s.readAIConfig()
	if configPrint(latest, p) != fingerprint || latest.Capabilities[p].CheckedAt != c.Capabilities[p].CheckedAt {
		s.configMu.Unlock()
		return cap, errProbeStale
	}
	latest.Capabilities[p] = cap
	err := s.writeAIConfig(latest)
	s.configMu.Unlock()
	if err != nil {
		return cap, err
	}
	// A failed check cannot unblock anything. Waking here would make work
	// waiting on a rejected login retry once per automatic recheck. A vision
	// recheck reuses the earlier text result, so only its own success counts.
	if mode == "vision" && cap.Vision || mode != "vision" && cap.Text {
		s.wakeProcessing()
	}
	return cap, nil
}

// Connection probes exercise the saved model and reasoning settings;
// catalog failures still allow a selected model to be tested.
func (s *Server) probeConnection(parent context.Context, c AIConfig, p string, in AIInput, timeout time.Duration) (string, *int64, error) {
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	var adapter Adapter = piProviderAdapter{s, p, c, taskChat}
	if model, ok := strings.CutPrefix(p, "api:"); ok {
		// Exercise the same parameter builder as generation, including the
		// saved effort. A successful probe establishes acceptance, not efficacy.
		efforts, selected := c.Efforts, c.Models["api"]
		if len(in.images()) > 0 {
			efforts, selected = c.VisionEfforts, c.VisionModels["api"]
		}
		effort := efforts["api"][model]
		if selected == "" && efforts["api"][""] != "" {
			effort = efforts["api"][""]
		}
		if effort == "" {
			effort = "medium"
		}
		choice := apiModelChoice{model, effort}
		adapter = apiAgentAdapter{c.API, choice, choice, taskChat, s.apiCatalog(c.API)}
	}
	if p == "text-api" {
		adapter = apiAdapter{c.TextAPI}
	}
	if p == "image-api" {
		adapter = apiAdapter{c.ImageAPI}
	}
	stream := adapter.Stream
	var firstOutput *int64
	if api, ok := adapter.(apiAgentAdapter); ok {
		// Resolve catalog metadata before timing the actual completion request.
		// Probes have no chat context or document tools.
		stream = func(ctx context.Context, req GenerateRequest, _ func(ProviderEvent) error) (GenerateResult, error) {
			completion, err := api.resolve(ctx, len(req.Input.images()) > 0)
			if err != nil {
				return GenerateResult{}, err
			}
			started := time.Now()
			return streamCompletion(ctx, api.conn, completion, req.Input, func(event ProviderEvent) error {
				if firstOutput == nil && (event.OutputObserved || strings.TrimSpace(event.Reasoning+event.Text) != "") {
					elapsed := time.Since(started).Milliseconds()
					firstOutput = &elapsed
				}
				return nil
			})
		}
	}
	result, err := stream(ctx, GenerateRequest{Input: in}, nil)
	if ctx.Err() == context.DeadlineExceeded {
		if strings.HasPrefix(p, "api:") {
			return "", firstOutput, fmt.Errorf("检测超时（%g 秒），请检查网络或增加检测等待上限后重试", timeout.Seconds())
		}
		return "", nil, errors.New("检测超时，请检查网络或模型后重试")
	}
	return result.Text, firstOutput, err
}

var visionColorNames = regexp.MustCompile(`(?i)\b(?:red|blue|green|yellow)\b`)

func matchesVisionProbe(answer, expected string) bool {
	return strings.Join(visionColorNames.FindAllString(strings.ToUpper(answer), -1), " ") == expected
}

func (s *Server) generate(ctx context.Context, in AIInput, delta func(string), fallback func(string)) (AIResult, error) {
	return s.generateWithConfig(ctx, s.aiConfig(), in, delta, fallback)
}
func (s *Server) generateWithConfig(ctx context.Context, c AIConfig, in AIInput, delta func(string), fallback func(string)) (AIResult, error) {
	return s.generationService(c).generate(ctx, in, false, delta != nil, legacyEmitter(delta, fallback))
}
func (s *Server) invoke(ctx context.Context, c AIConfig, p string, in AIInput, delta func(string)) (string, error) {
	service := s.generationService(c)
	conn, ok := service.connections[p]
	if !ok {
		return "", generationError(ErrorConfiguration, "未知连接")
	}
	result, err := conn.Adapter.Stream(ctx, GenerateRequest{Input: in}, legacyEmitter(delta, nil))
	return result.Text, err
}

func validEffort(provider, effort string) bool {
	return validAgent(provider) && (effort == "low" || effort == "medium" || effort == "high" || effort == "max")
}

const visionPrompt = "Inspect the attached image. It contains one horizontal row of 8 colored squares. Reply with exactly 8 uppercase color names in left-to-right order, separated by single spaces. Allowed names: RED BLUE GREEN YELLOW. No punctuation or tools."

func visionProbe() ([]byte, string, error) {
	choices := make([]byte, 8)
	if _, err := rand.Read(choices); err != nil {
		return nil, "", err
	}
	colors := []color.RGBA{{230, 30, 30, 255}, {25, 70, 235, 255}, {30, 175, 65, 255}, {245, 210, 20, 255}}
	names := []string{"RED", "BLUE", "GREEN", "YELLOW"}
	im := image.NewRGBA(image.Rect(0, 0, 800, 140))
	for y := 0; y < 140; y++ {
		for x := 0; x < 800; x++ {
			im.Set(x, y, color.White)
		}
	}
	answer := make([]string, 8)
	for i, v := range choices {
		choice := int(v) % 4
		answer[i] = names[choice]
		for y := 30; y < 110; y++ {
			for x := i*100 + 10; x < i*100+90; x++ {
				im.Set(x, y, colors[choice])
			}
		}
	}
	var data bytes.Buffer
	if err := png.Encode(&data, im); err != nil {
		return nil, "", err
	}
	return data.Bytes(), strings.Join(answer, " "), nil
}

// modelIDs trims and deduplicates saved model IDs; false means the list
// exceeds limit entries or holds an over-long ID.
func modelIDs(ids []string, limit int) ([]string, bool) {
	out := []string{}
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if len(id) > 200 {
			return nil, false
		}
		if id != "" && !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	return out, len(out) <= limit
}
