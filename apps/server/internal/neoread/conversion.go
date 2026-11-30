package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Image conversions are their own work unit: one row per block image, written
// only by the image queue. Text rows (prose and captions) are translated by the
// text queue, so neither can overwrite the other and a captioned table needs no
// shared record.
const (
	conversionFormula = "formula"
	conversionTable   = "table"
)

// conversionWork names a block's image work and the source its row is keyed by.
func conversionWork(b PDFBlock) (kind, source string, ok bool) {
	switch {
	case isFormula(b) && b.Image != "":
		return conversionFormula, "formula-image:v1:" + b.Image + ":" + b.Text, true
	case isTable(b):
		return conversionTable, "table-image:v1:" + b.Image + ":" + b.Text, true
	}
	return "", "", false
}

// conversionItem is the row for a block's image work when nothing is stored.
// An unrequested conversion stays idle: a translation run covering the block
// queues it, and older documents therefore never convert on their own.
func conversionItem(b PDFBlock) (TranslationBlock, bool) {
	kind, source, ok := conversionWork(b)
	if !ok {
		return TranslationBlock{}, false
	}
	return TranslationBlock{BlockID: b.ID, SourceHash: translationHash(source), Status: "idle", Conversion: kind, Sentences: []TranslationSentence{}}, true
}

// conversionMarkdown is the saved result of a conversion row. Rows written by
// the earlier table build kept the result in a nested object; read that too.
func conversionMarkdown(t TranslationBlock) string {
	if t.TableMarkdown != "" {
		return t.TableMarkdown
	}
	if t.Table != nil {
		return t.Table.Markdown
	}
	return ""
}

// composeBlock returns the reader's view of one block: its text or formula row
// with any table conversion attached. Rows are keyed by source hash, so a
// captioned table's caption and conversion never collide.
func composeBlock(block PDFBlock, item TranslationBlock, rows map[string]TranslationBlock) TranslationBlock {
	out := item
	if kind, source, ok := conversionWork(block); ok && kind == conversionTable {
		if row, found := rows[translationHash(source)]; found && row.Conversion != "" {
			markdown := conversionMarkdown(row)
			out.Table = &TableConversion{
				Source:   source,
				Status:   row.Status,
				Error:    row.Error,
				Markdown: markdown,
			}
			if translationSource(block) == "" {
				// A captionless table's record is only its conversion.
				out = row
				out.Table = &TableConversion{Source: source, Status: row.Status, Error: row.Error, Markdown: markdown}
			}
		}
	}
	return out
}

// conversionCounts counts stored conversions in progress.
func conversionCounts(items []TranslationBlock) (done, total int) {
	for _, item := range items {
		if item.Conversion == "" || item.Status == "idle" {
			continue
		}
		total++
		if item.Status == "complete" {
			done++
		}
	}
	return done, total
}

// conversionConcurrency bounds the image queue across all documents; 0 turns
// automatic conversion off, and explicit requests still run one at a time.
func (s *Server) conversionConcurrency() int {
	return s.formulaConcurrency()
}

// queueConversions marks every unrequested conversion in this input pending,
// before any worker looks, so the reader shows it as converting. An explicit
// request of one conversion does the same for that block alone.
func (s *Server) queueConversions(documentID string, m layoutManifest, blocks []PDFBlock, force bool) error {
	items, err := s.translations(documentID, m)
	if err != nil {
		return err
	}
	pending := map[string]bool{}
	for _, t := range items {
		if t.Conversion != "" {
			pending[t.BlockID+":"+t.SourceHash] = true
		}
	}
	for _, b := range blocks {
		item, ok := conversionItem(b)
		if !ok {
			continue
		}
		saved := false
		for _, t := range items {
			if t.BlockID == item.BlockID && t.Conversion != "" {
				saved = t.Status != "idle" || t.SourceHash != item.SourceHash
				break
			}
		}
		// A stored row is the source of truth: complete, idle or failed rows
		// keep their state until a run or a request asks again. A reparse or
		// retranslation reports force and redoes them.
		if saved && !force && pending[item.BlockID+":"+item.SourceHash] {
			continue
		}
		if saved && !force {
			continue
		}
		if err := s.requestConversion(documentID, b, 0); err != nil {
			return err
		}
	}
	return nil
}

