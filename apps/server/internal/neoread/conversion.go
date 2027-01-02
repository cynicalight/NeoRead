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
	// Older versions assigned 1 to both chapters and single images. Only a
	// known single-image request may bypass a document pause.
	manualConversionPriority = 2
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

// nestedConversion is a captioned table's finished conversion that the
// earlier table build saved inside the caption row, before conversions had a
// row of their own. It stands for the missing row so the paid result shows
// and is not converted again; nothing is written until the table is redone.
func nestedConversion(caption, conv TranslationBlock) (TranslationBlock, bool) {
	if caption.Table == nil || caption.Table.Source != conv.SourceHash || caption.Table.Markdown == "" {
		return conv, false
	}
	conv.Status, conv.Error, conv.TableMarkdown = "complete", "", caption.Table.Markdown
	return conv, true
}

// composeBlock returns the reader's view of one block: its text or formula row
// with any table conversion attached. Rows are keyed by source hash, so a
// captioned table's caption and conversion never collide.
func composeBlock(block PDFBlock, item TranslationBlock, rows map[string]TranslationBlock) TranslationBlock {
	out := item
	if kind, source, ok := conversionWork(block); ok && kind == conversionTable {
		if row, found := rows[translationHash(source)]; found && row.Conversion != "" {
			table := &TableConversion{Source: source, Status: row.Status, Error: row.Error, Markdown: conversionMarkdown(row)}
			table.manual = row.Priority == manualConversionPriority
			if translationSource(block) == "" {
				// A captionless table's record is only its conversion.
				out = row
			}
			out.Table = table
		}
	}
	return out
}

// blockComposer keeps the latest text and conversion rows of each block so a
// streamed update of either row is sent as the block's complete entry.
type blockComposer struct {
	blocks map[string]PDFBlock
	texts  map[string]TranslationBlock
	rows   map[string]map[string]TranslationBlock
}

func newBlockComposer(m translationInput, snapshot []TranslationBlock) *blockComposer {
	c := &blockComposer{blocks: map[string]PDFBlock{}, texts: map[string]TranslationBlock{}, rows: map[string]map[string]TranslationBlock{}}
	if layout, ok := m.(layoutManifest); ok {
		c.addLayout(layout, snapshot)
	}
	return c
}

func (c *blockComposer) addLayout(layout layoutManifest, snapshot []TranslationBlock) {
	for _, b := range layout.Blocks {
		c.blocks[b.ID] = b
	}
	for _, item := range snapshot {
		b, known := c.blocks[item.BlockID]
		if !known {
			continue
		}
		kind, source, has := conversionWork(b)
		table := item.Table
		item.Table = nil
		if item.Conversion != "" {
			c.row(item)
			continue
		}
		c.texts[item.BlockID] = item
		if has && table != nil {
			c.row(TranslationBlock{BlockID: b.ID, SourceHash: translationHash(source), Status: table.Status, Error: table.Error, TableMarkdown: table.Markdown, Conversion: kind})
		}
	}
}

func (c *blockComposer) row(t TranslationBlock) {
	if c.rows[t.BlockID] == nil {
		c.rows[t.BlockID] = map[string]TranslationBlock{}
	}
	c.rows[t.BlockID][t.SourceHash] = t
}

// apply records one saved row and returns the block's composed entry.
func (c *blockComposer) apply(t TranslationBlock) TranslationBlock {
	b, known := c.blocks[t.BlockID]
	if !known {
		return t
	}
	t.Table = nil
	if t.Conversion == "" {
		c.texts[t.BlockID] = t
	} else {
		c.row(t)
	}
	base, hasText := c.texts[t.BlockID]
	if !hasText {
		// A formula or captionless table has no text row; its conversion is the entry.
		base, _ = conversionItem(b)
		if row, ok := c.rows[t.BlockID][base.SourceHash]; ok {
			base = row
		}
	}
	return composeBlock(b, base, c.rows[t.BlockID])
}

