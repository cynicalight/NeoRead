package neoread

import (
	"context"
	"net/http"
	"reflect"
	"slices"
	"time"
)

type AgentModel struct {
	DetectedEffortInfo *ModelEffortInfo `json:"detectedEffortInfo,omitempty"`
	EffortInfo         *ModelEffortInfo `json:"effortInfo,omitempty"`
	ContextWindow      int              `json:"contextWindow,omitempty"`
	MaxOutputTokens    int              `json:"maxOutputTokens,omitempty"`
	ID                 string           `json:"id"`
	Name               string           `json:"name"`
	Description        string           `json:"description"`
	Default            bool             `json:"isDefault"`
	Aliases            []string         `json:"aliases,omitempty"`
	RecommendedFor     []string         `json:"recommendedFor,omitempty"`
	// API-only model flags and capability check result.
	Custom           bool        `json:"custom,omitempty"`
	Disabled         bool        `json:"disabled,omitempty"`
	Capability       *Capability `json:"capability,omitempty"`
	ThinkingMode     string      `json:"-"`
	SupportedEfforts []string    `json:"-"`
}

func (s *Server) agentModels(w http.ResponseWriter, r *http.Request) {
	provider := r.URL.Query().Get("provider")
	if !validAgent(provider) {
		fail(w, 400, "请选择有效的 Agent SDK")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	if r.URL.Query().Get("refresh") == "true" {
		ctx = context.WithValue(ctx, refreshModelCatalogKey{}, true)
	}
	if r.URL.Query().Get("cached") == "true" {
		ctx = context.WithValue(ctx, cachedModelsOnlyKey{}, true)
	}
	config := s.aiConfig()
	models, err := s.modelCatalog(ctx, provider, config)
	if err != nil {
		fail(w, 502, "无法获取模型列表："+err.Error())
		return
	}
	if err := s.pruneUnavailableEfforts(config, provider, models); err != nil {
		fail(w, 500, "无法更新已失效的思考档位")
		return
	}
	respond(w, 200, models)
}

// Drop obsolete preferences only for models whose capabilities are known.
// An incomplete catalog or an unrelated profile must not erase user choices.
func (s *Server) pruneUnavailableEfforts(snapshot AIConfig, provider string, models []AgentModel) error {
	if len(models) == 0 {
		return nil
	}
	byID := make(map[string]*ModelEffortInfo, len(models))
	recommended := map[string]string{}
	for _, m := range models {
		byID[m.ID] = m.EffortInfo
		for _, task := range m.RecommendedFor {
			recommended[task] = m.ID
		}
	}
	s.configMu.Lock()
	defer s.configMu.Unlock()
	latest := s.readAIConfig()
	// Catalog discovery may overlap a profile switch, settings save or login.
	if !reflect.DeepEqual(latest, snapshot) {
		return nil
	}
	changed := false
	for task, preferences := range map[modelTask]map[string]map[string]string{
		taskChat: latest.Efforts, taskTranslation: latest.TranslationEfforts, taskVision: latest.VisionEfforts,
	} {
		if task == taskVision && provider != "api" {
			continue
		}
		for key, level := range preferences[provider] {
			id := key
			if id == "" {
				id = recommended[string(task)]
				if id == "" && provider != "api" {
					id = models[0].ID
				}
			}
			info := byID[id]
			if info != nil && info.Mode != "unknown" && !slices.Contains(info.Available, level) {
				delete(preferences[provider], key)
				changed = true
			}
		}
	}
	if changed {
		return s.writeAIConfig(latest)
	}
	return nil
}
