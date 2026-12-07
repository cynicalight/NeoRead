package neoread

import "context"

// EffortSource discovers a connection's models and their native capabilities.
// Report wire values in slider order, or the protocol's budget mode. A missing
// list means unknown; an explicitly empty list means fixed. Return discovery
// failures as errors. Selection defaults and user overrides belong to the caller.
type EffortSource interface {
	Models(context.Context, *Server, AIConfig) (APIConnection, []AgentModel, error)
}

// Register account connections in piProviders and their catalog readers in the
// worker registry. The pickers and request builders use the same model metadata.
var effortSources = func() map[string]EffortSource {
	sources := map[string]EffortSource{"api": customAPIEffortSource{}}
	for name := range piProviders {
		sources[name] = accountEffortSource{provider: name}
	}
	return sources
}()

func (s *Server) modelCatalog(ctx context.Context, provider string, cfg AIConfig) ([]AgentModel, error) {
	src := effortSources[provider]
	if src == nil {
		return nil, generationError(ErrorConfiguration, "未知模型连接")
	}
	c, raw, err := src.Models(ctx, s, cfg)
	if err != nil {
		return nil, err
	}
	// Apply settings to a fresh slice; the cache only holds discovered capabilities.
	models := append([]AgentModel{}, raw...)
	for i := range models {
		m := &models[i]
		settings := c.settingsFor(m.ID)
		if settings.ContextWindow > 0 {
			m.ContextWindow = settings.ContextWindow
		}
		if settings.MaxOutput > 0 {
			m.MaxOutputTokens = settings.MaxOutput
		}
		native := discoveredRule(c, *m)
		m.EffortInfo = c.applyEffortSettings(native, settings).info()
		if settings.ThinkingLevelMap != nil || len(settings.ManualEfforts) > 0 {
			m.DetectedEffortInfo = native.info()
		}
	}
	return models, nil
}
