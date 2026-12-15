package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"unicode"
)

type researchResults struct {
	Semantic string        `json:"semantic,omitempty"`
	Hits     []researchHit `json:"hits"`
	Waiting  int           `json:"waiting"`
}

func (s *Server) searchResearch(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Query   string `json:"query"`
		Version int    `json:"version"`
	}
	if !decode(w, r, &input) {
		return
	}
	input.Query = strings.TrimSpace(input.Query)
	if input.Query == "" || len(input.Query) > 2000 || strings.ContainsRune(input.Query, 0) {
		fail(w, 400, "请缩短或补充检索内容")
		return
	}
	p, ok := s.getResearch(w, r, input.Version)
	if !ok {
		return
	}
	results, err := s.researchSearch(r.Context(), p.DocumentIDs, input.Query, p.Semantic)
	if err != nil {
		fail(w, 500, "检索原文失败")
		return
	}
	respond(w, 200, results)
}

type researchKey struct{ doc, rev, block string }

func (s *Server) researchSearch(ctx context.Context, ids []string, query string, semantic bool) (researchResults, error) {
	result := researchResults{Hits: []researchHit{}}
	scope := map[string]string{}
	for _, key := range ids {
		rev, err := s.researchRevision(ctx, key)
		if errors.Is(err, sql.ErrNoRows) {
			result.Waiting++
			continue
		}
		if err != nil {
			return result, err
		}
		scope[key] = rev
	}
	if len(scope) == 0 {
		return result, nil
	}
	keys, err := s.researchKeywords(ctx, scope, query)
	if err != nil {
		return result, err
	}
	if semantic {
		vector, pending, e := s.semanticKeys(ctx, scope, query)
		switch {
		case ctx.Err() != nil:
			return result, ctx.Err()
		case e != nil:
			result.Semantic = "unavailable"
			s.diagnosticEvent(slog.LevelWarn, "research.semantic.fallback", "requestId", requestID(ctx), "errorCode", errorKind(e))
		default:
			result.Semantic = "ready"
			if pending {
				result.Semantic = "partial"
			}
			keys = researchFusion(keys, vector)
		}
	}
	keys = keys[:min(12, len(keys))]
	hits := map[researchKey]researchHit{}
	loaded := map[string]bool{}
	for _, k := range keys {
		if loaded[k.doc] {
			continue
		}
		loaded[k.doc] = true
		passages, e := s.researchPassages(ctx, k.doc, k.rev)
		if errors.Is(e, sql.ErrNoRows) {
			continue
		}
		if e != nil {
			return result, e
		}
		for _, key := range keys {
			if key.doc == k.doc {
				if p, ok := passages[key.block]; ok {
					hits[key] = p
				}
			}
		}
	}
	for _, k := range keys {
		if hit, ok := hits[k]; ok {
			result.Hits = append(result.Hits, hit)
		}
	}
	return result, nil
}

func (s *Server) researchKeywords(ctx context.Context, scope map[string]string, query string) ([]researchKey, error) {
	const limit = 48
	terms := strings.Fields(query)
	terms = terms[:min(8, len(terms))]
	quoted := make([]string, len(terms))
	for i, t := range terms {
		quoted[i] = `"` + strings.ReplaceAll(t, `"`, `""`) + `"`
	}
	raw, _ := json.Marshal(scope)
	// Keep the literal fallback for CJK substrings that unicode61 doesn't separate.
	const scoped = ` FROM document_passages_fts f JOIN json_each(?) scope ON scope.key=f.document_id AND scope.value=f.revision `
	rows, err := s.Store.DB.QueryContext(ctx, `SELECT document_id,revision,block_id`+scoped+`WHERE document_passages_fts MATCH ? ORDER BY bm25(document_passages_fts),f.rowid LIMIT ?`, string(raw), strings.Join(quoted, " OR "), limit)
	if err != nil {
		return nil, err
	}
	keys, err := researchRows(rows)
	// A standalone CJK heading can match even when unicode61 misses the same
	// term inside a sentence. Keep ranked hits first and fill the remaining slots.
	cjk := strings.ContainsFunc(query, func(r rune) bool {
		return unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Hangul)
	})
	if err != nil || len(keys) == limit || (len(keys) > 0 && !cjk) {
		return keys, err
	}
	// Match the same OR terms in one pass over the scoped passages. Keep
	// the whole-query fallback for non-CJK searches without any FTS hits.
	if !cjk {
		terms = []string{query}
	}
	rows, err = s.Store.DB.QueryContext(ctx, `SELECT c.document_id,c.revision,json_extract(f.value,'$.blockId')
 FROM json_each(?) j CROSS JOIN document_corpora c ON c.document_id=j.key AND c.revision=j.value
 CROSS JOIN json_each(c.body,'$.passages') f
 WHERE EXISTS (SELECT 1 FROM json_each(?) term
   WHERE instr(lower(json_extract(f.value,'$.text')),lower(term.value))>0)
 LIMIT ?`, string(raw), jsonText(terms), limit)
	if err != nil {
		return nil, err
	}
	literal, err := researchRows(rows)
	if err != nil {
		return nil, err
	}
	for _, key := range literal {
		if !slices.Contains(keys, key) {
			keys = append(keys, key)
			if len(keys) == limit {
				break
			}
		}
	}
	return keys, nil
}
func researchRows(rows *sql.Rows) ([]researchKey, error) {
	defer rows.Close()
	var keys []researchKey
	for rows.Next() {
		var k researchKey
		if err := rows.Scan(&k.doc, &k.rev, &k.block); err != nil {
			return nil, err
		}
		keys = append(keys, k)
	}
	return keys, rows.Err()
}

func (s *Server) researchPassage(ctx context.Context, key, rev, block string) (researchHit, error) {
	hits, err := s.researchPassages(ctx, key, rev)
	if err != nil {
		return researchHit{}, err
	}
	if h, ok := hits[block]; ok {
		return h, nil
	}
	return researchHit{}, sql.ErrNoRows
}
func (s *Server) researchPassages(ctx context.Context, key, rev string) (map[string]researchHit, error) {
	var raw []byte
	err := s.Store.DB.QueryRowContext(ctx, `SELECT c.body FROM document_corpora c JOIN documents d ON d.id=c.document_id WHERE c.document_id=? AND c.revision=? AND d.deleted_at=''`, key, rev).Scan(&raw)
	if err != nil {
		return nil, err
	}
	var c documentCorpus
	if err = json.Unmarshal(raw, &c); err != nil {
		return nil, err
	}

	hits := make(map[string]researchHit, len(c.Passages))
	for _, p := range c.Passages {
		hits[p.ID] = researchHit{key, rev, p.ID, p.Label, p.Text, p.Location}
	}
	return hits, nil
}
