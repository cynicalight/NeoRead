package neoread

import (
	"context"
)

type accountEffortSource struct {
	provider string
}

func (src accountEffortSource) Models(ctx context.Context, s *Server, cfg AIConfig) (APIConnection, []AgentModel, error) {
	c, ok := cfg.piConnections[src.provider]
	if !ok {
		return c, nil, generationError(ErrorAuthentication, "请先连接模型服务")
	}
	models, err := src.discover(ctx, s, c)
	return c, models, err
}
func (src accountEffortSource) discover(ctx context.Context, s *Server, c APIConnection) ([]AgentModel, error) {
	return s.cachedCatalog(ctx, "pi:"+c.pi.AuthPath, func(ctx context.Context) ([]AgentModel, error) {
		runID := id()
		result, err := runPiOperation(ctx, s.Store.Root, "catalog", runID, map[string]any{
			"runId": runID, "connection": c.pi,
		}, false, nil, nil)
		if err != nil {
			return nil, err
		}
		models := make([]AgentModel, 0, len(result.Models))
		for _, entry := range result.Models {
			entry.AgentModel.SupportedEfforts = entry.Efforts
			entry.AgentModel.ThinkingMode = entry.ThinkingMode
			models = append(models, entry.AgentModel)
		}
		if len(models) > 0 {
			models[0].Default = true
		}
		return taskRecommendations(src.provider, models), nil
	})
}