// conversionCounts counts requested conversions in composed entries: formula
// and captionless table entries are conversion rows, a captioned table carries
// its conversion in Table.
func conversionCounts(items []TranslationBlock) (done, total int) {
	done, _, total, _ = conversionProgress(items, conversionSettings{})
	return done, total
}

// conversionProgress also counts failed conversions, which wait for a manual
// retry and so settle the stage like finished ones.
func conversionProgress(items []TranslationBlock, settings conversionSettings) (done, failed, total int, automatic string) {
	for _, item := range items {
		kind, status := item.Conversion, item.Status
		manual := item.Priority == manualConversionPriority
		if kind == "" {
			if item.Table == nil {
				continue
			}
			kind, status = conversionTable, item.Table.Status
			manual = item.Table.manual
		}
		// Original mode suspends queued work, but an in-flight request still settles.
		if status == "pending" && settings.original(kind) {
			continue
		}
		switch status {
		case "", "idle":
			continue
		case "complete":
			done++
		case "failed":
			failed++
		case "pending", "running":
			if !manual && automatic == "" {
				automatic = item.BlockID
			}
		}
		total++
	}
	return done, failed, total, automatic
}

// conversionConcurrency bounds the image queue across all documents, 1–5.
func (s *Server) conversionConcurrency() int {
	return s.formulaConcurrency()
}

// queueConversions marks the conversions of these blocks pending, before any
// worker looks, so the reader shows them as converting. The stored row decides:
// a run admits only unrequested (idle) work; force redoes finished and failed
// work too; a manual request also promotes queued work. A
// conversion this queue is running is never reset. A row marked running
// without its kind was left by a release whose translation stage ran
// conversions: no worker here owns it, so it is admitted like a pending one.
func (s *Server) queueConversions(documentID string, blocks []PDFBlock, force bool, priority int) error {
	settings := s.conversionSettings()
	for _, b := range blocks {
		if kind, _, ok := conversionWork(b); !ok || settings.original(kind) {
			continue
		}
		stored, ok, err := s.conversionRow(documentID, b)
		if err != nil {
			return err
		}
		if !ok {
			continue
		}
		switch {
		case stored.Status == "running" && !stored.legacy:
			continue
		case force, stored.Status == "idle", stored.legacy && (stored.Status == "pending" || stored.Status == "running"):
		default:
			continue
		}
		if err := s.requestConversion(documentID, b, priority); err != nil {
			return err
		}
	}
	return nil
}

// requestConversion puts one block's image work in the queue now.
func (s *Server) requestConversion(documentID string, b PDFBlock, priority int) error {
	item, ok := conversionItem(b)
	if !ok {
		return nil
	}
	item.Status, item.Priority = "pending", priority
	return s.saveConversionRow(documentID, item)
}

