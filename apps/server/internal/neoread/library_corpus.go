package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"strconv"
	"strings"
	"sync"
)

type LibraryChatScope struct {
	Mode            string   `json:"mode"`
	DocumentIDs     []string `json:"documentIds,omitempty"`
	Folder          string   `json:"folder,omitempty"`
	Tags            []string `json:"tags,omitempty"`
	SmartCategoryID string   `json:"smartCategoryId,omitempty"`
	Label           string   `json:"label,omitempty"`
}

type libraryPaperMetadata struct {
	ID                string   `json:"documentId"`
	Title             string   `json:"title"`
	TranslatedTitle   string   `json:"translatedTitle"`
	Author            string   `json:"author"`
	Year              string   `json:"year"`
	Venue             string   `json:"venue"`
	Tags              []string `json:"tags"`
	Folders           []string `json:"folders"`
	ReadingStatus     string   `json:"readingStatus"`
	Remark            string   `json:"remark"`
	OverviewAvailable bool     `json:"overviewAvailable"`
}

type libraryPaper struct {
	libraryPaperMetadata
	Type        string `json:"type"`
	CorpusReady bool   `json:"corpusReady"`
	Revision    string `json:"corpusRevision"`
	Fingerprint string `json:"fingerprint"`
}

type libraryNotice struct {
	DocumentID string `json:"documentId"`
	Code       string `json:"code"`
}

type libraryEvidence struct {
	documentEvidence
	DocumentID  string `json:"documentId"`
	Fingerprint string `json:"fingerprint"`
	Kind        string `json:"kind"`
}

// Catalog and scope are immutable for a turn. The mutex serializes lazy loads,
// evidence delivery and checkpoint snapshots for this run only.
type libraryCorpus struct {
	server          *Server
	scope           LibraryChatScope
	scopeKey        string
	papers          []libraryPaper
	byID            map[string]libraryPaper
	mu              sync.Mutex
	cache           map[string]*documentCorpus
	notices         map[string]string
	evidence        map[string]libraryEvidence
	deliveredInTurn map[string]bool
	run             *chatRun
	attempt         string
}

func (s *Server) newLibraryCorpus(ctx context.Context, scope LibraryChatScope, mentions []ChatMention) (*libraryCorpus, error) {
	l := &libraryCorpus{server: s, scope: scope, papers: []libraryPaper{}, byID: map[string]libraryPaper{}, cache: map[string]*documentCorpus{}, notices: map[string]string{}, evidence: map[string]libraryEvidence{}, deliveredInTurn: map[string]bool{}}
	// Smart categories use the same tag intersection as the paper sidebar.
	smart := map[string][]string{}
	addSmart := func(key string) {
		if key != "" {
			if _, ok := smart[key]; !ok {
				smart[key], _ = s.importCategoryTags("papers", "", key)
			}
		}
	}
	addSmart(scope.SmartCategoryID)
	included := map[string]bool{}
	for _, id := range scope.DocumentIDs {
		included[id] = true
	}
	for _, m := range mentions {
		if m.Kind == "smart_category" {
			addSmart(mentionKey(m))
		}
	}
	rows, err := s.Store.DB.QueryContext(ctx, "SELECT "+libraryMetadataColumns+",d.type,coalesce(c.revision,''),coalesce(c.fingerprint,'')"+libraryMetadataFrom+libraryMetadataOrder, overviewVersion)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var p libraryPaper
		if err = p.scan(rows, &p.Type, &p.Revision, &p.Fingerprint); err != nil {
			return nil, err
		}
		if !included[p.ID] && !p.inScope(scope, mentions, smart) {
			continue
		}
		p.CorpusReady = p.Revision != "" && p.Fingerprint != ""
		l.papers = append(l.papers, p)
		l.byID[p.ID] = p
		if !p.CorpusReady {
			l.notices[p.ID] = "paper_unavailable"
		}
	}
	return l, rows.Err()
}

