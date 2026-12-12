package neoread

import (
	"net/url"
	"slices"
	"strconv"
	"strings"
)

// Endpoint recognition selects transport and diagnostic labels. Effort support
// comes exclusively from source metadata or explicit user settings.
// Sources and review date: docs/api-provider-compatibility.md.
const apiRulesVersion = "2026-12-07.2"

type apiEndpoint struct{ Vendor, Protocol, Base string }

// apiProtocols lists the supported API connection protocols.
var apiProtocols = []string{"openai", "responses", "anthropic", "gemini"}

func validAPIProtocol(protocol string) bool { return slices.Contains(apiProtocols, protocol) }

func resolveAPIEndpoint(c APIConnection) apiEndpoint {
	e := apiEndpoint{"custom", "openai", strings.TrimRight(c.URL, "/")}
	u, err := url.Parse(c.URL)
	if err == nil && u.Scheme == "https" && u.User == nil && (u.Port() == "" || u.Port() == "443") {
		path := strings.TrimRight(u.Path, "/")
		switch strings.ToLower(u.Hostname()) {
		case "api.openai.com":
			if path == "" || path == "/v1" {
				e.Vendor = "openai"
				path = "/v1"
			}
		case "api.anthropic.com":
			if path == "" || path == "/v1" {
				e.Vendor = "anthropic"
				e.Protocol = "anthropic"
				path = "/v1"
			}
		case "generativelanguage.googleapis.com":
			if slices.Contains([]string{"", "/v1beta", "/v1beta/openai"}, path) {
				e.Vendor = "google"
				if c.Protocol == "gemini" {
					path = "/v1beta"
				} else {
					path = "/v1beta/openai"
				}
			}
		case "api.moonshot.ai", "api.moonshot.cn":
			if path == "" || path == "/v1" {
				e.Vendor = "moonshot"
				path = "/v1"
			}
		case "open.bigmodel.cn", "api.z.ai":
			if slices.Contains([]string{"/api/paas/v4", "/api/coding/paas/v4"}, path) {
				e.Vendor = "zhipu"
			}
		case "api.deepseek.com":
			if path == "" || path == "/v1" {
				e.Vendor = "deepseek"
			}
		case "api.minimax.io", "api.minimaxi.com":
			if path == "" || path == "/v1" {
				e.Vendor = "minimax"
				path = "/v1"
			}
		}
		if e.Vendor != "custom" {
			u.Path = path
			e.Base = strings.TrimRight(u.String(), "/")
		}
	}
	if validAPIProtocol(c.Protocol) {
		e.Protocol = c.Protocol
	}
	return e
}

type ModelEffortInfo struct {
	BudgetPresets map[string]int `json:"budgetPresets,omitempty"`
	Default       string         `json:"default,omitempty"`

	Source    string            `json:"source,omitempty"`
	Available []string          `json:"available,omitempty"`
	Mode      string            `json:"mode"` // levels, budget, fixed, unknown
	Note      string            `json:"note"`
	Mappings  map[string]string `json:"mappings,omitempty"`
}
type apiReasoningRule struct {
	Overrides     map[string]*string
	Mode, Source  string
	OutputLimit   int
	MinimumBudget int
	Levels        []string
	Thinking      string
}

// Derive the wire format from capabilities supplied by the source. An ID alone
// carries no evidence of named levels or manual-budget support.
func discoveredRule(c APIConnection, model AgentModel) apiReasoningRule {
	endpoint := resolveAPIEndpoint(c)
	rule := withAdvertisedEfforts(apiReasoningRule{Mode: "unknown"}, model.SupportedEfforts)
	if endpoint.Protocol == "anthropic" {
		switch model.ThinkingMode {
		case "adaptive":
			rule.Thinking = "adaptive"
		case "budget":
			rule.Thinking = "budget"
			if len(rule.Levels) == 0 {
				rule.Mode = "budget"
			}
			rule.Source = "catalog"
			rule.MinimumBudget = 1024
		}
		if rule.Thinking != "" {
			rule.OutputLimit = 32768
		}
	}
	if model.MaxOutputTokens > 0 {
		rule.OutputLimit = model.MaxOutputTokens
	}
	return rule
}

// Preserve source order. A missing list is unknown; an explicitly empty one is fixed.
func withAdvertisedEfforts(rule apiReasoningRule, advertised []string) apiReasoningRule {
	if advertised == nil || rule.Mode == "budget" || rule.Mode == "fixed" {
		return rule
	}
	rule.Levels = nil
	for _, token := range advertised {
		if effortID.MatchString(token) && !slices.Contains(rule.Levels, token) {
			rule.Levels = append(rule.Levels, token)
		}
	}
	rule.Mode, rule.Source = "levels", "catalog"
	if len(rule.Levels) == 0 {
		rule.Mode = "fixed"
	}
	return rule
}

