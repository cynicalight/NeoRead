package neoread

import (
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"regexp"
	"strings"
)

type Provider struct {
	AuthMethod    string `json:"authMethod,omitempty"`
	ID            string `json:"id"`
	Installed     bool   `json:"installed"`
	Authenticated bool   `json:"authenticated"`
	Status        string `json:"status"`
}

func (s *Server) providers(w http.ResponseWriter, r *http.Request) {
	config := s.aiConfig()
	out := make([]Provider, 0, len(piProviderOrder)+1)
	for _, name := range piProviderOrder {
		_, connected := config.piConnections[name]
		status := "未连接"
		if connected {
			status = "已连接"
		}
		out = append(out, Provider{ID: name, AuthMethod: "oauth", Installed: connected, Authenticated: connected, Status: status})
	}
	respond(w, 200, append(out, apiProvider(config.API)))
}

// The API agent has nothing to install; a saved endpoint counts as installed
// so Settings runs its capability checks.
func apiProvider(c APIConnection) Provider {
	p := Provider{ID: "api", Installed: c.URL != "", Authenticated: c.Key != "", Status: "未配置"}
	if p.Installed {
		p.Status = "已配置"
	}
	return p
}

var chatMessageIDPattern = regexp.MustCompile(`^[a-f0-9]{32}$`)

type chatRequest struct {
	FocusedDocumentID string          `json:"focusedDocumentId,omitempty"`
	ApprovalPolicy    string          `json:"approvalPolicy,omitempty"`
	WebSearch         *bool           `json:"webSearch"`
	UserMessageID     string          `json:"userMessageId"`
	Provider          string          `json:"provider"`
	Prompt            string          `json:"prompt"`
	Skill             string          `json:"skill"`
	Context           *string         `json:"context"`
	ReadingLocation   json.RawMessage `json:"readingLocation,omitempty"`
	References        json.RawMessage `json:"references,omitempty"`
	Attachments       []string        `json:"attachments"`
	Libraries         []string        `json:"libraries"`
	DocumentIDs       []string        `json:"documentIds"`
	files             []*multipart.FileHeader
}

func (req chatRequest) message(documentID string, search bool, skill *chatSkill) Message {
	user := Message{ID: req.UserMessageID, DocumentID: documentID, Role: "user", Content: req.Prompt, WebSearch: search, Context: *req.Context, References: req.References, ReadingLocation: req.ReadingLocation, Libraries: req.Libraries, DocumentIDs: req.DocumentIDs}
	if skill != nil {
		user.Skill = skill.name
	}
	return user
}

func (s *Server) chat(w http.ResponseWriter, r *http.Request) {
	var req chatRequest
	defer func() {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
	}()
	if !decodeChatRequest(w, r, &req) {
		return
	}
	if req.ApprovalPolicy != "" {
		if req.ApprovalPolicy != "each" || r.PathValue("session") == "" {
			fail(w, 400, "审批策略需要托管会话且仅支持 each")
			return
		}
		r = r.WithContext(context.WithValue(r.Context(), approvalPolicyKey{}, req.ApprovalPolicy))
	}
	if req.Context == nil {
		fail(w, 400, "缺少 context 字段")
		return
	}
	if !validAgent(req.Provider) {
		fail(w, 400, "未知 AI 服务")
		return
	}
	if req.UserMessageID != "" && !chatMessageIDPattern.MatchString(req.UserMessageID) {
		fail(w, 400, "问题消息编号无效")
		return
	}
	// Bound explicit source attachments independently of the model context window.
	if strings.TrimSpace(req.Prompt) == "" || len(req.Prompt) > 16000 || len(*req.Context) > chatContextBytes {
		fail(w, 400, "问题或上下文长度无效")
		return
	}
	if len(req.files)+len(req.Attachments) > 4 {
		fail(w, 400, "每次最多添加 4 个附件")
		return
	}
	retry := len(req.Attachments) > 0 && strings.HasPrefix(req.Attachments[len(req.Attachments)-1], "local-")
	// Document routes supply a focus for older clients. Global routes never
	// infer it from session origin, history, or the last window to subscribe.
	// The admission-only document task ends when this POST returns. A CLI
	// turn must still be cancellable by its caller, not by that short task.
	parent := chatRunParent(r.Context())
	focus := req.FocusedDocumentID
	if documentID := r.PathValue("id"); documentID != "" {
		if focus != "" && focus != documentID {
			fail(w, 400, "当前文档与请求路径不一致")
			return
		}
		focus = documentID
	}
	d, status, err := s.validateTurnScope(focus, req.Libraries, req.DocumentIDs)
	if err != nil {
		fail(w, status, err.Error())
		return
	}
	if focus == "" {
		if *req.Context != "" || (!retry && len(req.Attachments) != 0) || !sameChatJSON(req.ReadingLocation, nil) || !sameChatJSON(req.References, nil) {
			fail(w, 400, "使用阅读位置、摘录或阅读器附件时请指定当前文档")
			return
		}
	} else {
		if len(req.ReadingLocation) > 0 && (len(req.ReadingLocation) > 16384 || !validLocation(req.ReadingLocation, d.Type)) {
			fail(w, 400, "阅读位置无效")
			return
		}
		ctx, finish, err := s.beginDocumentTask(r.Context(), d.ID)
		if err != nil {
			fail(w, 409, "文档正在删除")
			return
		}
		defer finish()
		r = r.WithContext(ctx)
		if r.PathValue("session") == "" {
			var defaultID string
			if s.Store.DB.QueryRow("SELECT id FROM chat_sessions WHERE document_id=? ORDER BY rowid LIMIT 1", d.ID).Scan(&defaultID) == nil {
				r.SetPathValue("session", defaultID)
				r.SetPathValue("legacy", "true")
			}
		}
	}
	skill, ok := s.resolveRequestedSkill(w, r, req.Skill)
	if !ok {
		return
	}
	if retry {
		s.retryFileChat(parent, w, r, d, req, skill)
		return
	}
	s.chatWithAttachments(parent, w, r, d, req, skill)
}