const liveLibraryPapers = "d.deleted_at='' AND d.library='papers' AND d.type IN ('pdf','epub')"
const libraryMetadataColumns = `d.id,d.title,coalesce(d.metadata->>'$.translatedTitle',''),d.author,
 substr(coalesce(d.metadata->>'$.date',''),1,4),coalesce(d.metadata->>'$.venue',''),d.tags,d.folders,d.reading_status,
 coalesce(d.metadata->>'$.remark',''),EXISTS(SELECT 1 FROM document_overviews o WHERE o.document_id=d.id
 AND o.body->>'$.corpusRevision'=c.revision AND o.body->>'$.compilerVersion'=? AND o.body->>'$.status' IN ('partial','complete') AND json_type(o.body,'$.content')='object')`
const libraryMetadataFrom = " FROM documents d LEFT JOIN document_corpora c ON c.document_id=d.id WHERE " + liveLibraryPapers
const libraryMetadataOrder = " ORDER BY d.title COLLATE NOCASE,d.id"

func (p *libraryPaperMetadata) scan(row rowScanner, extra ...any) error {
	var tags, folders []byte
	fields := []any{&p.ID, &p.Title, &p.TranslatedTitle, &p.Author, &p.Year, &p.Venue, &tags, &folders, &p.ReadingStatus, &p.Remark, &p.OverviewAvailable}
	if err := row.Scan(append(fields, extra...)...); err != nil {
		return err
	}
	if err := json.Unmarshal(tags, &p.Tags); err != nil {
		return err
	}
	return json.Unmarshal(folders, &p.Folders)
}

func (l *libraryCorpus) containsDocument(id string) bool {
	_, ok := l.byID[id]
	return ok
}

func mentionKey(m ChatMention) string {
	if (m.Kind == "document" || m.Kind == "smart_category") && m.ID != "" {
		return m.ID
	}
	if m.Value != "" {
		return m.Value
	}
	if m.ID != "" {
		return m.ID
	}
	return m.Label
}

func (p libraryPaper) inScope(s LibraryChatScope, mentions []ChatMention, smart map[string][]string) bool {
	hasTags := func(tags []string) bool { return matchLibraryTags(p.Tags, tags, false) }
	folder := func(name string) bool { return inLibraryFolder(p.Folders, name, true) }
	category := func(key string) bool { return len(smart[key]) > 0 && hasTags(smart[key]) }
	if s.Mode == "all" {
		return true
	}
	if s.Mode == "filtered" && (s.Folder == "" || folder(s.Folder)) && hasTags(s.Tags) && (s.SmartCategoryID == "" || category(s.SmartCategoryID)) {
		return true
	}
	for _, m := range mentions {
		k := mentionKey(m)
		switch m.Kind {
		case "document":
			if p.ID == k {
				return true
			}
		case "folder":
			if folder(k) {
				return true
			}
		case "tag":
			if hasTags([]string{k}) {
				return true
			}
		case "smart_category":
			if category(k) {
				return true
			}
		}
	}
	return false
}

func (l *libraryCorpus) notice(ctx context.Context, doc, code string) libraryNotice {
	if _, ok := l.byID[doc]; ok && l.notices[doc] != code {
		l.notices[doc] = code
		l.server.diagnosticEvent(slog.LevelInfo, "library_chat.paper_skipped", "requestId", requestID(ctx), "documentId", doc, "reasonCode", code)
	}
	return libraryNotice{doc, code}
}

// Called under mu. Recheck even on cache hits; one stale paper cannot poison
// the rest of the run. Never rebuild a newer revision into this snapshot.
func (l *libraryCorpus) load(ctx context.Context, doc string) (*documentCorpus, *libraryNotice, error) {
	p, ok := l.byID[doc]
	reject := func(code string) (*documentCorpus, *libraryNotice, error) {
		n := l.notice(ctx, doc, code)
		return nil, &n, nil
	}
	if code := l.notices[doc]; code != "" {
		return reject(code)
	}
	if !ok || !p.CorpusReady {
		return reject("paper_unavailable")
	}
	var rev, fp string
	err := l.server.Store.DB.QueryRowContext(ctx, `SELECT coalesce(c.revision,''),coalesce(c.fingerprint,'') FROM documents d LEFT JOIN document_corpora c ON c.document_id=d.id WHERE d.id=? AND `+liveLibraryPapers, doc).Scan(&rev, &fp)
	if errors.Is(err, sql.ErrNoRows) {
		return reject("paper_unavailable")
	}
	if err != nil {
		return nil, nil, err
	}
	if rev != p.Revision || fp != p.Fingerprint {
		return reject("paper_changed")
	}
	actual, err := l.server.corpusFingerprint(Document{ID: doc, Type: p.Type})
	if err != nil || actual != fp {
		return reject("paper_changed")
	}
	if c := l.cache[doc]; c != nil {
		return c, nil, nil
	}
	var body string
	err = l.server.Store.DB.QueryRowContext(ctx, "SELECT body FROM document_corpora WHERE document_id=? AND revision=? AND fingerprint=?", doc, rev, fp).Scan(&body)
	if errors.Is(err, sql.ErrNoRows) {
		return reject("paper_changed")
	}
	if err != nil {
		return nil, nil, err
	}
	c := &documentCorpus{DocumentID: doc, Fingerprint: fp}
	if json.Unmarshal([]byte(body), c) != nil || c.Revision != rev {
		return reject("paper_unavailable")
	}
	l.cache[doc] = c
	return c, nil, nil
}

