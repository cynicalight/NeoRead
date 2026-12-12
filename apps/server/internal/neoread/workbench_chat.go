package neoread

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"slices"
)

func (s *Server) startWorkbenchChat(w http.ResponseWriter, r *http.Request, provider, prompt, userID, skillName string, search *bool, libraries, documentIDs []string, compactBeforeSend bool) {
	if err := s.validateWorkbenchScope(libraries, documentIDs); err != nil {
		fail(w, 400, err.Error())
		return
	}
	skill, ok := s.resolveRequestedSkill(w, r, skillName)
	if !ok {
		return
	}
	config, webSearch, ok := s.chatAdmission(w, r, provider, search, nil)
	if !ok {
		return
	}
	user := Message{compactBeforeSend: compactBeforeSend, ID: userID, Role: "user", Content: prompt, WebSearch: webSearch, Libraries: libraries, DocumentIDs: documentIDs}
	if skill != nil {
		user.Skill = skill.name
	}
	s.startSessionChat(w, r, Document{}, config, user, nil, "", skill)
}

func (s *Server) validateWorkbenchScope(libraries, documentIDs []string) error {
	if libraries != nil && (len(libraries) == 0 || len(libraries) > 2) || documentIDs != nil && (len(documentIDs) == 0 || len(documentIDs) > 32) {
		return errors.New("工作台资料范围无效")
	}
	slices.Sort(libraries)
	for i, library := range libraries {
		if !validLibrary(library) || i > 0 && libraries[i-1] == library {
			return errors.New("工作台书库范围无效")
		}
	}
	slices.Sort(documentIDs)
	for i, key := range documentIDs {
		if key == "" || len(key) > 128 || i > 0 && documentIDs[i-1] == key {
			return errors.New("工作台文档范围无效")
		}
		doc, err := s.Store.Document(key)
		if err != nil || doc.DeletedAt != "" || len(libraries) > 0 && !slices.Contains(libraries, doc.Library) {
			return errors.New("所选文档不可用或不在本轮书库范围内")
		}
	}
	return nil
}

func (s *Server) chatAdmission(w http.ResponseWriter, r *http.Request, provider string, search *bool, images [][]byte) (AIConfig, bool, bool) {
	config := s.aiConfig()
	config.Primary = provider
	webSearch, err := s.validateChatAdmission(r.Context(), config, search, images, r.PathValue("id") == "")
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
