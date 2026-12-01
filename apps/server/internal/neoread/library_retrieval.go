package neoread

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"
	"unicode"
)

type libraryHit struct {
	DocumentID string `json:"documentId"`
	SourceID   string `json:"sourceId"`
	BlockID    string `json:"blockId"`
	Excerpt    string `json:"excerpt"`
}

// The version map binds every FTS hit to the catalog snapshot without a
// variable-length IN list (large libraries can exceed SQLite's binding limit).
const scopedPassages = ` FROM document_passages_fts f JOIN documents d ON d.id=f.document_id AND d.deleted_at=''
 JOIN document_corpora c ON c.document_id=d.id AND c.revision=f.revision
 JOIN json_each(?1) s ON s.key=f.document_id AND s.value->>0=f.revision AND s.value->>1=c.fingerprint `

func (l *libraryCorpus) versions(doc string) map[string][2]string {
	revisions := map[string][2]string{}
	for _, p := range l.papers {
		if p.CorpusReady && (doc == "" || p.ID == doc) && l.notices[p.ID] == "" {
			revisions[p.ID] = [2]string{p.Revision, p.Fingerprint}
		}
	}
	return revisions
}

// This metadata-only check also catches a paper removed between a tool call
// and answer persistence. File fingerprints are checked for actual sources.
func (l *libraryCorpus) checkVersions(ctx context.Context, db interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}, doc string) error {
	snapshot := l.versions(doc)
	rows, err := db.QueryContext(ctx, `SELECT s.key,CASE WHEN d.id IS NULL OR d.deleted_at<>'' THEN 'paper_unavailable' ELSE 'paper_changed' END
 FROM json_each(?) s LEFT JOIN documents d ON d.id=s.key LEFT JOIN document_corpora c ON c.document_id=d.id
 WHERE d.id IS NULL OR d.deleted_at<>'' OR c.revision IS NULL OR c.revision<>s.value->>0 OR c.fingerprint<>s.value->>1`, jsonText(snapshot))
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, code string
		if err = rows.Scan(&id, &code); err != nil {
			return err
		}
		l.notice(ctx, id, code)
	}
	return rows.Err()
}
func (l *libraryCorpus) search(ctx context.Context, query, doc string, limit int) ([]libraryHit, error) {
	return l.searchRanked(ctx, query, doc, limit, false)
}

func (l *libraryCorpus) searchRanked(ctx context.Context, query, doc string, limit int, roundRobin bool) ([]libraryHit, error) {
	db := l.server.Store.DB
	if err := l.checkVersions(ctx, db, doc); err != nil {
		return nil, err
	}
	scope := jsonText(l.versions(doc))
	terms := strings.Fields(query)
	terms = terms[:min(len(terms), 8)]
	quoted := make([]string, len(terms))
	for i, t := range terms {
		quoted[i] = `"` + strings.ReplaceAll(t, `"`, `""`) + `"`
	}
	hits := []libraryHit{}
	seen := map[string]bool{}
	add := func(doc, block, text string) {
		key := doc + "-" + block
		if seen[key] || len(hits) >= limit {
			return
		}
		seen[key] = true
		hits = append(hits, libraryHit{doc, key, key, text})
	}
	collect := func(predicate, rank, arg string) error {
		selectHits := "SELECT f.document_id AS doc,f.block_id AS block,f.content AS excerpt," + rank + " AS score,f.rowid AS ord" + scopedPassages + "WHERE " + predicate
		order := "score,ord"
		if roundRobin {
			selectHits = "SELECT *,row_number() OVER (PARTITION BY doc ORDER BY score,ord) AS round FROM (" + selectHits + ")"
			order = "round,score,ord"
		}
		rows, err := db.QueryContext(ctx, "SELECT doc,block,excerpt FROM ("+selectHits+") ORDER BY "+order+" LIMIT ?3", scope, arg, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var d, b, t string
			if err = rows.Scan(&d, &b, &t); err != nil {
				return err
			}
			add(d, b, t)
		}
		return rows.Err()
	}
	if err := collect("document_passages_fts MATCH ?2", "f.rank", strings.Join(quoted, " OR ")); err != nil {
		return nil, err
	}
	if len(hits) < limit {
		if err := collect("instr(lower(f.content),lower(?2))>0", "0", query); err != nil {
			return nil, err
		}
	}
	nonASCII := strings.IndexFunc(query, func(r rune) bool { return r > unicode.MaxASCII }) >= 0
	if len(hits) < limit || nonASCII {
		translated, err := l.translatedHits(ctx, scope, terms, limit)
		if err != nil {
			return nil, err
		}
		// Reserve room only for additional cross-language matches. Translations
		// of passages already found in the original text must not displace hits.
		translated = slices.DeleteFunc(translated, func(h libraryHit) bool {
			key := h.DocumentID + "-" + h.BlockID
			if seen[key] {
				return true
			}
			seen[key] = true
			return false
		})
		if len(translated) > 0 && nonASCII {
			n := min(len(translated), (limit+1)/2)
			hits = hits[:min(len(hits), limit-n)]
		}
		for _, h := range translated {
			if len(hits) == limit {
				break
			}
			key := h.DocumentID + "-" + h.BlockID
			hits = append(hits, libraryHit{h.DocumentID, key, key, h.Excerpt})
		}
	}
	// General comparison questions often consist only of task instructions.
	// Give tool-less models a bounded sample in document order in that case.
	if roundRobin && len(hits) == 0 {
		if err := collect("?2 IS NOT NULL", "0", ""); err != nil {
			return nil, err
		}
	}
	checked := map[string]bool{}
	hits = slices.DeleteFunc(hits, func(h libraryHit) bool {
		p := l.byID[h.DocumentID]
		if !checked[p.ID] {
			fp, err := l.server.corpusFingerprint(Document{ID: p.ID, Type: p.Type})
			if err != nil || fp != p.Fingerprint {
				l.notice(ctx, p.ID, "paper_changed")
			}
			checked[p.ID] = true
		}
		if l.notices[p.ID] != "" {
			return true
		}
		l.record(p.ID, documentEvidence{SourceID: h.SourceID, BlockID: h.SourceID, Text: h.Excerpt, Revision: p.Revision, Hash: sourceKey(h.Excerpt)})
		return false
	})
	return hits, nil
}