func libraryTool(name, description, schema string, vision bool) agentToolSpec {
	return agentToolSpec{Name: name, Description: description, Schema: json.RawMessage(schema), Group: toolGroupReading, SideEffectFree: true, SupportsDocumentID: true, requiresVision: vision,
		execute: func(ctx context.Context, r agentToolContext, args json.RawMessage) (json.RawMessage, error) {
			return r.chat.Library.call(ctx, name, args)
		}}
}

var libraryReadingTools = agentToolRegistry{
	libraryTool("get_outline", "List the scoped paper catalog, or read one paper's compiled overview and section outline. Use nextCursor to continue.", `{"type":"object","properties":{"documentId":{"type":"string"},"cursor":{"type":"string"}},"additionalProperties":false}`, false),
	libraryTool("search_document", "Search original passages and completed translations. Cite the original excerpt using its exact [sourceId].", `{"type":"object","properties":{"query":{"type":"string","minLength":1,"maxLength":512},"documentId":{"type":"string"},"limit":{"type":"integer","minimum":1,"maximum":40}},"required":["query"],"additionalProperties":false}`, false),
	libraryTool("read_passage", "Read original passages by a composite blockId or a documentId and one selector. Use nextCursor to continue.", `{"type":"object","properties":{"documentId":{"type":"string"},"blockId":{"type":"string"},"sectionId":{"type":"string"},"fromPage":{"type":"integer","minimum":1},"toPage":{"type":"integer","minimum":1},"full":{"type":"boolean"},"cursor":{"type":"string"}},"additionalProperties":false}`, false),
	libraryTool("read_pdf_pages", "View original PDF page images for one scoped paper. Cite the returned composite sourceId.", `{"type":"object","properties":{"documentId":{"type":"string"},"pages":{"type":"array","items":{"type":"integer","minimum":1},"minItems":1,"maxItems":8}},"required":["documentId","pages"],"additionalProperties":false}`, true),
}

func (l *libraryCorpus) call(ctx context.Context, tool string, args json.RawMessage) (json.RawMessage, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.run != nil {
		if err := l.run.send("activity", map[string]string{"phase": "reading", "tool": tool, "message": "正在核对书库资料"}); err != nil {
			return nil, err
		}
	}
	result, err := l.toolResult(ctx, tool, args)
	if errors.Is(err, errInvalidReadingArguments) {
		return json.RawMessage(`{"error":"invalid_arguments"}`), nil
	}
	if err != nil {
		return nil, err
	}
	return json.Marshal(result)
}