// saveConversionRow writes only this conversion row: text rows are never read
// or rewritten, so no merge with the caption is needed. A completed row
// replaces the snapshot a retranslation kept, as saveTranslation does, or the
// reader would go on showing the old result.
func (s *Server) saveConversionRow(documentID string, t TranslationBlock) error {
	s.translationMu.Lock()
	defer s.translationMu.Unlock()
	// The reader reads an entry's sentences unguarded: keep them an array.
	t.Sentences, t.Table = []TranslationSentence{}, nil
	body, err := json.Marshal(t)
	if err != nil {
		return err
	}
	tx, err := s.Store.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec(`INSERT INTO translations(document_id,block_id,source_hash,status,body,priority) VALUES(?,?,?,?,?,?)
ON CONFLICT(document_id,block_id,source_hash) DO UPDATE SET status=excluded.status,body=excluded.body,priority=excluded.priority`, documentID, t.BlockID, t.SourceHash, t.Status, string(body), t.Priority); err != nil {
		return err
	}
	if t.Status == "complete" {
		if _, err = tx.Exec("DELETE FROM translation_previous WHERE document_id=? AND block_id=? AND source_hash=?", documentID, t.BlockID, t.SourceHash); err != nil {
			return err
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.publishTranslation(documentID, t)
	return nil
}

// claimConversion takes the next runnable conversion row, preferring explicit
// requests. A paused document runs only explicit requests, and a document
// waiting for a usable vision route runs nothing until it is woken. A row
// whose block left the layout is retired so it cannot block the queue. Rows
// are claimed by a conditional update so workers never overlap.
func (s *Server) claimConversion(ctx context.Context) (string, PDFBlock, TranslationBlock, bool) {
	s.translationMu.Lock()
	defer s.translationMu.Unlock()
	settings := s.conversionSettings()
	if settings.FormulaOriginal && settings.TableOriginal {
		return "", PDFBlock{}, TranslationBlock{}, false
	}
	rows, err := s.Store.DB.QueryContext(ctx, `SELECT t.document_id,t.body FROM translations t JOIN documents d ON d.id=t.document_id
LEFT JOIN document_processing p ON p.document_id=t.document_id
WHERE t.status='pending' AND d.deleted_at='' AND json_extract(t.body,'$.conversion') IN (CASE WHEN NOT ? THEN 'formula' END,CASE WHEN NOT ? THEN 'table' END)
AND (t.priority=? OR COALESCE(json_extract(p.body,'$.enabled'),0)=1)
AND COALESCE(json_extract(p.body,'$.converting.status'),'')<>'waiting'
ORDER BY t.priority DESC, t.rowid`, settings.FormulaOriginal, settings.TableOriginal, manualConversionPriority)
	if err != nil {
		return "", PDFBlock{}, TranslationBlock{}, false
	}
	type candidate struct {
		doc string
		row TranslationBlock
	}
	var candidates []candidate
	for rows.Next() {
		var c candidate
		var body string
		if rows.Scan(&c.doc, &body) == nil && json.Unmarshal([]byte(body), &c.row) == nil {
			candidates = append(candidates, c)
		}
	}
	rows.Close()
	layouts := map[string][]PDFBlock{}
	for _, c := range candidates {
		blocks, read := layouts[c.doc]
		if !read {
			// A document without a readable layout keeps its rows for later.
			if m, err := s.readLayout(c.doc); err == nil {
				blocks = m.Blocks
			}
			layouts[c.doc] = blocks
		}
		if blocks == nil {
			continue
		}
		var block PDFBlock
		kind := ""
		for _, b := range blocks {
			if k, source, has := conversionWork(b); has && b.ID == c.row.BlockID && translationHash(source) == c.row.SourceHash {
				block, kind = b, k
				break
			}
		}
		if kind == "" {
			// Reparsed away: retire it instead of retrying it every pass.
			_, _ = s.Store.DB.Exec("UPDATE translations SET status='idle',body=json_set(body,'$.status','idle') WHERE document_id=? AND block_id=? AND source_hash=? AND status='pending'", c.doc, c.row.BlockID, c.row.SourceHash)
			continue
		}
		c.row.Status, c.row.Conversion = "running", kind
		body, _ := json.Marshal(c.row)
		result, err := s.Store.DB.Exec("UPDATE translations SET status='running',body=? WHERE document_id=? AND block_id=? AND source_hash=? AND status='pending'", string(body), c.doc, c.row.BlockID, c.row.SourceHash)
		if err != nil {
			continue
		}
		if n, _ := result.RowsAffected(); n != 1 {
			continue
		}
		return c.doc, block, c.row, true
	}
	return "", PDFBlock{}, TranslationBlock{}, false
}

// conversionWorker runs the image queue: one pool shared by every document,
// with as many requests in flight as the reading setting allows.
func (s *Server) conversionWorker(ctx context.Context) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	var workers sync.WaitGroup
	defer workers.Wait()
	slots := make(chan struct{}, maxFormulaConcurrency)
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		limit := s.conversionConcurrency()
		for len(slots) < limit {
			doc, block, row, ok := s.claimConversion(ctx)
			if !ok {
				break
			}
			slots <- struct{}{}
			workers.Add(1)
			go func() {
				defer workers.Done()
				defer func() { <-slots }()
				s.convertImage(ctx, doc, block, row)
			}()
		}
	}
}