// requestConversion puts one block's image work in the queue now. `priority`
// above zero marks an explicit request, which runs for a paused document too.
func (s *Server) requestConversion(documentID string, b PDFBlock, priority int) error {
	item, ok := conversionItem(b)
	if !ok {
		return nil
	}
	item.Status, item.Priority = "pending", priority
	return s.saveConversionRow(documentID, item)
}

// saveConversionRow writes only this conversion row: text rows are never read
// or rewritten, so no merge with the caption is needed.
func (s *Server) saveConversionRow(documentID string, t TranslationBlock) error {
	s.translationMu.Lock()
	defer s.translationMu.Unlock()
	t.Sentences = nil
	body, err := json.Marshal(t)
	if err != nil {
		return err
	}
	if _, err = s.Store.DB.Exec(`INSERT INTO translations(document_id,block_id,source_hash,status,body,priority) VALUES(?,?,?,?,?,?)
ON CONFLICT(document_id,block_id,source_hash) DO UPDATE SET status=excluded.status,body=excluded.body,priority=excluded.priority`, documentID, t.BlockID, t.SourceHash, t.Status, string(body), t.Priority); err != nil {
		return err
	}
	s.publishTranslation(documentID, t)
	return nil
}

// claimConversion takes the next runnable conversion row, preferring explicit
// requests. Rows are claimed by a conditional update so workers never overlap.
func (s *Server) claimConversion(ctx context.Context, skip map[string]bool) (string, PDFBlock, TranslationBlock, bool) {
	s.translationMu.Lock()
	defer s.translationMu.Unlock()
	// A paused document only runs conversions the reader asked for.
	rows, err := s.Store.DB.QueryContext(ctx, `SELECT t.document_id,t.body FROM translations t JOIN documents d ON d.id=t.document_id
LEFT JOIN document_processing p ON p.document_id=t.document_id
WHERE t.status='pending' AND d.deleted_at='' AND json_extract(t.body,'$.conversion') IN (?,?)
AND (t.priority>0 OR COALESCE(json_extract(p.body,'$.enabled'),0)=1)
ORDER BY t.priority DESC, t.rowid`, conversionFormula, conversionTable)
	if err != nil {
		return "", PDFBlock{}, TranslationBlock{}, false
	}
	type candidate struct {
		doc string
		row TranslationBlock
	}
	var found *candidate
	for rows.Next() {
		var doc, body string
		if rows.Scan(&doc, &body) != nil {
			continue
		}
		var row TranslationBlock
		if json.Unmarshal([]byte(body), &row) != nil || skip[doc] {
			continue
		}
		found = &candidate{doc, row}
		break
	}
	rows.Close()
	if found == nil {
		return "", PDFBlock{}, TranslationBlock{}, false
	}
	// The block itself lives in the document's published layout.
	m, err := s.readLayout(found.doc)
	if err != nil {
		return "", PDFBlock{}, TranslationBlock{}, false
	}
	var block PDFBlock
	ok := false
	for _, b := range m.Blocks {
		if b.ID != found.row.BlockID {
			continue
		}
		if _, source, has := conversionWork(b); has && translationHash(source) == found.row.SourceHash {
			block, ok = b, true
		}
		break
	}
	if !ok {
		return "", PDFBlock{}, TranslationBlock{}, false
	}
	found.row.Status, found.row.Conversion = "running", func() string {
		kind, _, _ := conversionWork(block)
		return kind
	}()
	body, _ := json.Marshal(found.row)
	if _, err := s.Store.DB.Exec("UPDATE translations SET status='running',body=? WHERE document_id=? AND block_id=? AND source_hash=? AND status='pending'", string(body), found.doc, found.row.BlockID, found.row.SourceHash); err != nil {
		return "", PDFBlock{}, TranslationBlock{}, false
	}
	return found.doc, block, found.row, true
}

