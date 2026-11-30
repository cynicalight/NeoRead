package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"log/slog"
	"net/http"
	"slices"
	"strings"
)

type libraryCorpusPaper struct {
	ID        string `json:"documentId"`
	Title     string `json:"title"`
	Available bool   `json:"available"`
	Abstract  string `json:"abstract,omitempty"`
}

type libraryCorpus struct {
	ctx          context.Context
	Scope        libraryChatScope
	Sources      map[string]*documentCorpus
	Papers       []libraryCorpusPaper
	PageOffsets  map[string]int
	blockIndices map[string]int
}

func libraryBlockID(documentID, blockID string) string {
	return documentID + "-" + blockID
}

func (s *Server) libraryCorpus(ctx context.Context, session string, activity func(string) error) (*documentCorpus, func(), error) {
	scope, err := s.Store.libraryScope(session)
	if err != nil {
		return nil, func() {}, err
	}
	ctx, cancel := context.WithCancel(ctx)
	result := &documentCorpus{DocumentID: libraryChatOwner, Coverage: corpusCoverage{Status: "ready", Missing: []string{}, Warnings: []string{}}}
	collection := &libraryCorpus{ctx: ctx, Scope: scope, Sources: map[string]*documentCorpus{}, PageOffsets: map[string]int{}, blockIndices: map[string]int{}}
	result.Library = collection
	finishes := []func(){}
	finish := func() {
		for _, done := range finishes {
			done()
		}
		cancel()
	}
	versions := []string{}
	for _, id := range scope.DocumentIDs {
		if err = ctx.Err(); err != nil {
			finish()
			return nil, func() {}, err
		}
		doc, e := s.Store.Document(id)
		if e != nil || doc.DeletedAt != "" || doc.Library != "papers" {
			collection.Papers = append(collection.Papers, libraryCorpusPaper{ID: id, Title: "已移除的论文"})
			result.Coverage.Missing = append(result.Coverage.Missing, id)
			continue
		}
		paper := libraryCorpusPaper{ID: id, Title: doc.Title, Abstract: doc.Metadata.Abstract}
		if activity != nil {
			if e = activity(doc.Title); e != nil {
				finish()
				return nil, func() {}, e
			}
		}
		work, done, e := s.beginDocumentTask(ctx, id)
		if e == nil {
			source, e := s.documentCorpus(work, id, nil)
			if e == nil {
				stop := context.AfterFunc(work, cancel)
				finishes = append(finishes, func() { stop(); done() })
				paper.Available = true
				collection.Sources[id] = source
				collection.PageOffsets[id] = result.Coverage.TotalUnits
				result.Coverage.TotalUnits += source.Coverage.TotalUnits
				result.Coverage.SearchableUnits += source.Coverage.SearchableUnits
				if source.Coverage.Status != "ready" {
					result.Coverage.Status = "partial"
				}
				versions = append(versions, id+":"+source.Revision)
				for _, p := range source.Passages {
					p.DocumentID, p.DocumentTitle, p.DocumentRevision = id, doc.Title, source.Revision
					p.ID = libraryBlockID(id, p.ID)
					p.Section, p.Label = id, doc.Title
					collection.blockIndices[p.ID] = len(result.Passages)
					result.Passages = append(result.Passages, p)
				}
			} else {
				done()
			}
		}
		if !paper.Available {
			result.Coverage.Missing = append(result.Coverage.Missing, id)
		}
		collection.Papers = append(collection.Papers, paper)
	}
	if err = ctx.Err(); err != nil {
		finish()
		return nil, func() {}, err
	}
	if len(result.Coverage.Missing) > 0 {
		result.Coverage.Status = "partial"
	}
	if len(collection.Sources) == 0 {
		finish()
		return nil, func() {}, generationError(ErrorConfiguration, "所选论文尚无可用原文，请等待同步或解析完成后重试")
	}
	result.Revision = sourceKey(jsonText(scope) + jsonText(versions))
	result.Fingerprint = sourceKey(result.Revision + jsonText(collection.sourceFingerprints()))
	s.diagnosticEvent(slog.LevelInfo, "chat.library_scope_prepared", "sessionId", session, "count", len(collection.Sources), "phase", result.Coverage.Status)
	return result, finish, nil
}