func (l *libraryCorpus) toolResult(ctx context.Context, tool string, args json.RawMessage) (any, error) {
	var doc, cursor string
	var q documentReadRequest
	var pages []int
	switch tool {
	case "get_outline":
		var a struct {
			DocumentID string `json:"documentId"`
			Cursor     string `json:"cursor"`
		}
		if strictToolArguments(args, &a) != nil {
			return nil, errInvalidReadingArguments
		}
		doc, cursor = a.DocumentID, a.Cursor
		if doc == "" {
			start, end, err := libraryCorpusPage(cursor, len(l.papers))
			if err != nil {
				return nil, err
			}
			if err := l.checkVersions(ctx, l.server.Store.DB, ""); err != nil {
				return nil, err
			}
			page := slices.Clone(l.papers[start:end])
			notices := []libraryNotice{}
			for i := range page {
				if code := l.notices[page[i].ID]; code != "" {
					page[i].CorpusReady = false
					page[i].OverviewAvailable = false
					notices = append(notices, libraryNotice{page[i].ID, code})
				}
			}
			result := paginated(page, end, len(l.papers))
			result["notices"] = notices
			return result, nil
		}
	case "search_document":
		var a struct {
			DocumentID string `json:"documentId"`
			Query      string `json:"query"`
			Limit      int    `json:"limit"`
		}
		if strictToolArguments(args, &a) != nil || strings.TrimSpace(a.Query) == "" || len(a.Query) > 512 || a.Limit < 0 || a.Limit > 40 {
			return nil, errInvalidReadingArguments
		}
		if a.Limit == 0 {
			a.Limit = 12
		}
		hits, err := l.search(ctx, a.Query, a.DocumentID, a.Limit)
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": hits, "notices": l.noticeList(a.DocumentID)}, nil
	case "read_passage":
		var a struct {
			DocumentID string `json:"documentId"`
			documentReadRequest
		}
		if strictToolArguments(args, &a) != nil {
			return nil, errInvalidReadingArguments
		}
		doc, q = a.DocumentID, a.documentReadRequest
		if doc == "" {
			source := q.Block
			if source == "" {
				source = q.Cursor
			}
			for _, p := range l.papers {
				if strings.HasPrefix(source, p.ID+"-") && len(p.ID) > len(doc) {
					doc = p.ID
				}
			}
		}
		q.Block = strings.TrimPrefix(q.Block, doc+"-")
		q.Cursor = strings.TrimPrefix(q.Cursor, doc+"-")
	case "read_pdf_pages":
		var a struct {
			DocumentID string `json:"documentId"`
			Pages      []int  `json:"pages"`
		}
		if strictToolArguments(args, &a) != nil || len(a.Pages) == 0 || len(a.Pages) > 8 {
			return nil, errInvalidReadingArguments
		}
		doc, pages = a.DocumentID, a.Pages
	default:
		return nil, errInvalidReadingArguments
	}
	c, n, err := l.load(ctx, doc)
	if err != nil || n != nil {
		return n, err
	}
	switch tool {
	case "get_outline":
		seen := map[string]bool{}
		sections := []map[string]any{}
		for _, p := range c.Passages {
			if !seen[p.Section] {
				sections = append(sections, map[string]any{"sectionId": p.Section, "title": p.Label, "firstBlockId": doc + "-" + p.ID})
				seen[p.Section] = true
			}
		}
		start, end, err := libraryCorpusPage(cursor, len(sections))
		if err != nil {
			return nil, err
		}
		result := paginated(sections[start:end], end, len(sections))
		if start == 0 && l.byID[doc].OverviewAvailable {
			o, err := l.server.currentOverview(ctx, c)
			if err != nil {
				return nil, err
			}
			if o != nil {
				for _, points := range [][]overviewPoint{o.Content.Findings, o.Content.Limitations} {
					for _, point := range points {
						for i, block := range point.BlockIDs {
							point.BlockIDs[i] = doc + "-" + block
						}
					}
				}
				result["overview"] = o.Content
			}
		}
		return result, nil
	case "read_pdf_pages":
		if l.byID[doc].Type != "pdf" {
			return map[string]string{"error": "pdf_only"}, nil
		}
		for _, page := range pages {
			if page < 1 || page > c.Coverage.TotalUnits {
				return nil, errInvalidReadingArguments
			}
		}
		pageCtx, finish, err := l.server.beginDocumentTask(ctx, doc)
		if err != nil {
			return l.notice(ctx, doc, "paper_unavailable"), nil
		}
		defer finish()
		images, err := l.server.renderDocumentPages(pageCtx, c, pages)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return l.notice(ctx, doc, "paper_unavailable"), nil
		}
		for i := range images {
			images[i].SourceID = fmt.Sprintf("%s-page-image-%d", doc, images[i].Page)
			ev := pageEvidence(images[i])
			ev.BlockID = ev.SourceID
			l.record(doc, ev)
		}
		return map[string]any{"pageImages": images, "documentId": doc}, nil
	default:
		indices, ok := documentReadIndices(c, q)
		if !ok {
			return nil, errInvalidReadingArguments
		}
		items := []map[string]any{}
		result := map[string]any{}
		if len(indices) > 16 {
			result["nextCursor"] = doc + "-" + c.Passages[indices[16]].ID
			indices = indices[:16]
		}
		for _, i := range indices {
			p := c.Passages[i]
			key := doc + "-" + p.ID
			ev := documentEvidence{SourceID: key, BlockID: key, Text: p.Text, Location: p.Location, Precision: p.Precision, Revision: c.Revision, Hash: sourceKey(p.Text)}
			item := map[string]any{"sourceId": key, "blockId": key, "documentId": doc, "location": p.Location}
			if l.deliveredInTurn[key] {
				item["alreadyRead"] = true
			} else {
				item["text"] = p.Text
				if l.run != nil {
					l.run.publishReadSources(l.attempt, []chatReadSourceProof{l.readProof(doc, ev)})
				}
				l.deliveredInTurn[key] = true
			}
			l.record(doc, ev)
			items = append(items, item)
		}
		result["items"] = items
		return result, nil
	}
}

