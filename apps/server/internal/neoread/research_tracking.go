package neoread

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"golang.org/x/text/cases"
	"golang.org/x/text/language"
	"modernc.org/sqlite"
)

func init() {
	// SQLite lower() is ASCII-only. Match the library's withinCategory
	// before applying the scan or discovery limit, including non-ASCII names.
	sqlite.MustRegisterDeterministicScalarFunction("neoread_within_category", 2, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		path, _ := args[0].(string)
		folder, _ := args[1].(string)
		if folder == "" {
			return int64(0), nil
		}
		lower := cases.Lower(language.Und)
		path, folder = lower.String(path), lower.String(folder)
		if path == folder || strings.HasPrefix(path, folder+"/") {
			return int64(1), nil
		}
		return int64(0), nil
	})
}

type researchDiscovery struct {
	ID         string      `json:"id"`
	ProjectID  string      `json:"projectId"`
	QuestionID string      `json:"questionId"`
	Hit        researchHit `json:"hit"`
	CheckedAt  string      `json:"checkedAt"`
}

// Only the worker owns this cursor. The review records, not the cursor, are durable.
type researchCursor struct {
	project, question, created, doc string
}

func (s *Server) researchWorker(ctx context.Context) {
	var cursor researchCursor
	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
			if err := s.scanResearch(ctx, &cursor); err != nil && ctx.Err() == nil {
				s.diagnosticEvent(slog.LevelWarn, "research.scan.failed", "errorCode", errorKind(err))
			}
			timer.Reset(30 * time.Second)
		}
	}
}

// Reconcile at most a few published documents per tick. A late classification,
// a moved document and a restart use the same path as a fresh import.
func (s *Server) scanResearch(ctx context.Context, cursor *researchCursor) error {
	after := *cursor
	*cursor = researchCursor{}
	var enabled int
	if err := s.Store.DB.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM research_projects WHERE json_extract(body,'$.folder') IS NOT NULL)").Scan(&enabled); err != nil || enabled == 0 {
		return err
	}
	projects, err := s.researchProjects(ctx)
	if err != nil {
		return err
	}
	remaining := 12
	for _, p := range projects {
		if p.Folder == "" {
			continue
		}
		ids, _ := json.Marshal(p.DocumentIDs)
		for _, q := range p.Questions {
			if q.Paused {
				continue
			}
			if after.project != "" && (after.project != p.ID || after.question != q.ID) {
				continue
			}
			hash := questionHash(q)
			rows, err := s.Store.DB.QueryContext(ctx, `SELECT d.id,c.revision,d.created_at FROM documents d JOIN document_corpora c ON c.document_id=d.id
 WHERE d.deleted_at='' AND d.library='papers' AND EXISTS(SELECT 1 FROM json_each(d.folders) WHERE neoread_within_category(value,?))
 AND d.id NOT IN (SELECT value FROM json_each(?))
 AND NOT EXISTS(SELECT 1 FROM research_reviews v WHERE v.project_id=? AND v.question_id=? AND v.document_id=d.id AND v.revision=c.revision AND v.question_hash=?)
 AND (?='' OR (d.created_at,d.id)<(?,?))
 ORDER BY d.created_at DESC,d.id DESC LIMIT ?`, p.Folder, string(ids), p.ID, q.ID, hash, after.doc, after.created, after.doc, remaining)
			after = researchCursor{}
			if err != nil {
				return err
			}
			type candidate struct{ id, revision, created string }
			var docs []candidate
			for rows.Next() {
				var doc candidate
				if err = rows.Scan(&doc.id, &doc.revision, &doc.created); err != nil {
					rows.Close()
					return err
				}
				docs = append(docs, doc)
			}
			rows.Close()
			if err = rows.Err(); err != nil {
				return err
			}
			for _, doc := range docs {
				key, rev := doc.id, doc.revision
				current, e := s.researchRevision(ctx, key)
				if errors.Is(e, sql.ErrNoRows) || e == nil && current != rev {
					continue
				}
				if e != nil {
					return e
				}
				hit, e := s.matchResearch(ctx, key, rev, q)
				if errors.Is(e, sql.ErrNoRows) {
					continue
				}
				if e != nil {
					return e
				}
				// Guard against edits while the corpus was being read. Empty hits mark
				// already checked documents, including ones dismissed by the user.
				_, err = s.Store.DB.ExecContext(ctx, `INSERT INTO research_reviews
 SELECT ?,id,?,?,?,?,?,? FROM research_projects WHERE id=? AND version=?
 ON CONFLICT(project_id,question_id,document_id) DO UPDATE SET id=excluded.id,question_hash=excluded.question_hash,revision=excluded.revision,hit=excluded.hit,checked_at=excluded.checked_at
 WHERE question_hash<>excluded.question_hash OR revision<>excluded.revision`, id(), q.ID, hash, key, rev, hit, now(), p.ID, p.Version)
				if err != nil {
					return err
				}
			}
			// Charge skipped corpora against the same I/O budget. Resume past
			// them next tick and revisit them when the scan wraps around.
			remaining -= len(docs)
			if remaining == 0 {
				last := docs[len(docs)-1]
				*cursor = researchCursor{p.ID, q.ID, last.created, last.id}
				return nil
			}
		}
	}
	return nil
}
func questionHash(q researchQuestion) string { return sourceKey(q.Text + "\x00" + q.Terms) }