func (l *libraryCorpus) translatedHits(ctx context.Context, scope string, terms []string, limit int) ([]libraryHit, error) {
	// Only completed target sentences are searchable. Bound native-block lookups
	// and take one translation per paper before taking a second from any paper.
	rows, err := l.server.Store.DB.QueryContext(ctx, `SELECT document_id,block_id,source_hash FROM (
 SELECT t.document_id,t.block_id,t.source_hash,row_number() OVER(PARTITION BY t.document_id ORDER BY t.rowid) AS round
 FROM translations t JOIN json_each(?1) s ON s.key=t.document_id
 WHERE t.status='done' AND EXISTS(SELECT 1 FROM json_each(t.body,'$.sentences') j,json_each(?2) q WHERE instr(lower(j.value->>'$.target'),lower(q.value))>0))
 ORDER BY round,document_id LIMIT ?3`, scope, jsonText(terms), limit*2)
	if err != nil {
		return nil, err
	}
	type match struct{ doc, block, hash string }
	matches := []match{}
	for rows.Next() {
		var m match
		if err = rows.Scan(&m.doc, &m.block, &m.hash); err != nil {
			rows.Close()
			return nil, err
		}
		matches = append(matches, m)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	hits := []libraryHit{}
	// Native translation IDs predate revision-scoped corpus IDs. Resolve them
	// against the original block's location and hash, including split paragraphs.
	type origin struct {
		text, bounds string
		page         int
	}
	pdfBlocks := map[string]map[string]origin{}
	for _, m := range matches {
		p := l.byID[m.doc]
		var text string
		err = l.server.Store.DB.QueryRowContext(ctx, "SELECT content FROM document_passages_fts WHERE document_id=? AND revision=? AND block_id=?", p.ID, p.Revision, m.block).Scan(&text)
		if err == nil {
			if translationHash(text) == m.hash {
				hits = append(hits, libraryHit{DocumentID: p.ID, BlockID: m.block, Excerpt: text})
			}
			continue
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		// EPUB native block IDs are already part of the saved locator. Only
		// PDF needs the layout to translate an old block ID into page geometry.
		locKey, locValue, page := "$.location.blockId", m.block, 0
		if p.Type == "pdf" {
			blocks, ok := pdfBlocks[p.ID]
			if !ok {
				blocks = map[string]origin{}
				layout, err := l.server.readLayout(p.ID)
				if err == nil {
					wanted := map[string]bool{}
					for _, match := range matches {
						if match.doc == p.ID {
							wanted[match.block] = true
						}
					}
					for _, b := range layout.Blocks {
						if wanted[b.ID] {
							blocks[b.ID] = origin{translationSource(b), jsonText(b.Bounds), b.Page}
						}
					}
				}
				pdfBlocks[p.ID] = blocks
			}
			b, ok := blocks[m.block]
			if !ok || b.text == "" || translationHash(b.text) != m.hash {
				continue
			}
			locKey, locValue, page = "$.location.rects[0]", b.bounds, b.page
		}
		// JSON1 traverses only the translation-matched paper. No documentCorpus
		// enters the Go cache until read_passage, read_pdf_pages or citation checking.
		found, err := l.server.Store.DB.QueryContext(ctx, `SELECT j.value->>'$.blockId',j.value->>'$.text'
        FROM document_corpora c,json_each(c.body,'$.passages') j WHERE document_id=? AND revision=?
        AND json_extract(j.value,?)=? AND (?=0 OR j.value->>'$.location.page'=?) ORDER BY j.key`, p.ID, p.Revision, locKey, locValue, page, page)
		if err != nil {
			return nil, err
		}
		var parts []libraryHit
		var original strings.Builder
		for found.Next() {
			var id, text string
			if err = found.Scan(&id, &text); err != nil {
				found.Close()
				return nil, err
			}
			original.WriteString(text)
			if len(parts) < limit {
				parts = append(parts, libraryHit{DocumentID: p.ID, BlockID: id, Excerpt: text})
			}
		}
		err = found.Err()
		found.Close()
		if err != nil {
			return nil, err
		}
		if translationHash(original.String()) == m.hash {
			hits = append(hits, parts...)
		}

		if len(hits) >= limit {
			break
		}
	}
	return hits, nil
}
