package neoread

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"unicode/utf8"
)

// A formula is one image request; charge it like a short paragraph.
const formulaTranslationCharacters = 500

type translationRange struct {
	Queued     int `json:"queued"`
	Characters int `json:"characters"`
	// Retained for older clients. A request now queues the whole chapter.
	NextPage int `json:"nextPage"`
	// Parsing reports that the chapter's pages are being parsed first; its
	// translation is queued when parsing finishes.
	Parsing bool `json:"parsing"`
}

// queueTranslationRange selects a chapter as the input to the shared queue.
// Callers hold processingMu.
func (s *Server) queueTranslationRange(d Document, m layoutManifest, from, to int) (translationRange, error) {
	chapter := m
	chapter.readingOrder = m.Blocks
	chapter.Blocks = nil
	for _, b := range m.Blocks {
		if b.Page >= from && b.Page <= to {
			chapter.Blocks = append(chapter.Blocks, b)
		}
	}
	return s.queueTranslationInput(d, chapter)
}

// Queue every unfinished unit in the selected input. PDF and EPUB chapters use
// the same pending records and translation workers as papers; idle units outside
// this input remain untouched. Callers hold processingMu.
func (s *Server) queueTranslationInput(d Document, input translationInput) (translationRange, error) {
	result := translationRange{}
	items, err := s.translations(d.ID, input)
	if err != nil {
		return result, err
	}
	costs := map[string]int{}
	for _, paragraph := range input.translationParagraphs() {
		costs[paragraph.BlockID] = utf8.RuneCountInString(paragraph.Source)
	}
	pending := false
	scope := []string{}
	settings := s.conversionSettings()
	for _, t := range items {
		if settings.original(t.Conversion) || (t.Conversion != "" && t.Status == "failed") {
			continue
		}
		status := t.chapterStatus(settings)
		if status != "complete" {
			scope = append(scope, t.BlockID)
		}
		pending = pending || status == "pending" || status == "running"
		if t.Status == "pending" {
			inserted, err := s.Store.DB.Exec(`INSERT OR IGNORE INTO translations(document_id,block_id,source_hash,status,body) VALUES(?,?,?,?,?)`, d.ID, t.BlockID, t.SourceHash, t.Status, jsonText(t))
			if err != nil {
				return result, err
			}
			count, err := inserted.RowsAffected()
			if err != nil {
				return result, err
			}
			if count == 0 {
				continue
			}
		} else if t.Status != "idle" && t.Status != "failed" {
			continue
		}
		cost, ok := costs[t.BlockID]
		if !ok {
			cost = formulaTranslationCharacters
		}
		t.Status, t.Error, t.FormulaMarkdown = "pending", "", ""
		// A caption must not restart its separately queued image conversion.
		t.Table = nil
		if err = s.saveTranslation(d.ID, t); err != nil {
			return result, err
		}
		result.Queued++
		result.Characters += cost
	}
	if layout, ok := input.(layoutManifest); ok {
		// Only a running reparse or retranslation redoes finished conversions.
		force := false
		if p, err := s.Store.processing(d.ID); err == nil {
			force = p.Retranslating
		}
		if err := s.queueConversions(d.ID, layout.Blocks, force, 0); err != nil {
			return result, err
		}
	}
	if result.Queued > 0 || pending {
		if err := s.Store.enqueueDocument(d); err != nil {
			return result, err
		}
		p, err := s.Store.processing(d.ID)
		if err != nil {
			return result, err
		}
		if p.TranslationScopeKind != "chapter" {
			p.TranslationBlocks = nil
		}
		for _, blockID := range scope {
			if !slices.Contains(p.TranslationBlocks, blockID) {
				p.TranslationBlocks = append(p.TranslationBlocks, blockID)
			}
		}
		p.TranslationScopeKind = "chapter"
		p.enable, p.queueTranslation = true, true
		err = s.Store.saveProcessing(p)
		return result, err
	}
	return result, nil
}