func libraryCorpusPage(cursor string, n int) (int, int, error) {
	start := 0
	if cursor != "" {
		v, err := strconv.Atoi(cursor)
		if err != nil || v < 0 || v >= n {
			return 0, 0, errInvalidReadingArguments
		}
		start = v
	}
	return start, min(start+32, n), nil
}
func paginated(items any, end, total int) map[string]any {
	r := map[string]any{"items": items, "total": total}
	if end < total {
		r["nextCursor"] = strconv.Itoa(end)
	}
	return r
}
func (l *libraryCorpus) noticeList(doc string) []libraryNotice {
	out := []libraryNotice{}
	for _, id := range slices.Sorted(maps.Keys(l.notices)) {
		if doc == "" || doc == id {
			out = append(out, libraryNotice{id, l.notices[id]})
		}
	}
	if doc != "" {
		if _, ok := l.byID[doc]; !ok && l.notices[doc] == "" {
			out = append(out, libraryNotice{doc, "paper_unavailable"})
		}
	}
	return out
}
func (l *libraryCorpus) record(doc string, ev documentEvidence) {
	l.evidence[ev.SourceID] = libraryEvidence{ev, doc, l.byID[doc].Fingerprint, "section"}
}

// Search hits initially carry text and a hash. Take the locator only from the
// current original passage once its identity and verbatim text both match.
func (ev libraryEvidence) verifiedPassage(c *documentCorpus) (documentPassage, bool) {
	if ev.PageImage != nil || ev.DocumentID != c.DocumentID || ev.Revision != c.Revision || ev.Fingerprint != c.Fingerprint {
		return documentPassage{}, false
	}
	for _, p := range c.Passages {
		if ev.SourceID == ev.DocumentID+"-"+p.ID && p.Text == ev.Text && sourceKey(p.Text) == ev.Hash {
			return p, true
		}
	}
	return documentPassage{}, false
}

func (l *libraryCorpus) verifiedReferences(ctx context.Context, text string) ([]libraryEvidence, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	refs := []libraryEvidence{}
	seen := map[string]bool{}
	sources, err := documentCitationSources(text)
	if err != nil {
		return nil, err
	}
	for _, key := range sources {
		ev, ok := l.evidence[key]
		if !ok || ev.SourceID != key || seen[key] {
			continue
		}
		seen[key] = true
		c, n, err := l.load(ctx, ev.DocumentID)
		if err != nil {
			return nil, err
		}
		if n != nil {
			continue
		}
		if ev.Revision != c.Revision || ev.Fingerprint != c.Fingerprint {
			l.notice(ctx, ev.DocumentID, "paper_changed")
			continue
		}
		if ev.PageImage != nil {
			_, img, err := l.server.cachedPageImage(ev.DocumentID, c.Revision, ev.PageImage.Page)
			if err == nil && img.Hash == ev.Hash {
				refs = append(refs, ev)
			} else {
				l.notice(ctx, ev.DocumentID, "paper_unavailable")
			}
			continue
		}
		if p, ok := ev.verifiedPassage(c); ok {
			ev.Location, ev.Precision = p.Location, p.Precision
			refs = append(refs, ev)
		} else {
			l.notice(ctx, ev.DocumentID, "paper_changed")
		}
	}
	return refs, nil
}