// conversionRun is one conversion in flight. Pausing its document cancels it
// unless it is an explicit request, which a paused document still runs.
type conversionRun struct {
	explicit bool
	cancel   context.CancelFunc
}

// trackConversion registers a conversion in flight until done is called.
func (s *Server) trackConversion(ctx context.Context, documentID string, explicit bool) (context.Context, func()) {
	ctx, cancel := context.WithCancel(ctx)
	run := &conversionRun{explicit: explicit, cancel: cancel}
	s.conversionMu.Lock()
	if s.conversionRuns == nil {
		s.conversionRuns = map[string]map[*conversionRun]struct{}{}
	}
	if s.conversionRuns[documentID] == nil {
		s.conversionRuns[documentID] = map[*conversionRun]struct{}{}
	}
	s.conversionRuns[documentID][run] = struct{}{}
	s.conversionMu.Unlock()
	// Pause disables the document before cancelling registered work. Recheck
	// after registration to catch a pause between claim and dispatch.
	if !explicit {
		s.processingMu.Lock()
		p, err := s.Store.processing(documentID)
		if err != nil || !p.Enabled || s.blockedProcessing[documentID] {
			cancel()
		}
		s.processingMu.Unlock()
	}
	return ctx, func() {
		s.conversionMu.Lock()
		delete(s.conversionRuns[documentID], run)
		if len(s.conversionRuns[documentID]) == 0 {
			delete(s.conversionRuns, documentID)
		}
		s.conversionMu.Unlock()
		cancel()
	}
}

// cancelAutomaticConversions stops a paused document's automatic conversions
// in flight. Each saves its row pending, and the disabled document keeps the
// queue from claiming it again until translation resumes.
func (s *Server) cancelAutomaticConversions(documentID string) {
	s.conversionMu.Lock()
	defer s.conversionMu.Unlock()
	for run := range s.conversionRuns[documentID] {
		if !run.explicit {
			run.cancel()
		}
	}
}