// Callers hold processingMu. Snapshot and queue the replacement atomically so
// readers and annotation reconciliation retain the last successful translation.
// Only the text row is redone: a table's conversion has its own row and queue.
func (s *Server) queueTranslationBlock(p Processing, items []TranslationBlock) error {
	active := p.Translating != nil && (p.Translating.Status == "running" || p.Translating.Status == "queued")
	for _, t := range items {
		if active && (t.Status == "running" || t.Status == "pending") && (p.Enabled || slices.Contains(p.TranslationBlocks, t.BlockID)) {
			return nil
		}
	}
	s.translationMu.Lock()
	defer s.translationMu.Unlock()
	s.Store.processingWriteMu.Lock()
	defer s.Store.processingWriteMu.Unlock()
	tx, err := s.Store.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	visibleRows := make([]TranslationBlock, 0, len(items))
	for _, item := range items {
		visible := item
		if _, err = tx.Exec(`INSERT INTO translation_previous(document_id,block_id,source_hash,body)
SELECT document_id,block_id,source_hash,body FROM translations
WHERE document_id=? AND block_id=? AND source_hash=? AND status='complete'
ON CONFLICT(document_id,block_id,source_hash) DO UPDATE SET body=excluded.body`, p.DocumentID, item.BlockID, item.SourceHash); err != nil {
			return err
		}
		item.Status, item.Error, item.FormulaMarkdown = "pending", "", ""
		item.Sentences = []TranslationSentence{}
		// item.Table is the composed view, never stored. Keep a result an earlier
		// build nested in this row instead.
		item.Table = nil
		if _, err = tx.Exec(`INSERT INTO translations(document_id,block_id,source_hash,status,body) VALUES(?,?,?,?,?)
ON CONFLICT(document_id,block_id,source_hash) DO UPDATE SET status=excluded.status,body=CASE WHEN json_type(translations.body,'$.table')='object'
THEN json_set(excluded.body,'$.table',json(json_extract(translations.body,'$.table'))) ELSE excluded.body END`, p.DocumentID, item.BlockID, item.SourceHash, item.Status, jsonText(item)); err != nil {
			return err
		}
		if (!p.Enabled || len(p.TranslationBlocks) > 0 || !active) && !slices.Contains(p.TranslationBlocks, item.BlockID) {
			p.TranslationBlocks = append(p.TranslationBlocks, item.BlockID)
			p.TranslationScopeKind = "paragraph"
		}
		if visible.Status != "complete" {
			var previous string
			err = tx.QueryRow("SELECT body FROM translation_previous WHERE document_id=? AND block_id=? AND source_hash=?", p.DocumentID, item.BlockID, item.SourceHash).Scan(&previous)
			if err == nil {
				if err = json.Unmarshal([]byte(previous), &visible); err != nil {
					return err
				}
			} else if errors.Is(err, sql.ErrNoRows) {
				visible = item
			} else {
				return err
			}
		}
		visibleRows = append(visibleRows, visible)
	}
	if p.Translating == nil || p.Translating.Status != "running" {
		p.Translating = &ProcessingStage{Status: "queued", Detail: "等待翻译指定段落"}
	}
	aggregateProcessing(&p)
	p.UpdatedAt = now()
	if _, err = tx.Exec("UPDATE document_processing SET phase=?,status=?,body=? WHERE document_id=?", p.Phase, p.Status, jsonText(p), p.DocumentID); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	for _, visible := range visibleRows {
		s.publishTranslation(p.DocumentID, visible)
	}
	return nil
}

