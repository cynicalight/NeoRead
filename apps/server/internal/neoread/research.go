package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
)

type researchProject struct {
	Folder      string             `json:"folder,omitempty"`
	ID          string             `json:"id"`
	Version     int                `json:"version"`
	Name        string             `json:"name"`
	Semantic    bool               `json:"semantic"`
	Criteria    string             `json:"criteria"`
	DocumentIDs []string           `json:"documentIds"`
	Questions   []researchQuestion `json:"questions"`
	Memories    []researchMemory   `json:"memories"`
}
type researchQuestion struct {
	Terms  string `json:"terms,omitempty"`
	ID     string `json:"id"`
	Text   string `json:"text"`
	Paused bool   `json:"paused"`
}
type researchRevision struct {
	Text       string       `json:"text"`
	Kind       string       `json:"kind"`
	Source     *researchHit `json:"source,omitempty"`
	ReplacedAt string       `json:"replacedAt"`
	Reason     string       `json:"reason,omitempty"`
}
type researchMemory struct {
	History []researchRevision `json:"history,omitempty"`
	Reason  string             `json:"reason,omitempty"`
	ID      string             `json:"id"`
	Kind    string             `json:"kind"`
	Text    string             `json:"text"`
	Source  *researchHit       `json:"source,omitempty"`
}
type researchHit struct {
	DocumentID string          `json:"documentId"`
	Revision   string          `json:"revision"`
	BlockID    string          `json:"blockId"`
	Label      string          `json:"label"`
	Text       string          `json:"text"`
	Location   json.RawMessage `json:"location"`
}

func (s *Server) researchProjects(ctx context.Context) ([]researchProject, error) {
	rows, err := s.Store.DB.QueryContext(ctx, "SELECT body FROM research_projects ORDER BY updated_at DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	projects := []researchProject{}
	for rows.Next() {
		var body []byte
		var p researchProject
		if err = rows.Scan(&body); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(body, &p); err != nil {
			return nil, err
		}
		projects = append(projects, p)
	}
	return projects, rows.Err()
}

func (s *Server) listResearch(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	projects, err := s.researchProjects(ctx)
	if err != nil {
		fail(w, 500, "读取研究项目失败")
		return
	}
	revisions := map[string]string{}
	for _, p := range projects {
		for _, key := range p.DocumentIDs {
			if _, ok := revisions[key]; ok {
				continue
			}
			rev, e := s.researchRevision(ctx, key)
			if e != nil && !errors.Is(e, sql.ErrNoRows) {
				fail(w, 500, "读取原文版本失败")
				return
			}
			revisions[key] = rev
		}
	}
	respond(w, 200, map[string]any{"projects": projects, "revisions": revisions, "modelReady": s.researchModelReady()})
}

// Only published, current corpora are eligible. Never parse a PDF on the request thread.
func (s *Server) researchRevision(ctx context.Context, key string) (string, error) {
	d, err := s.Store.Document(key)
	if err != nil {
		return "", err
	}
	if d.DeletedAt != "" {
		return "", sql.ErrNoRows
	}
	fingerprint, err := s.corpusFingerprint(d)
	if err != nil {
		return "", sql.ErrNoRows
	}
	var revision string
	err = s.Store.DB.QueryRowContext(ctx, "SELECT revision FROM document_corpora WHERE document_id=? AND fingerprint=?", key, fingerprint).Scan(&revision)
	return revision, err
}

func (s *Server) getResearch(w http.ResponseWriter, r *http.Request, version int) (researchProject, bool) {
	var p researchProject
	var body []byte
	err := s.Store.DB.QueryRowContext(r.Context(), "SELECT body FROM research_projects WHERE id=?", r.PathValue("project")).Scan(&body)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		fail(w, 404, "研究项目已删除")
	case err != nil || json.Unmarshal(body, &p) != nil:
		fail(w, 500, "读取研究项目失败")
	case p.Version != version:
		fail(w, 409, "项目已有新修改，请刷新后重试")
	default:
		return p, true
	}
	return p, false
}

func (s *Server) validateResearchSource(w http.ResponseWriter, r *http.Request, src *researchHit) (researchHit, bool) {
	ctx := r.Context()
	reason := "revision_read"
	rev, err := s.researchRevision(ctx, src.DocumentID)
	if err == nil && rev == src.Revision {
		var hit researchHit
		hit, err = s.researchPassage(ctx, src.DocumentID, rev, src.BlockID)
		if err == nil {
			return hit, true
		}
		reason = "passage_read"
		var syntax *json.SyntaxError
		var shape *json.UnmarshalTypeError
		if errors.As(err, &syntax) || errors.As(err, &shape) {
			reason = "passage_decode"
		}
	}
	if err == nil || errors.Is(err, sql.ErrNoRows) {
		s.diagnosticEvent(slog.LevelInfo, "research.source.validation", "requestId", requestID(ctx), "errorCode", "source_stale")
		fail(w, http.StatusConflict, "原文已变更，请重新检索")
	} else {
		s.diagnosticEvent(slog.LevelError, "research.source.validation", "requestId", requestID(ctx), "errorCode", reason)
		fail(w, http.StatusInternalServerError, "读取原文失败，请稍后重试")
	}
	return researchHit{}, false
}

