package neoread

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const (
	maxSideChatHistoryTurns   = 40
	maxSideChatTurnResources  = 200
	maxSideChatResourceNumber = 1_000_000
)

type sideChatTurn struct {
	Role      string            `json:"role"`
	Content   string            `json:"content"`
	Resources []LibraryResource `json:"resources,omitempty"`
}

func validSideChatResource(resource LibraryResource) bool {
	number, ok := strings.CutPrefix(resource.ID, "R")
	n, err := strconv.Atoi(number)
	if !ok || err != nil || n <= 0 {
		return false
	}
	return strings.TrimSpace(resource.Kind) != "" && strings.TrimSpace(resource.DocumentID) != ""
}

type sideChatRequest struct {
	Provider          string          `json:"provider"`
	Prompt            string          `json:"prompt"`
	Context           string          `json:"context,omitempty"`
	BaseMessageID     *string         `json:"baseMessageId,omitempty"`
	FocusedDocumentID *string         `json:"focusedDocumentId,omitempty"`
	ReadingLocation   json.RawMessage `json:"readingLocation,omitempty"`
	WebSearch         *bool           `json:"webSearch,omitempty"`
	History           []sideChatTurn  `json:"history,omitempty"`
	MaxResourceNumber int             `json:"maxResourceNumber,omitempty"`
}

