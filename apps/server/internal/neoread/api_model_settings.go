package neoread

import (
	"errors"
	"regexp"
	"slices"
	"sort"
	"strings"
)

var effortID = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$`)

var piLevels = []string{"off", "minimal", "low", "medium", "high", "xhigh", "max"}

type APIModelSettingsMap map[string]APIModelSettings
type APIModelSettings struct {
	ManualEfforts []string `json:"manualEfforts,omitempty"`
	ContextWindow int      `json:"contextWindow,omitempty"`
	MaxOutput     int      `json:"maxOutput,omitempty"`
	// In a custom map, missing levels are enabled, null disables and a string sets the wire value.
	ThinkingLevelMap map[string]*string `json:"thinkingLevelMap"`
}

func (c APIConnection) settingsFor(model string) APIModelSettings {
	if c.ModelSettings == nil {
		return APIModelSettings{}
	}
	return (*c.ModelSettings)[model]
}

func (c APIConnection) validateModelSettings() error {
	if c.ModelSettings == nil {
		return nil
	}
	for model, s := range *c.ModelSettings {
		if strings.TrimSpace(model) == "" {
			return errors.New("请填写模型 ID")
		}
		if s.ContextWindow < 0 || s.ContextWindow > 2147483647 || s.MaxOutput < 0 || s.MaxOutput > 2147483647 || (s.ContextWindow > 0 && s.MaxOutput > s.ContextWindow) {
			return errors.New("模型 token 上限无效")
		}
		seen := make(map[string]bool, len(s.ManualEfforts))
		for _, id := range s.ManualEfforts {
			if !effortID.MatchString(id) || seen[id] || s.ThinkingLevelMap != nil {
				return errors.New("请填写有效且不重复的思考档位")
			}
			seen[id] = true
		}
		for level, value := range s.ThinkingLevelMap {
			if !effortID.MatchString(level) || value != nil && (strings.TrimSpace(*value) != *value || *value == "" || len(*value) > 128) {
				return errors.New("无效的自定义思考档位")
			}
		}
	}
	return nil
}

func (r apiReasoningRule) availableLevels() []string {
	var levels []string
	native := r.Levels
	if r.Mode == "budget" {
		native = budgetLevels
	}
	for _, level := range native {
		if value, set := r.Overrides[level]; !set || value != nil {
			levels = append(levels, level)
		}
	}
	for _, level := range piLevels {
		if r.Overrides[level] != nil && !slices.Contains(levels, level) {
			levels = append(levels, level)
		}
	}
	var additional []string
	for key, value := range r.Overrides {
		if value != nil && !slices.Contains(levels, key) {
			additional = append(additional, key)
		}
	}
	sort.Strings(additional)
	return append(levels, additional...)
}

// Apply user settings after discovery. Account rows fill unknown capabilities
// only; existing custom API profiles can explicitly override discovered mappings.
func (c APIConnection) applyEffortSettings(rule apiReasoningRule, settings APIModelSettings) apiReasoningRule {
	if c.pi != nil && rule.Mode != "unknown" {
		return rule
	}
	if len(settings.ManualEfforts) > 0 {
		rule = withAdvertisedEfforts(rule, settings.ManualEfforts)
		rule.Source = "custom"
		return rule
	}
	if overrides := settings.ThinkingLevelMap; overrides != nil {
		rule.Source, rule.Overrides = "custom", overrides
		if rule.Mode == "budget" {
			return rule
		}
		rule.Mode = "levels"

	}
	return rule
}

func (c APIConnection) effortRuleFor(model AgentModel) apiReasoningRule {
	return c.applyEffortSettings(discoveredRule(c, model), c.settingsFor(model.ID))
}
func (req completionRequest) reasoningRule(c APIConnection) apiReasoningRule {
	return c.effortRuleFor(AgentModel{ID: req.Model, SupportedEfforts: req.SupportedEfforts, ThinkingMode: req.ThinkingMode, MaxOutputTokens: req.MaxOutput})
}