func (s *Server) saveResearch(w http.ResponseWriter, r *http.Request) {
	var p, old researchProject
	if !decode(w, r, &p) {
		return
	}
	creating := r.Method == "POST"
	if creating {
		p.ID = id()
		p.Version = 0
	} else {
		var ok bool
		old, ok = s.getResearch(w, r, p.Version)
		if !ok {
			return
		}
		p.ID = old.ID
	}
	p.Name = strings.TrimSpace(p.Name)
	if p.Folder != "" && !validImportFolder(p.Folder) {
		fail(w, 400, "监听分类无效")
		return
	}
	if p.Name == "" || len(p.Name) > 512 || p.DocumentIDs == nil || len(p.DocumentIDs) > 32 || p.Memories == nil || p.Questions == nil {
		fail(w, 400, "请填写项目名，最多选择 32 份资料")
		return
	}
	for i, key := range p.DocumentIDs {
		if key == "" || slices.Contains(p.DocumentIDs[:i], key) || (!slices.Contains(old.DocumentIDs, key) && s.validateWorkbenchScope(nil, []string{key}) != nil) {
			fail(w, 400, "所选资料重复或已不可用")
			return
		}
	}
	seen := map[string]bool{}
	for _, q := range p.Questions {
		if q.ID == "" || seen[q.ID] || strings.TrimSpace(q.Text) == "" || len(q.Text) > 2000 || len(q.Terms) > 512 || strings.ContainsRune(q.Terms, 0) {
			fail(w, 400, "请检查研究问题")
			return
		}
		seen[q.ID] = true
	}
	for i, m := range p.Memories {
		if m.ID == "" || seen[m.ID] || strings.TrimSpace(m.Text) == "" || !(m.Kind == "hypothesis" || m.Kind == "rule" || m.Kind == "finding" && m.Source != nil) {
			fail(w, 400, "请检查项目记忆和出处")
			return
		}
		seen[m.ID] = true
		next := &p.Memories[i]
		next.History = nil
		var prev *researchMemory
		for j := range old.Memories {
			if old.Memories[j].ID == m.ID {
				prev = &old.Memories[j]
				break
			}
		}
		// A historical source survives removal or re-parsing. Canonicalize
		// new excerpts from the corpus, never from client-supplied text.
		if src := m.Source; src != nil {
			if prev != nil && prev.Source != nil && prev.Source.DocumentID == src.DocumentID && prev.Source.Revision == src.Revision && prev.Source.BlockID == src.BlockID {
				next.Source = prev.Source
			} else {
				if !slices.Contains(p.DocumentIDs, src.DocumentID) {
					fail(w, 400, "出处不在项目范围内")
					return
				}
				hit, ok := s.validateResearchSource(w, r, src)
				if !ok {
					return
				}
				next.Source = &hit
			}
		}
		if prev != nil {
			next.History = prev.History
			if prev.Text != next.Text || prev.Kind != next.Kind || prev.Source != next.Source {
				next.History = append(next.History, researchRevision{prev.Text, prev.Kind, prev.Source, now(), next.Reason})
			}
		}
		next.Reason = ""
	}
	p.Version++
	data, err := json.Marshal(p)
	if err != nil || len(data) > 900*1024 {
		fail(w, 400, "项目内容过多，请精简后保存")
		return
	}
	db := s.Store.DB
	if creating {
		if _, err = db.ExecContext(r.Context(), "INSERT INTO research_projects VALUES(?,?,?,?)", p.ID, p.Version, string(data), now()); err != nil {
			fail(w, 500, "创建项目失败")
			return
		}
		respond(w, 201, p)
		return
	}
	res, err := db.ExecContext(r.Context(), "UPDATE research_projects SET version=?,body=?,updated_at=? WHERE id=? AND version=?", p.Version, string(data), now(), p.ID, old.Version)
	if researchChanged(w, res, err) {
		respond(w, 200, p)
	}
}

func researchChanged(w http.ResponseWriter, res sql.Result, err error) bool {
	if err != nil {
		fail(w, 500, "保存研究项目失败")
		return false
	}
	if n, e := res.RowsAffected(); e != nil || n != 1 {
		fail(w, 409, "项目已有新修改，请刷新后重试")
		return false
	}
	return true
}

func (s *Server) deleteResearch(w http.ResponseWriter, r *http.Request) {
	version, _ := strconv.Atoi(r.URL.Query().Get("version"))
	res, err := s.Store.DB.ExecContext(r.Context(), "DELETE FROM research_projects WHERE id=? AND version=?", r.PathValue("project"), version)
	if researchChanged(w, res, err) {
		w.WriteHeader(204)
	}
}