// Background watches only use explicit literal phrases. No embedding process
// or remote model is started because a paper arrived.
func (s *Server) matchResearch(ctx context.Context, key, rev string, q researchQuestion) (string, error) {
	text := strings.TrimSpace(q.Terms)
	if text == "" {
		text = strings.TrimRight(strings.TrimSpace(q.Text), "。?？")
	}
	terms := strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return r == ',' || r == '，' || r == '\n' })
	var raw []byte
	if err := s.Store.DB.QueryRowContext(ctx, "SELECT body FROM document_corpora WHERE document_id=? AND revision=?", key, rev).Scan(&raw); err != nil {
		return "", err
	}
	var c documentCorpus
	if err := json.Unmarshal(raw, &c); err != nil {
		return "", err
	}
	best := 0
	var hit researchHit
	for _, p := range c.Passages {
		lower := strings.ToLower(p.Text)
		score := 0
		for _, term := range terms {
			if word := strings.TrimSpace(term); word != "" && strings.Contains(lower, word) {
				score++
			}
		}
		if score > best {
			best = score
			hit = researchHit{key, rev, p.ID, p.Label, p.Text, p.Location}
		}
		if best == len(terms) {
			break
		}
	}
	if best == 0 {
		return "", nil
	}
	body, err := json.Marshal(hit)
	return string(body), err
}

func (s *Server) listDiscoveries(w http.ResponseWriter, r *http.Request) {
	items, err := s.discoveries(r.Context(), r.URL.Query().Get("project"))
	if err != nil {
		fail(w, 500, "读取新证据失败")
		return
	}
	respond(w, 200, items)
}

func (s *Server) discoveries(ctx context.Context, project string) ([]researchDiscovery, error) {
	rows, err := s.Store.DB.QueryContext(ctx, `SELECT v.id,v.project_id,v.question_id,v.hit,v.checked_at,v.question_hash,q.value,d.id,d.type,c.fingerprint
 FROM research_reviews v JOIN documents d ON d.id=v.document_id
 JOIN document_corpora c ON c.document_id=d.id AND c.revision=v.revision
 JOIN research_projects p ON p.id=v.project_id JOIN json_each(p.body,'$.questions') q ON json_extract(q.value,'$.id')=v.question_id
 WHERE (?='' OR v.project_id=?) AND v.hit<>'' AND d.deleted_at='' AND d.library='papers' AND EXISTS(SELECT 1 FROM json_each(d.folders) WHERE neoread_within_category(value,json_extract(p.body,'$.folder')))
 ORDER BY v.checked_at DESC,v.id DESC`, project, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []researchDiscovery{}
	// The store has one connection. Read the fingerprint inputs in the join
	// and check each document only once, even if several questions matched.
	current := make(map[string]bool)
	for rows.Next() {
		var item researchDiscovery
		var doc Document
		var hit, question []byte
		var hash, published string
		if err = rows.Scan(&item.ID, &item.ProjectID, &item.QuestionID, &hit, &item.CheckedAt, &hash, &question, &doc.ID, &doc.Type, &published); err != nil {
			return nil, err
		}
		var q researchQuestion
		if err = json.Unmarshal(question, &q); err != nil {
			return nil, err
		}
		if q.Paused || questionHash(q) != hash {
			continue
		}
		if _, checked := current[doc.ID]; !checked {
			fingerprint, err := s.corpusFingerprint(doc)
			current[doc.ID] = err == nil && fingerprint == published
		}
		if !current[doc.ID] {
			continue
		}
		if err = json.Unmarshal(hit, &item.Hit); err != nil {
			return nil, err
		}
		out = append(out, item)
		if len(out) >= 50 {
			break
		}
	}
	return out, rows.Err()
}
func (s *Server) dismissDiscovery(w http.ResponseWriter, r *http.Request) {
	res, err := s.Store.DB.ExecContext(r.Context(), "UPDATE research_reviews SET hit='' WHERE id=?", r.PathValue("discovery"))
	if researchChanged(w, res, err) {
		w.WriteHeader(204)
	}
}