// conversionWorker runs the image queue: one lane shared by every document,
// with as many requests in flight as the reading setting allows.
func (s *Server) conversionWorker(ctx context.Context) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	var workers sync.WaitGroup
	defer workers.Wait()
	slots := make(chan struct{}, maxFormulaConcurrency)
	busy := map[string]bool{}
	var busyMu sync.Mutex
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		s.processingMu.Lock()
		limit := s.conversionConcurrency()
		s.processingMu.Unlock()
		for inFlight := len(slots); inFlight < limit; inFlight = len(slots) {
			busyMu.Lock()
			skip := make(map[string]bool, len(busy))
			for doc := range busy {
				skip[doc] = true
			}
			busyMu.Unlock()
			doc, block, row, ok := s.claimConversion(ctx, skip)
			if !ok {
				break
			}
			slots <- struct{}{}
			busyMu.Lock()
			busy[doc] = true
			busyMu.Unlock()
			workers.Add(1)
			go func() {
				defer workers.Done()
				defer func() { <-slots }()
				defer func() {
					busyMu.Lock()
					delete(busy, doc)
					busyMu.Unlock()
				}()
				s.convertImage(ctx, doc, block, row)
			}()
		}
	}
}

// convertImage runs one claimed conversion and saves only a complete, validated
// answer. A provider rejection returns the row to the queue and reports it.
func (s *Server) convertImage(ctx context.Context, documentID string, b PDFBlock, row TranslationBlock) {
	if err := ctx.Err(); err != nil {
		return
	}
	m, err := s.readLayout(documentID)
	if err != nil {
		return
	}
	image, callErr := os.ReadFile(filepath.Join(s.analysisDir(documentID), b.Image))
	var markdown string
	if callErr == nil {
		service := s.generationService(s.aiConfig())
		service.usageSink = s.processingUsageSink(documentID, "translating", b.ID)
		service.timeout = 15 * time.Minute
		input := AIInput{Prompt: formulaPrompt + b.Text, Image: image}
		if row.Conversion == conversionTable {
			input.Prompt = tablePrompt + b.Text
			markdown, callErr = generateTable(ctx, service, input)
		} else {
			markdown, callErr = generateFormula(ctx, service, input)
		}
	}
	status, message := "complete", ""
	switch {
	case ctx.Err() != nil:
		status, markdown = "pending", ""
	case agentBlocked(callErr):
		status, markdown = "pending", ""
	case callErr != nil:
		status, message, markdown = "failed", callErr.Error(), ""
	}
	row.Status, row.Error, row.FormulaMarkdown, row.TableMarkdown = status, message, "", ""
	if status == "complete" {
		if row.Conversion == conversionTable {
			row.TableMarkdown = markdown
		} else {
			row.FormulaMarkdown = markdown
		}
	}
	row.Table = nil
	if err := s.saveConversionRow(documentID, row); err != nil {
		s.diagnosticEvent(slog.LevelError, "translation.item_failed", "documentId", documentID, "blockId", b.ID, "phase", row.Conversion, "reasonCode", "save_failed")
		return
	}
	s.refreshConversions(documentID, m)
	if status == "failed" {
		reason := "provider_error"
		if strings.Contains(message, "未返回完整的") {
			reason = "invalid_result"
		} else if errors.Is(callErr, os.ErrNotExist) {
			reason = "image_missing"
		}
		s.diagnosticEvent(slog.LevelError, "translation.item_failed", "documentId", documentID, "blockId", b.ID, "phase", row.Conversion, "reasonCode", reason)
	}
}