// sideChat streams an ephemeral side-thread reply that inherits the parent
// session's completed transcript (and read-only continuation when compatible)
// without persisting messages, conversation state, or session metadata.
func (s *Server) sideChat(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	sessionID := r.PathValue("session")
	var req sideChatRequest
	if !decode(w, r, &req) {
		return
	}
	req.Prompt = strings.TrimSpace(req.Prompt)
	if req.Prompt == "" {
		fail(w, http.StatusBadRequest, "请输入问题")
		return
	}
	if len(req.Context) > chatContextBytes {
		fail(w, http.StatusRequestEntityTooLarge, "引用内容超过长度限制")
		return
	}
	if len(req.History) > maxSideChatHistoryTurns {
		fail(w, http.StatusBadRequest, "临时支线历史轮数超过上限")
		return
	}
	if req.MaxResourceNumber < 0 || req.MaxResourceNumber > maxSideChatResourceNumber {
		fail(w, http.StatusBadRequest, "临时支线历史引用无效")
		return
	}
	historyBytes := 0
	for i := range req.History {
		turn := &req.History[i]
		if turn.Role != "user" && turn.Role != "assistant" {
			fail(w, http.StatusBadRequest, "临时支线历史角色无效")
			return
		}
		turn.Content = strings.TrimSpace(turn.Content)
		if turn.Content == "" {
			fail(w, http.StatusBadRequest, "临时支线历史消息不能为空")
			return
		}
		if len(turn.Resources) > 0 {
			if turn.Role != "assistant" || len(turn.Resources) > maxSideChatTurnResources {
				fail(w, http.StatusBadRequest, "临时支线历史引用无效")
				return
			}
			for _, resource := range turn.Resources {
				if !validSideChatResource(resource) {
					fail(w, http.StatusBadRequest, "临时支线历史引用无效")
					return
				}
			}
			encoded, err := json.Marshal(turn.Resources)
			if err != nil {
				fail(w, http.StatusBadRequest, "临时支线历史引用无效")
				return
			}
			historyBytes += len(encoded)
		}
		historyBytes += len(turn.Content)
		if historyBytes > chatContextBytes {
			fail(w, http.StatusRequestEntityTooLarge, "临时支线历史内容过长")
			return
		}
	}
	if len(req.ReadingLocation) > 0 && !json.Valid(req.ReadingLocation) {
		fail(w, http.StatusBadRequest, "阅读位置格式无效")
		return
	}

	session, err := s.Store.chatSession("", sessionID)
	if err != nil {
		fail(w, http.StatusNotFound, "会话不存在")
		return
	}

	var document Document
	focusID := session.DocumentID
	if req.FocusedDocumentID != nil {
		focusID = strings.TrimSpace(*req.FocusedDocumentID)
	}
	if focusID != "" {
		d, lookupErr := s.Store.Document(focusID)
		if lookupErr != nil || d.DeletedAt != "" {
			if req.FocusedDocumentID != nil {
				fail(w, http.StatusNotFound, "文档不存在")
				return
			}
			// Parent session's historical document may have been deleted; degrade to global context.
			focusID = ""
		} else {
			document = d
		}
	}

	config, webSearch, ok := s.chatAdmission(w, r, req.Provider, req.WebSearch, nil)
	if !ok {
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), time.Hour)
	defer cancel()
	ctx, finish, err := s.beginSessionChatTask(ctx, document.ID, sessionID, nil)
	if err != nil {
		fail(w, http.StatusConflict, "会话或文档暂不可用")
		return
	}
	defer finish()

	mainHistory, err := s.Store.chatHistory(document.ID, sessionID)
	if err != nil {
		fail(w, http.StatusInternalServerError, "无法读取会话历史")
		return
	}
	// Trim any trailing unanswered user turn so side-chat inherits only completed main turns.
	for len(mainHistory) > 0 && mainHistory[len(mainHistory)-1].Role != "assistant" {
		mainHistory = mainHistory[:len(mainHistory)-1]
	}
	// Pin parent history to the fork point when specified so concurrent main turns
	// cannot shift or collide with side-chat's R-citation numbering.
	if req.BaseMessageID != nil {
		baseID := strings.TrimSpace(*req.BaseMessageID)
		if baseID == "" {
			mainHistory = nil
		} else {
			cut := -1
			for i := range mainHistory {
				if mainHistory[i].ID == baseID {
					cut = i + 1
					break
				}
			}
			if cut >= 0 {
				mainHistory = mainHistory[:cut]
				for len(mainHistory) > 0 && mainHistory[len(mainHistory)-1].Role != "assistant" {
					mainHistory = mainHistory[:len(mainHistory)-1]
				}
			} else {
				mainHistory = nil
			}
		}
	}
	appliedInstructions, err := s.Store.appliedChatInstructions(ctx, sessionID, mainHistory)
	if err != nil {
		fail(w, http.StatusInternalServerError, "无法读取会话历史")
		return
	}

	combined := make([]Message, 0, len(mainHistory)+len(req.History))
	combined = append(combined, mainHistory...)
	for i, turn := range req.History {
		msg := Message{
			ID:         "side-" + strconv.Itoa(i+1),
			SessionID:  sessionID,
			DocumentID: document.ID,
			Role:       turn.Role,
			Content:    turn.Content,
		}
		if len(turn.Resources) > 0 {
			msg.Tools = []ToolActivity{{Resources: turn.Resources}}
		}
		combined = append(combined, msg)
	}

	chat := &chatInput{
		Ephemeral:           true,
		WebAPI:              searchAPIConnection(config),
		WebSearch:           webSearch,
		server:              s,
		SessionID:           sessionID,
		WorkPermission:      workReadOnly,
		DocumentID:          document.ID,
		Title:               document.Title,
		Summary:             document.Metadata.Abstract,
		Question:            req.Prompt,
		CurrentText:         req.Context,
		History:             combined,
		appliedInstructions: appliedInstructions,
		ReadingLocation:     req.ReadingLocation,
		libraryResourceIDs:  libraryResourceIDs{max: req.MaxResourceNumber},
	}

	s.diagnosticEvent(slog.LevelInfo, "chat.side_chat.start",
		"requestId", requestID(ctx),
		"sessionId", sessionID,
		"documentId", document.ID,
		"mainTurns", len(mainHistory),
		"sideTurns", len(req.History),
	)
	s.streamChat(ctx, cancel, w, document.ID, config, AIInput{Prompt: req.Prompt, Chat: chat})
	s.diagnosticEvent(slog.LevelInfo, "chat.side_chat.finish",
		"requestId", requestID(ctx),
		"sessionId", sessionID,
		"documentId", document.ID,
		"sideTurns", len(req.History),
		"durationMs", time.Since(started).Milliseconds(),
	)
}
