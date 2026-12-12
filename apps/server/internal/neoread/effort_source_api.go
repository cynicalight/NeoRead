package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"golang.org/x/sync/errgroup"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"time"
)

var errEmptyCatalog = errors.New("API 未返回可用模型")

func unsupportedCatalogRoute(err error) bool {
	var failure *apiFailure
	return errors.As(err, &failure) && (failure.Status == 404 || failure.Status == 405 || failure.Status == 501)
}

type customAPIEffortSource struct{}

func (customAPIEffortSource) Models(ctx context.Context, s *Server, cfg AIConfig) (APIConnection, []AgentModel, error) {
	models, err := s.discoverCustomModels(ctx, cfg)
	return cfg.API, models, err
}

// Some compatible servers advertise effort only in GET /models/{id}.
// Missing or unsupported detail routes do not prevent using a manually added ID.
func (s *Server) loadModelDetails(ctx context.Context, c AIConfig, models []AgentModel) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	group, ctx := errgroup.WithContext(ctx)
	group.SetLimit(4)
	for i := range models {
		m := &models[i]
		if apiModelDisabled(c, m.ID) || m.ThinkingMode != "" || m.SupportedEfforts != nil || !(slices.Contains(c.APIModels, m.ID) || c.Models["api"] == m.ID || c.TranslationModels["api"] == m.ID || c.VisionModels["api"] == m.ID) {
			continue
		}
		group.Go(func() error {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			key := apiCatalogKey(c.API) + ":model:" + sourceKey(m.ID)
			details, err := s.cachedCatalog(ctx, key, func(ctx context.Context) ([]AgentModel, error) {
				ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
				defer cancel()
				return discoverModelDetail(ctx, c.API, m.ID)
			})
			if len(details) > 0 {
				m.SupportedEfforts = details[0].SupportedEfforts
				m.ThinkingMode = details[0].ThinkingMode
			}
			return err
		})
	}
	return group.Wait()
}
func discoverModelDetail(ctx context.Context, c APIConnection, id string) (models []AgentModel, err error) {
	if err = validateAgentAPI(c); err != nil {
		return nil, err
	}
	ctx, _ = traceAPI(ctx, c, id)
	started := time.Now()
	apiLog(ctx, slog.LevelInfo, "api.start", "operation", "model_detail")
	defer func() { logAPIFinish(ctx, started, err) }()
	protocol := resolveAPIEndpoint(c).Protocol
	key := id
	if protocol == "gemini" {
		key = geminiModelID(key)
	}
	if key == "." || key == ".." || key == "" {
		return nil, nil
	}
	response, err := apiRequest(ctx, c, http.MethodGet, "/models/"+url.PathEscape(key), nil)
	if err != nil {
		if unsupportedCatalogRoute(err) {
			return nil, nil
		}
		return nil, err
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	var detail struct {
		ID   string `json:"id"`
		Name string `json:"name"`
		modelEffortMetadata
	}
	if json.Unmarshal(data, &detail) != nil {
		return nil, generationError(ErrorProtocol, "模型详情格式无效")
	}
	if protocol == "gemini" && detail.ID == "" {
		detail.ID = geminiModelID(detail.Name)
	}
	if detail.ID != key {
		return nil, nil
	}
	return []AgentModel{{ID: id, SupportedEfforts: detail.levels(), ThinkingMode: detail.thinkingMode()}}, nil
}

// Anthropic publishes per-level support flags; compatible endpoints can supply
// an ordered list. Preserve an explicitly empty list as a fixed capability.
type modelEffortMetadata struct {
	Effort struct {
		Levels []string `json:"supported_levels"`
	} `json:"effort"`
	Capabilities struct {
		Effort   map[string]json.RawMessage `json:"effort"`
		Thinking struct {
			Types map[string]struct {
				Supported bool `json:"supported"`
			} `json:"types"`
		} `json:"thinking"`
	} `json:"capabilities"`
}

// Only select the manual Messages encoder when the server declares that
// thinking type and does not offer adaptive thinking.
func (m modelEffortMetadata) thinkingMode() string {
	types := m.Capabilities.Thinking.Types
	if types["adaptive"].Supported {
		return "adaptive"
	}
	if types["enabled"].Supported {
		return "budget"
	}
	return ""
}

func (m modelEffortMetadata) levels() []string {
	if m.Effort.Levels != nil {
		return m.Effort.Levels
	}
	flags := m.Capabilities.Effort
	if flags == nil {
		return nil
	}
	if string(flags["supported"]) == "false" {
		return []string{}
	}
	var known, extra []string
	for name, raw := range flags {
		if name == "supported" {
			continue
		}
		var flag struct {
			Supported *bool `json:"supported"`
		}
		if json.Unmarshal(raw, &flag) == nil && flag.Supported != nil {
			if known == nil {
				known = []string{}
			}
			if *flag.Supported {
				if slices.Contains(piLevels, name) {
					known = append(known, name)
				} else if effortID.MatchString(name) {
					extra = append(extra, name)
				}
			}
		}
	}
	sort.Slice(known, func(i, j int) bool { return slices.Index(piLevels, known[i]) < slices.Index(piLevels, known[j]) })
	sort.Strings(extra)
	return append(known, extra...)
}

func (s *Server) discoverCustomModels(ctx context.Context, c AIConfig) ([]AgentModel, error) {
	listed, err := s.apiCatalog(c.API)(ctx)
	if err != nil && !errors.Is(err, errEmptyCatalog) && !unsupportedCatalogRoute(err) {
		return nil, err
	}
	models := append([]AgentModel{}, listed...)
	for _, id := range c.APIModels {
		if !slices.ContainsFunc(models, func(m AgentModel) bool { return m.ID == id }) {
			models = append(models, AgentModel{ID: id, Name: id, Custom: true})
		}
	}
	if len(models) == 0 {
		if cacheOnly, _ := ctx.Value(cachedModelsOnlyKey{}).(bool); cacheOnly && err == nil {
			return models, nil
		}
		if err == nil {
			err = errEmptyCatalog
		}
		return nil, err
	}
	if err := s.loadModelDetails(ctx, c, models); err != nil {
		return nil, err
	}
	for i := range models {
		models[i].Disabled = apiModelDisabled(c, models[i].ID)
		key := apiCapabilityKey(models[i].ID)
		if result, ok := c.Capabilities[key]; ok && result.Fingerprint == configPrint(c, key) {
			models[i].Capability = &result
		}
	}
	for _, task := range []modelTask{taskChat, taskTranslation, taskVision} {
		passed := []AgentModel{}
		for _, m := range models {
			if !m.Disabled && m.Capability != nil && m.Capability.Text && (task != taskVision || m.Capability.Vision) {
				passed = append(passed, m)
			}
		}
		if len(passed) == 0 {
			continue
		}
		id := defaultTaskModel(task, "api", passed)
		if id == "" {
			id = passed[0].ID
		}
		for i := range models {
			if models[i].ID == id {
				models[i].RecommendedFor = append(models[i].RecommendedFor, string(task))
			}
		}
	}
	return models, nil
}