// refreshConversions publishes the document's conversion progress.
func (s *Server) refreshConversions(documentID string, m layoutManifest) {
	items, err := s.translations(documentID, m)
	if err != nil {
		return
	}
	done, total := conversionCounts(items)
	s.processingMu.Lock()
	defer s.processingMu.Unlock()
	p, err := s.Store.processing(documentID)
	if err != nil {
		return
	}
	if p.Converting == nil && total == 0 {
		return
	}
	stage := &ProcessingStage{Status: "complete", Detail: "图片转换已完成"}
	if total > 0 && done < total {
		stage = &ProcessingStage{Status: "running", Detail: "正在转换公式与表格"}
	}
	p.Converting = stage
	p.ConversionsDone, p.ConversionsTotal = done, total
	_ = s.Store.saveProcessing(p)
}

// recoverConversions returns interrupted conversions to the queue at start-up.
func (s *Server) recoverConversions() {
	s.translationMu.Lock()
	defer s.translationMu.Unlock()
	rows, err := s.Store.DB.Query("SELECT document_id, body FROM translations WHERE status='running' AND json_extract(body,'$.conversion') IN (?,?)", conversionFormula, conversionTable)
	if err != nil {
		return
	}
	type row struct{ doc, body string }
	var found []row
	for rows.Next() {
		var r row
		if rows.Scan(&r.doc, &r.body) == nil {
			found = append(found, r)
		}
	}
	rows.Close()
	for _, r := range found {
		var t TranslationBlock
		if json.Unmarshal([]byte(r.body), &t) != nil {
			continue
		}
		t.Status, t.Error = "pending", ""
		t.FormulaMarkdown, t.TableMarkdown = "", ""
		body, _ := json.Marshal(t)
		_, _ = s.Store.DB.Exec("UPDATE translations SET status='pending',body=? WHERE document_id=? AND block_id=? AND source_hash=? AND status='running'", string(body), r.doc, t.BlockID, t.SourceHash)
	}
}

// conversionRow reads one stored conversion row.
func (s *Server) conversionRow(documentID string, b PDFBlock) (TranslationBlock, bool) {
	item, ok := conversionItem(b)
	if !ok {
		return TranslationBlock{}, false
	}
	var body string
	err := s.Store.DB.QueryRow("SELECT body FROM translations WHERE document_id=? AND block_id=? AND source_hash=?", documentID, item.BlockID, item.SourceHash).Scan(&body)
	if errors.Is(err, sql.ErrNoRows) {
		return item, true
	}
	if err != nil || json.Unmarshal([]byte(body), &item) != nil {
		return TranslationBlock{}, false
	}
	return item, true
}

// requestConversions queues one block's image work immediately: it neither
// starts nor waits for a translation run, and it leaves text rows untouched.
func (s *Server) requestConversions(w http.ResponseWriter, r *http.Request) {
	d, err := s.Store.Document(r.PathValue("id"))
	if err != nil || d.Type != "pdf" || d.DeletedAt != "" {
		fail(w, 404, "文档不存在")
		return
	}
	var req struct {
		BlockID string `json:"blockId"`
	}
	if !decode(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.BlockID) == "" {
		fail(w, 400, "转换需要指定段落")
		return
	}
	m, err := s.readLayout(d.ID)
	if err != nil {
		fail(w, 409, "正文仍在解析中")
		return
	}
	var block PDFBlock
	found := false
	for _, b := range m.Blocks {
		if b.ID == req.BlockID {
			block, found = b, true
			break
		}
	}
	if !found {
		fail(w, 404, "没有可转换的段落")
		return
	}
	if _, _, ok := conversionWork(block); !ok {
		fail(w, 409, "该段落没有可转换的图片")
		return
	}
	if !s.formulaAgentReady(s.aiConfig()) {
		fail(w, 409, "公式与表格转换需要能识别图片的模型，请先在设置中完成图片能力测试")
		return
	}
	if err = s.requestConversion(d.ID, block, 1); err != nil {
		fail(w, 500, "无法保存转换任务")
		return
	}
	s.diagnosticEvent(slog.LevelInfo, "translation.conversion_queued", "documentId", d.ID, "blockId", block.ID)
	respond(w, 202, map[string]bool{"queued": true})
}