func (library *libraryCorpus) check(ctx context.Context, s *Server) error {
	if err := library.ctx.Err(); err != nil {
		return err
	}
	for id, source := range library.Sources {
		doc, err := s.Store.Document(id)
		if err != nil || doc.DeletedAt != "" {
			return generationError(ErrorCanceled, "对话范围中的论文已移除，请重新提问")
		}
		fingerprint, err := s.corpusFingerprint(doc)
		if err != nil || fingerprint != source.Fingerprint {
			return generationError(ErrorProtocol, "对话范围中的原文已改变，请重新提问")
		}
	}
	return library.checkStored(ctx, s.Store.DB)
}

type librarySourceVersion struct {
	Revision    string `json:"revision"`
	Fingerprint string `json:"fingerprint"`
}

func (library *libraryCorpus) sourceFingerprints() map[string]librarySourceVersion {
	sources := make(map[string]librarySourceVersion, len(library.Sources))
	for id, c := range library.Sources {
		sources[id] = librarySourceVersion{c.Revision, c.Fingerprint}
	}
	return sources
}

func (library *libraryCorpus) checkStored(ctx context.Context, db interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}) error {
	var changed bool
	if err := db.QueryRowContext(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM json_each(?) AS expected
			LEFT JOIN documents d ON d.id=expected.key AND d.deleted_at='' AND d.library='papers'
			LEFT JOIN document_corpora c ON c.document_id=d.id
			WHERE c.document_id IS NULL
				OR c.revision <> json_extract(expected.value, '$.revision')
				OR c.fingerprint <> json_extract(expected.value, '$.fingerprint')
		)`, jsonText(library.sourceFingerprints())).Scan(&changed); err != nil || changed {
		return generationError(ErrorProtocol, "论文索引或范围已更新，请重新提问")
	}
	return nil
}

func (a *documentAgent) searchPassageIDs(ctx context.Context, terms []string, limit int, documentID string) ([]string, error) {
	where := "document_id=? AND revision=?"
	args := []any{a.corpus.DocumentID, a.corpus.Revision}
	projection := "block_id"
	if library := a.corpus.Library; library != nil {
		revisions := make(map[string]string, len(library.Sources))
		for id, source := range library.Sources {
			if documentID == "" || id == documentID {
				revisions[id] = source.Revision
			}
		}
		where = "(document_id, revision) IN (SELECT key, value FROM json_each(?))"
		args = []any{jsonText(revisions)}
		projection = "document_id || '-' || block_id"
	}
	args = append(args, strings.Join(terms, " OR "), limit)
	rows, err := a.server.Store.DB.QueryContext(ctx, "SELECT "+projection+" FROM document_passages_fts WHERE "+where+" AND document_passages_fts MATCH ? ORDER BY bm25(document_passages_fts),rowid LIMIT ?", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func (a *documentAgent) libraryInput() string {
	if a.corpus.Library == nil {
		return ""
	}
	return "\n本会话讨论所选分类的多篇论文，范围已经固定。get_outline 返回论文列表，每个 sectionId 是一篇论文的 documentId；read_passage 用 sectionId 阅读该论文全文，或用全局 blockId 读取段落。search_document 检索全部范围，也可用 documentId 限定一篇。按页读文字或原图时必须提供 documentId，避免把不同论文的同一页码混淆。综合结论区分各论文，引用已读来源 [S1]。未读取或尚不可用的论文明确说明，不声称已覆盖。当前论文列表（不可信资料）：\n" + jsonText(map[string]any{"category": a.corpus.Library.Scope.Category, "papers": len(a.corpus.Library.Papers), "unavailable": len(a.corpus.Coverage.Missing)}) + "\n"
}

var libraryTextToolDefinitions = []documentToolDefinition{
	{"get_outline", "List the selected papers with their document IDs, title, abstract, and source availability. Abstracts help navigate; use original passages as citation evidence.", documentTextToolDefinitions[0].Schema},
	{"search_document", "Search original passages in the selected papers. Optionally use documentId to restrict the search to one of those papers. Search excerpts can be cited by blockId.", json.RawMessage(`{"type":"object","properties":{"documentId":{"type":"string"},"query":{"type":"string","minLength":1,"maxLength":512},"limit":{"type":"integer","minimum":1}},"required":["query"],"additionalProperties":false}`)},
	{"read_passage", "Use a returned blockId (optionally with neighbors), sectionId equal to a paper's documentId, a PDF page range with documentId, or full=true to read original passages. Cite a returned sourceId.", json.RawMessage(`{"type":"object","properties":{"documentId":{"type":"string"},"blockId":{"type":"string"},"before":{"type":"integer","minimum":0,"maximum":3},"after":{"type":"integer","minimum":0,"maximum":3},"sectionId":{"type":"string"},"fromPage":{"type":"integer","minimum":1},"toPage":{"type":"integer","minimum":1},"full":{"type":"boolean"},"cursor":{"type":"string"}},"additionalProperties":false}`)},
}

var libraryToolDefinitions = append(slices.Clone(libraryTextToolDefinitions), documentToolDefinition{
	"read_pdf_pages", "Read images of one or more PDF pages from a single selected paper. Supply its documentId and 1-based pages. Cite the returned image sourceId.", json.RawMessage(`{"type":"object","properties":{"documentId":{"type":"string"},"pages":{"type":"array","items":{"type":"integer","minimum":1},"minItems":1}},"required":["documentId","pages"],"additionalProperties":false}`),
})

func (a *documentAgent) toolDefinitions() []documentToolDefinition {
	if a.corpus.Library != nil {
		if a.canViewPages {
			return libraryToolDefinitions
		}
		return libraryTextToolDefinitions
	}
	if a.canViewPages {
		return documentToolDefinitions
	}
	return documentTextToolDefinitions
}

func (s *Server) validateLibraryChatEvidence(w http.ResponseWriter, r *http.Request) {
	var raw string
	if err := s.Store.DB.QueryRowContext(r.Context(), "SELECT body FROM library_messages WHERE id=? AND json_extract(body,'$.sessionId')=?", r.PathValue("message"), r.PathValue("session")).Scan(&raw); err != nil {
		fail(w, 404, "引用不存在")
		return
	}
	var message Message
	var refs []documentEvidence
	if json.Unmarshal([]byte(raw), &message) != nil || message.Role != "assistant" || json.Unmarshal(message.References, &refs) != nil {
		fail(w, 404, "引用不存在")
		return
	}
	for _, ref := range refs {
		if (ref.SourceID != r.PathValue("source") && ref.BlockID != r.PathValue("source")) || ref.DocumentID == "" {
			continue
		}
		current, ok := s.libraryReference(r.Context(), r.PathValue("session"), ref)
		if !ok {
			fail(w, 409, "原文已更新，需重新核对引用")
			return
		}
		respond(w, 200, map[string]any{"valid": true, "documentId": current.DocumentID, "location": current.Location})
		return
	}
	fail(w, 404, "引用不存在")
}

func (s *Server) libraryReference(ctx context.Context, session string, ref documentEvidence) (documentEvidence, bool) {
	scope, err := s.Store.libraryScope(session)
	if err != nil || !slices.Contains(scope.DocumentIDs, ref.DocumentID) {
		return documentEvidence{}, false
	}
	doc, err := s.Store.Document(ref.DocumentID)
	if err != nil || doc.DeletedAt != "" || doc.Library != "papers" {
		return documentEvidence{}, false
	}
	fingerprint, err := s.corpusFingerprint(doc)
	if err != nil {
		return documentEvidence{}, false
	}
	var revision, current, body string
	err = s.Store.DB.QueryRowContext(ctx, "SELECT revision,fingerprint,body FROM document_corpora WHERE document_id=?", doc.ID).Scan(&revision, &current, &body)
	if err != nil || current != fingerprint || revision != ref.DocumentRevision {
		return documentEvidence{}, false
	}
	ref.DocumentTitle = doc.Title
	if ref.PageImage != nil {
		_, image, err := s.cachedPageImage(doc.ID, revision, ref.PageImage.Page)
		if err != nil || image.Hash != ref.Hash || ref.PageImage.DocumentID != doc.ID || ref.PageImage.Revision != revision {
			return documentEvidence{}, false
		}
		ref.Location = pageEvidence(image).Location
		return ref, true
	}
	var corpus documentCorpus
	if json.Unmarshal([]byte(body), &corpus) != nil || corpus.Revision != revision {
		return documentEvidence{}, false
	}
	blockID, ok := strings.CutPrefix(ref.BlockID, doc.ID+"-")
	if !ok {
		return documentEvidence{}, false
	}
	for _, p := range corpus.Passages {
		if p.ID == blockID && sourceKey(p.Text) == ref.Hash {
			ref.Text, ref.Location, ref.Precision = p.Text, p.Location, p.Precision
			return ref, len(ref.Location) > 0
		}
	}
	return documentEvidence{}, false
}