// Requesting a range is explicit consent, so it also resumes paused processing.
// Book pages that were never parsed go through the layout lane first.
func (s *Server) requestTranslationRange(w http.ResponseWriter, r *http.Request) {
	d, err := s.Store.Document(r.PathValue("id"))
	if err != nil || d.Type != "pdf" {
		fail(w, 404, "PDF 不存在")
		return
	}
	var req struct {
		FromPage    int  `json:"fromPage"`
		ToPage      int  `json:"toPage"`
		Retranslate bool `json:"retranslate"`
	}
	if !decode(w, r, &req) {
		return
	}
	s.processingControlMu.Lock()
	defer s.processingControlMu.Unlock()
	s.processingMu.Lock()
	defer s.processingMu.Unlock()
	p, err := s.Store.processing(d.ID)
	if err != nil {
		p = initialProcessing(d.ID)
	}
	if p.Retranslating {
		fail(w, 409, "正文正在重新解析，请稍后再试")
		return
	}
	var known *layoutManifest
	m, err := s.readLayout(d.ID)
	pages := m.Pages
	if err == nil {
		known = &m
	} else if d.Library != "books" {
		fail(w, 409, "正文仍在解析中")
		return
	} else if pages, err = pdfPageCount(s.Store.File(d)); err != nil {
		// Some PDFs defeat the page-tree reader; the layout worker clamps the range.
		pages = req.ToPage
	}
	if req.FromPage < 1 || req.ToPage < req.FromPage || req.ToPage > pages {
		fail(w, 400, "页码范围无效")
		return
	}
	var items []TranslationBlock
	if known != nil {
		if items, err = s.translations(d.ID, m); err != nil {
			fail(w, 500, "无法读取译文")
			return
		}
	}
	if known != nil {
		visible, readErr := s.visibleTranslations(d.ID, m)
		if readErr != nil {
			fail(w, 500, "无法读取译文")
			return
		}
		// An ordinary range skips completed rows. Only protect groups that the
		// request can actually replace, including a failed replacement's snapshot.
		if !req.Retranslate {
			complete := make(map[string]bool, len(items))
			for _, item := range items {
				complete[item.BlockID] = item.Status == "complete"
			}
			visible = slices.DeleteFunc(visible, func(row TranslationBlock) bool { return complete[row.BlockID] })
		}
		selected := layoutManifest{}
		for _, b := range m.Blocks {
			if b.Page >= req.FromPage && b.Page <= req.ToPage {
				selected.Blocks = append(selected.Blocks, b)
			}
		}
		if splitsPDFGroup(selected, visible) {
			fail(w, 409, "请同时选择跨页段落所在的全部页面")
			return
		}
	}
	if req.Retranslate {
		if d.Library != "books" || known == nil || len(unparsedPages(known, req.FromPage, req.ToPage)) > 0 {
			fail(w, 409, "请先完成本章解析和翻译")
			return
		}
		chapter := m
		chapter.readingOrder = m.Blocks
		chapter.Blocks = nil
		for _, b := range m.Blocks {
			if b.Page >= req.FromPage && b.Page <= req.ToPage {
				chapter.Blocks = append(chapter.Blocks, b)
			}
		}
		if _, err = s.preemptParagraphTranslation(d.ID, m); err != nil {
			fail(w, 500, "无法停止旧段落翻译")
			return
		}
		if err = s.prepareChapterRetranslation(d.ID, chapter); err != nil {
			fail(w, 409, "无法开始本章重译，请等待当前翻译完成后重试")
			return
		}
		result, err := s.queueTranslationInput(d, chapter)
		if err != nil {
			fail(w, 500, "无法安排翻译任务")
			return
		}
		respond(w, 202, result)
		return
	}
	start, end, ok := chapterWindow(known, items, req.FromPage, req.ToPage, s.conversionSettings())
	if !ok {
		respond(w, 202, translationRange{})
		return
	}
	p, err = s.preemptParagraphTranslation(d.ID, m)
	if err != nil {
		fail(w, 500, "无法停止旧段落翻译")
		return
	}
	if d.Library == "books" && len(unparsedPages(known, start, end)) > 0 {
		if s.activeProcessing[d.ID] != nil {
			fail(w, 409, "正在处理其他章节，请稍后再试")
			return
		}
		p.Enabled, p.Chapter = true, &PageRange{req.FromPage, req.ToPage}
		p.TranslationScopeKind = "chapter"
		p.Phase, p.Status, p.Detail = "learning", "queued", "等待解析本章"
		p.Translating, p.CompletedAt = nil, ""
		if err = s.Store.saveProcessing(p); err != nil {
			fail(w, 500, "无法安排解析任务")
			return
		}
		respond(w, 202, translationRange{Parsing: true})
		return
	}
	result, err := s.queueTranslationRange(d, m, req.FromPage, req.ToPage)
	if err != nil {
		fail(w, 500, "无法安排翻译任务")
		return
	}
	respond(w, 202, result)
}

// The canceled worker has joined. Revoke only its unfinished current records,
// restoring a successful replacement snapshot when one exists.
func (s *Server) retractParagraphTranslations(documentID string, input translationInput) error {
	s.translationMu.Lock()
	defer s.translationMu.Unlock()
	tx, err := s.Store.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var restored []TranslationBlock
	for _, item := range input.translationItems() {
		var body string
		err = tx.QueryRow("SELECT body FROM translations WHERE document_id=? AND block_id=? AND source_hash=?", documentID, item.BlockID, item.SourceHash).Scan(&body)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		if err = json.Unmarshal([]byte(body), &item); err != nil {
			return err
		}
		if item.Status == "complete" {
			continue
		}
		err = tx.QueryRow("SELECT body FROM translation_previous WHERE document_id=? AND block_id=? AND source_hash=?", documentID, item.BlockID, item.SourceHash).Scan(&body)
		if err == nil {
			item = TranslationBlock{}
			if err = json.Unmarshal([]byte(body), &item); err != nil {
				return err
			}
		} else if errors.Is(err, sql.ErrNoRows) {
			item.Status, item.Error, item.FormulaMarkdown = "idle", "", ""
			item.Sentences = []TranslationSentence{}
		} else {
			return err
		}
		if _, err = tx.Exec("UPDATE translations SET status=?,body=? WHERE document_id=? AND block_id=? AND source_hash=?", item.Status, jsonText(item), documentID, item.BlockID, item.SourceHash); err != nil {
			return err
		}
		if _, err = tx.Exec("DELETE FROM translation_previous WHERE document_id=? AND block_id=? AND source_hash=?", documentID, item.BlockID, item.SourceHash); err != nil {
			return err
		}
		restored = append(restored, item)
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	for _, item := range restored {
		s.publishTranslation(documentID, item)
	}
	return nil
}
