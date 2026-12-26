package neoread

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"slices"
)

func (s *Server) validateTurnScope(focus string, libraries, documentIDs []string) (Document, int, error) {
	if err := s.validateWorkbenchScope(libraries, documentIDs); err != nil {
		return Document{}, 400, err
	}
	if focus == "" {
		return Document{}, 0, nil
	}
	d, err := s.Store.Document(focus)
	if err != nil || d.DeletedAt != "" {
		return Document{}, 404, errors.New("文档不存在")
	}
	if !librarySelectionIncludes(libraries, d.Library) || len(documentIDs) != 0 && !slices.Contains(documentIDs, focus) {
		return Document{}, 400, errors.New("当前文档不在本轮资料范围内，请调整范围或移除当前文档")
	}
	return d, 0, nil
}

func (s *Server) validateWorkbenchScope(libraries, documentIDs []string) error {
	if libraries != nil && (len(libraries) == 0 || len(libraries) > 2) || documentIDs != nil && (len(documentIDs) == 0 || len(documentIDs) > 32) {
		return errors.New("本轮资料范围无效")
	}
	slices.Sort(libraries)
	for i, library := range libraries {
		if !validLibrary(library) || i > 0 && libraries[i-1] == library {
			return errors.New("本轮书库范围无效")
		}
	}
	slices.Sort(documentIDs)
	for i, key := range documentIDs {
		if key == "" || len(key) > 128 || i > 0 && documentIDs[i-1] == key {
			return errors.New("本轮文档范围无效")
		}
		doc, err := s.Store.Document(key)
		if err != nil || doc.DeletedAt != "" || len(libraries) > 0 && !slices.Contains(libraries, doc.Library) {
			return errors.New("所选文档不可用或不在本轮书库范围内")
		}
	}
	return nil
}

func (s *Server) chatConfig(ctx context.Context) AIConfig {
	if t := cliTurn(ctx); t != nil {
		return t.config
	}
	return s.aiConfig()
}

// Desktop HTTP requests detach once admitted. An in-process CLI owns this
// turn's configuration and lifetime, including cancellation and continuation.
func chatRunParent(ctx context.Context) context.Context {
	if cliTurn(ctx) != nil {
		return ctx
	}
	return context.WithValue(context.Background(), diagnosticRequestKey{}, requestID(ctx))
}

func (s *Server) chatAdmission(w http.ResponseWriter, r *http.Request, provider string, search *bool, images [][]byte) (AIConfig, bool, bool) {
	config := s.chatConfig(r.Context())
	config.Primary = provider
	webSearch, err := s.validateChatAdmission(r.Context(), config, search, images, false)
	if err != nil {
		fail(w, 400, err.Error())
		return config, false, false
	}
	return config, webSearch, true
}

func (s *Server) validateChatAdmission(ctx context.Context, config AIConfig, search *bool, images [][]byte, strict bool) (bool, error) {
	provider := config.Primary
	configured := webSearchEnabled(config, provider)
	webSearch := configured
	if search != nil {
		webSearch = *search
	}
	s.diagnosticEvent(slog.LevelInfo, "web.search.permissions", "requestId", requestID(ctx), "provider", provider, "requested", webSearch, "enabled", webSearch && configured, "configured", configured)
	if webSearch {
		if err := validateWebSearchConfig(config); err != nil {
			return false, err
		}
	}
	var err error
	if strict {
		if !primaryCapable(config, taskChat) {
			err = generationError(ErrorCapability, "此任务选择的模型不可用，请检查连接与能力检测")
		}
	} else {
		err = s.generationService(config).ValidateInput(AIInput{Images: images}, true)
	}
	if err != nil {
		s.diagnosticEvent(slog.LevelError, "chat.admission.rejected", "requestId", requestID(ctx), "provider", provider, "errorCode", errorKind(err), "vision", len(images) > 0, "textReady", capable(config, provider, false))
	}
	return webSearch, err
}