var budgetLevels = []string{"low", "medium", "high", "max"}
var thinkingBudgets = map[string]int{"low": 1024, "medium": 4096, "high": 8192, "max": 16384}

func (i *ModelEffortInfo) selection(id string) string {
	if slices.Contains(i.Available, id) {
		return id
	}
	return i.Default
}
func (r apiReasoningRule) resolve(level string) string {
	if level == "" {
		return ""
	} // probes may intentionally omit effort
	info := r.info()
	return info.Mappings[info.selection(level)]
}
func (r apiReasoningRule) info() *ModelEffortInfo {
	info := &ModelEffortInfo{Mode: r.Mode, Source: r.Source, Mappings: map[string]string{}}
	switch {
	case r.Mode == "budget":
		info.BudgetPresets = thinkingBudgets
		levels := budgetLevels
		if r.Overrides != nil {
			levels = r.availableLevels()
		}
		for _, id := range levels {
			value := id
			if override := r.Overrides[id]; override != nil {
				value = *override
			}
			budget := thinkingBudgets[value]
			if budget == 0 {
				n, err := strconv.ParseInt(value, 10, 32)
				if err != nil || n <= 0 {
					continue
				}
				budget = int(n)
			}
			if budget < r.MinimumBudget || (r.OutputLimit > 0 && budget >= r.OutputLimit) {
				continue
			}
			info.Available = append(info.Available, id)
			info.Mappings[id] = strconv.Itoa(budget)
		}
	case r.Overrides != nil:
		info.Available = r.availableLevels()
		for _, id := range info.Available {
			value := id
			if override := r.Overrides[id]; override != nil {
				value = *override
			} else if id == "off" {
				value = "none"
			}
			info.Mappings[id] = value
		}
	case r.Mode == "levels":
		info.Available = r.Levels
		for _, id := range r.Levels {
			info.Mappings[id] = id
		}
	}
	if len(info.Available) > 0 {
		// For an even number of stops, choose the lower of the two middle ones.
		info.Default = info.Available[(len(info.Available)-1)/2]
	} else if info.Mode == "levels" || info.Mode == "budget" {
		info.Mode = "fixed"
	}
	switch {
	case info.Mode == "fixed":
		info.Note = "此模型使用固定／自动思考模式，不支持强度调节。"
	case r.Mode == "unknown":
		info.Note = "模型未提供可用档位，可手动填写。"
	case r.Source == "custom":
		info.Note = "使用自定义模型档位"
	case r.Source == "catalog":
		info.Note = "按端点声明映射；调用成功不代表强度已生效。"
	case r.Mode == "budget":
		info.Note = "使用思考 token 预算映射强度。"
	default:
		info.Note = "使用模型声明的思考设置。"
	}
	return info
}
func (r apiReasoningRule) apply(payload map[string]any, protocol, resolved string) {
	if protocol == "responses" {
		if resolved != "" {
			payload["reasoning"] = map[string]string{"effort": resolved}
		}
		return
	}
	if protocol == "gemini" {
		genConfig, _ := payload["generationConfig"].(map[string]any)
		if genConfig == nil {
			genConfig = map[string]any{}
		}
		if r.Overrides != nil && resolved == "none" {
			genConfig["thinkingConfig"] = map[string]any{"thinkingBudget": 0}
		} else if resolved != "" {
			genConfig["thinkingConfig"] = map[string]any{"includeThoughts": true, "thinkingLevel": strings.ToUpper(resolved)}
		}
		if len(genConfig) > 0 {
			payload["generationConfig"] = genConfig
		}
		return
	}
	if protocol == "anthropic" {
		payload["max_tokens"] = 8192
		if r.OutputLimit > 0 {
			payload["max_tokens"] = r.OutputLimit
		}
		if r.Overrides != nil && resolved == "none" {
			payload["thinking"] = map[string]any{"type": "disabled"}
			return
		}
		if r.Overrides != nil && resolved == "" {
			return
		}
		if r.Thinking == "adaptive" {
			payload["thinking"] = map[string]any{"type": "adaptive"}
		}
		if r.Thinking == "budget" && resolved != "" {
			budget := thinkingBudgets[resolved]
			if r.Mode == "budget" {
				budget, _ = strconv.Atoi(resolved)
			}
			if budget > 0 {
				payload["thinking"] = map[string]any{"type": "enabled", "budget_tokens": budget}
			}
		}
		if r.Mode == "levels" && resolved != "" {
			payload["output_config"] = map[string]string{"effort": resolved}
		}
		return
	}
	if resolved != "" {
		payload["reasoning_effort"] = resolved
	}
}