// convertImage runs one claimed conversion and saves only a complete, validated
// answer. A provider rejection the user must resolve returns the row to the
// queue and makes the document wait until a connection change wakes it.
func (s *Server) convertImage(ctx context.Context, documentID string, b PDFBlock, row TranslationBlock) {
	manual := row.Priority == manualConversionPriority
	ctx, done := s.trackConversion(ctx, documentID, manual)
	defer done()
	wakes := s.processingWakes.Load()
	var image []byte
	callErr := ctx.Err()
	if callErr == nil {
		image, callErr = os.ReadFile(filepath.Join(s.analysisDir(documentID), b.Image))
	}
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
	blocked := ctx.Err() == nil && agentBlocked(callErr)
	status, message := "complete", ""
	switch {
	case ctx.Err() != nil, blocked:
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
	if err := s.saveConversionRow(documentID, row); err != nil {
		s.diagnosticEvent(slog.LevelError, "translation.item_failed", "documentId", documentID, "blockId", b.ID, "phase", row.Conversion, "reasonCode", "save_failed")
		return
	}
	if ctx.Err() != nil {
		return
	}
	if blocked && s.processingWakes.Load() != wakes {
		// A connection changed meanwhile: retry instead of waiting.
		return
	}
	if blocked && !s.conversionSettings().original(row.Conversion) {
		reason := string(errorKind(callErr))
		s.setConversionStage(documentID, &ProcessingStage{Status: "waiting", Detail: "公式与表格转换已暂停：" + callErr.Error()}, reason)
		s.diagnosticEvent(slog.LevelWarn, "translation.agent_blocked", "documentId", documentID, "phase", row.Conversion, "errorCode", reason)
		return
	}
	if m, err := s.readLayout(documentID); err == nil {
		s.refreshConversions(documentID, m, false)
	}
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

// setConversionStage saves the document's image stage without touching its
// text translation stage.
func (s *Server) setConversionStage(documentID string, stage *ProcessingStage, waitReason string) {
	s.processingMu.Lock()
	defer s.processingMu.Unlock()
	p, err := s.Store.processing(documentID)
	if err != nil {
		return
	}
	p.Converting, p.WaitReason, p.convertingUpdate = stage, waitReason, true
	_ = s.Store.saveProcessing(p)
}

// A waiting stage stays waiting while it has work and the model is unavailable.
func (s *Server) refreshConversions(documentID string, m layoutManifest, resume bool) {
	// Serialize the snapshot with publication so a settings change cannot
	// overwrite a worker's newer completion with an older pending count.
	s.processingMu.Lock()
	defer s.processingMu.Unlock()
	items, err := s.translations(documentID, m)
	if err != nil {
		return
	}
	done, failed, total, automatic := conversionProgress(items, s.conversionSettings())
	p, err := s.Store.processing(documentID)
	if err != nil {
		return
	}
	if p.Converting == nil && total == 0 {
		return
	}
	switch {
	case done+failed == total:
		p.Converting = &ProcessingStage{Status: "complete", Detail: "图片转换已完成"}
	case !resume && p.Converting != nil && p.Converting.Status == "waiting":
	default:
		p.Converting = &ProcessingStage{Status: "running", Detail: "正在转换公式与表格"}
	}
	if resume && (p.Translating == nil || p.Translating.Status != "waiting") {
		p.WaitReason = ""
	}
	p.AutomaticConversionBlock = automatic
	p.ConversionsDone, p.ConversionsTotal, p.convertingUpdate = done, total, true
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

// conversionRow reads a block's stored conversion row, or its unrequested
// default. ok is false when the block has no image work.
func (s *Server) conversionRow(documentID string, b PDFBlock) (TranslationBlock, bool, error) {
	item, ok := conversionItem(b)
	if !ok {
		return TranslationBlock{}, false, nil
	}
	kind := item.Conversion
	var body string
	err := s.Store.DB.QueryRow("SELECT body FROM translations WHERE document_id=? AND block_id=? AND source_hash=?", documentID, item.BlockID, item.SourceHash).Scan(&body)
	if errors.Is(err, sql.ErrNoRows) {
		if source := translationSource(b); source != "" {
			var caption string
			err = s.Store.DB.QueryRow("SELECT body FROM translations WHERE document_id=? AND block_id=? AND source_hash=?", documentID, b.ID, translationHash(source)).Scan(&caption)
			var t TranslationBlock
			if err == nil && json.Unmarshal([]byte(caption), &t) == nil {
				item, _ = nestedConversion(t, item)
			} else if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return TranslationBlock{}, false, err
			}
		}
		return item, true, nil
	}
	if err != nil {
		return TranslationBlock{}, false, err
	}
	item.Conversion = ""
	if err = json.Unmarshal([]byte(body), &item); err != nil {
		return TranslationBlock{}, false, err
	}
	// Rows saved before conversions had their own queue (released formula
	// rows) carry no kind: an unmarked pending row was left by the old
	// translation stage and must be requeued to reach the image queue.
	if item.Conversion == "" {
		item.Conversion, item.legacy = kind, true
	}
	return item, true, nil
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
	if kind, _, ok := conversionWork(block); !ok || s.conversionSettings().original(kind) {
		fail(w, 409, "该段落没有可转换的图片")
		return
	}
	if !s.formulaAgentReady(s.aiConfig()) {
		fail(w, 409, "公式与表格转换需要能识别图片的模型，请先在设置中完成图片能力测试")
		return
	}
	if err = s.queueConversions(d.ID, []PDFBlock{block}, true, manualConversionPriority); err != nil {
		fail(w, 500, "无法保存转换任务")
		return
	}
	// Asking again is consent to retry a document that waited on its provider.
	s.refreshConversions(d.ID, m, true)
	s.diagnosticEvent(slog.LevelInfo, "translation.conversion_queued", "documentId", d.ID, "blockId", block.ID)
	respond(w, 202, map[string]bool{"queued": true})
}
