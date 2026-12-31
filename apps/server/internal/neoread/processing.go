package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

type ProcessingStage struct {
	Status  string `json:"status"`
	Detail  string `json:"detail"`
	Warning string `json:"warning,omitempty"`
}
type Processing struct {
	AutoTranslateMaxPages *int `json:"autoTranslateMaxPages,omitempty"`
	ManualTranslation     bool `json:"manualTranslation,omitempty"`
	Enabled               bool `json:"enabled"`
	EPUBManual            bool `json:"epubManual,omitempty"`
	Retranslating         bool `json:"retranslating,omitempty"`
	// Reparsing is set from a re-recognition request until its new layout is
	// published; the run lives in the translation lane, but nothing is translated yet.
	Reparsing      bool   `json:"reparsing,omitempty"`
	LayoutRevision string `json:"layoutRevision,omitempty"`
	// TranslationBlocks isolates explicit units from inactive full-document work.
	TranslationBlocks    []string `json:"translationBlocks,omitempty"`
	TranslationScopeKind string   `json:"translationScopeKind,omitempty"`
	// Chapter is a book chapter waiting for its pages to be parsed.
	Chapter     *PageRange       `json:"chapter,omitempty"`
	Translating *ProcessingStage `json:"translating,omitempty"`
	// Converting is the image queue's stage: formulas and tables, independent
	// of text translation.
	Converting       *ProcessingStage `json:"converting,omitempty"`
	ConversionsDone  int              `json:"conversionsDone,omitempty"`
	ConversionsTotal int              `json:"conversionsTotal,omitempty"`
	// convertingUpdate marks a save from the image queue: only these replace
	// the conversion stage, so text lane saves never overwrite its progress.
	convertingUpdate  bool
	lane              string
	resetStages       bool
	wakeStages        bool
	recoverStages     bool
	queueTranslation  bool
	enable            bool
	UsageTracked      bool   `json:"usageTracked,omitempty"`
	StartedAt         string `json:"startedAt,omitempty"`
	CompletedAt       string `json:"completedAt,omitempty"`
	Incomplete        bool   `json:"incomplete"`
	DocumentID        string `json:"documentId"`
	Phase             string `json:"phase"`
	Status            string `json:"status"`
	PagesDone         int    `json:"pagesDone"`
	PagesTotal        int    `json:"pagesTotal"`
	TranslationsDone  int    `json:"translationsDone"`
	TranslationsTotal int    `json:"translationsTotal"`
	Detail            string `json:"detail"`
	// WaitReason names a provider rejection behind a waiting status:
	// authentication, permission or billing. Empty for an unusable agent.
	WaitReason string `json:"waitReason,omitempty"`
	Warning    string `json:"warning,omitempty"`
	UpdatedAt  string `json:"updatedAt"`
}
type pdfPageBounds struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

type pdfOCRLine struct {
	Text   string        `json:"text"`
	Bounds pdfPageBounds `json:"bounds"`
}

type PDFBlock struct {
	ID     string        `json:"id"`
	Page   int           `json:"page"`
	Label  string        `json:"label"`
	Bounds pdfPageBounds `json:"bounds"`
	Text   string        `json:"text"`
	// Text with layout sub- and superscripts marked, sent to the translation
	// model; absent when identical to Text.
	MathText string       `json:"mathText,omitempty"`
	Image    string       `json:"image,omitempty"`
	Caption  string       `json:"caption,omitempty"`
	OCR      bool         `json:"ocr,omitempty"`
	OCRLines []pdfOCRLine `json:"ocrLines,omitempty"`
}
type layoutManifest struct {
	// Unfiltered reading order for scoped translation. Never send its text as context.
	readingOrder []PDFBlock
	// PDF document information (Title, Author, …) as read by PDF.js.
	Metadata             map[string]any `json:"metadata"`
	ScanDetectionVersion int            `json:"scanDetectionVersion,omitempty"`
	IncompletePages      []int          `json:"incompletePages"`
	// ParsedPages lists the pages of a book parsed so far; empty means all.
	ParsedPages []int      `json:"parsedPages,omitempty"`
	Pages       int        `json:"pages"`
	Blocks      []PDFBlock `json:"blocks"`
	Warnings    []string   `json:"warnings"`
}

var blockIDPattern = regexp.MustCompile(`^p[1-9][0-9]*-b[1-9][0-9]*$`)

// Older caches treated every page without a text layer as incomplete. Keep
// wire compatibility while dropping only that obsolete warning, not real errors.
var legacyNoTextWarning = regexp.MustCompile(`第 [0-9]+ 页无可提取文字；尚未接入 OCR，正文不完整。`)

func withoutNoTextWarning(value string) string {
	return strings.TrimSpace(legacyNoTextWarning.ReplaceAllString(value, ""))
}

func normalizeNoTextProcessing(p *Processing) {
	p.Incomplete = false
	p.Warning = withoutNoTextWarning(p.Warning)
	if p.Detail == "部分就绪：有页面缺少可提取文字，尚未接入 OCR" {
		p.Detail = "正文翻译已就绪"
	}
	if p.Translating != nil {
		p.Translating.Warning = withoutNoTextWarning(p.Translating.Warning)
	}
}

func (s *Store) processing(id string) (Processing, error) {
	var p Processing
	var body string
	e := s.DB.QueryRow("SELECT body FROM document_processing WHERE document_id=?", id).Scan(&body)
	if e == nil {
		e = json.Unmarshal([]byte(body), &p)
	}
	normalizeNoTextProcessing(&p)
	return p, e
}
func (s *Store) saveProcessing(p Processing) error {
	s.processingWriteMu.Lock()
	defer s.processingWriteMu.Unlock()
	if p.lane != "" || p.resetStages || p.wakeStages || p.recoverStages || p.queueTranslation || p.enable || p.convertingUpdate {
		current, err := s.processing(p.DocumentID)
		if err != nil {
			return err
		}
		p = mergeProcessing(current, p)
	}
	normalizeNoTextProcessing(&p)
	p.UpdatedAt = now()
	b, e := json.Marshal(p)
	if e != nil {
		return e
	}
	_, e = s.DB.Exec("INSERT INTO document_processing(document_id,phase,status,body) VALUES(?,?,?,?) ON CONFLICT(document_id) DO UPDATE SET phase=excluded.phase,status=excluded.status,body=excluded.body", p.DocumentID, p.Phase, p.Status, b)
	return e
}
func initialProcessing(id string) Processing {
	return Processing{UsageTracked: true, DocumentID: id, Phase: "learning", Status: "paused", Detail: "翻译未开始", UpdatedAt: now()}
}

// Rows written before pause controls always ran; keep them runnable so queued,
// interrupted and retried work still continues.
func (s *Store) enableLegacyProcessing() error {
	_, err := s.DB.Exec("UPDATE document_processing SET body=json_set(body,'$.enabled',json('true')) WHERE json_type(body,'$.enabled') IS NULL")
	return err
}

// Older translation pause controls could also stop initial paper parsing.
// Resume only that local stage and retain the user's decision not to translate.
func (s *Store) recoverPausedPaperParsing() error {
	_, err := s.DB.Exec(`UPDATE document_processing
 SET status='queued',body=json_set(body,'$.enabled',json('true'),'$.status','queued',
 '$.detail','等待解析 PDF','$.autoTranslateMaxPages',0,'$.updatedAt',?)
 WHERE phase='learning' AND status='paused' AND json_extract(body,'$.enabled')=0
 AND COALESCE(json_extract(body,'$.retranslating'),0)=0
 AND document_id IN (SELECT id FROM documents WHERE type='pdf' AND library='papers')`, now())
	return err
}

// Imports and explicit reparses capture this preference; settings never wake a job.
// PDF books wait for an explicit chapter request before layout or translation.
func importedProcessing(id, library, value string) Processing {
	p := initialProcessing(id)
	var settings struct {
		AutoTranslateMaxPages *int `json:"autoTranslateMaxPages"`
	}
	if library == "books" {
		// Book chapters are parsed and translated when the reader asks.
		p.Enabled = true
		p.Translating = &ProcessingStage{Status: "complete", Detail: "可按章节翻译"}
		aggregateProcessing(&p)
		return p
	}
	// Automatic translation spends model quota, so it stays off until the user sets a page limit.
	limit := 0
	if value != "" && json.Unmarshal([]byte(value), &settings) == nil && settings.AutoTranslateMaxPages != nil {
		limit = *settings.AutoTranslateMaxPages
	}
	p.AutoTranslateMaxPages = &limit
	p.Enabled, p.Status, p.Detail = true, "queued", "等待解析 PDF"
	return p
}

// A migration batch explicitly chooses translation independently of global settings.
// Keep original parsing queued even when translation is disabled; books stay on demand.
func batchImportProcessing(d Document, autoTranslate bool) Processing {
	p := initialDocumentProcessing(d, `{"autoTranslateMaxPages":0}`)
	if d.Type == "pdf" && d.Library == "papers" && autoTranslate {
		p.AutoTranslateMaxPages = nil
	}
	return p
}

// EPUB has no layout pass and waits for explicit chapter requests.
func initialDocumentProcessing(d Document, settings string) Processing {
	if d.Type == "pdf" {
		return importedProcessing(d.ID, d.Library, settings)
	}
	p := initialProcessing(d.ID)
	p.Enabled = true
	p.EPUBManual = true
	p.Translating = &ProcessingStage{Status: "complete", Detail: "可按章节翻译"}
	aggregateProcessing(&p)
	return p
}
func (s *Store) enqueueDocument(d Document) error {
	var value string
	_ = s.DB.QueryRow("SELECT value FROM settings WHERE key='neoread'").Scan(&value)
	p := initialDocumentProcessing(d, value)
	b, _ := json.Marshal(p)
	_, e := s.DB.Exec("INSERT OR IGNORE INTO document_processing(document_id,phase,status,body) VALUES(?,?,?,?)", d.ID, p.Phase, p.Status, b)
	if e == nil {
		e = s.queueDocumentCorpus(d.ID)
		if e == nil {
			e = queueImportedOverview(s.DB, d.ID, value)
		}
	}
	return e
}
func (s *Server) processingList(w http.ResponseWriter, r *http.Request) {
	books, e := s.Store.bookLayoutJobs()
	if e != nil {
		fail(w, 500, "无法读取解析进度")
		return
	}
	rows, e := s.Store.DB.Query("SELECT body FROM document_processing ORDER BY rowid DESC")
	if e != nil {
		fail(w, 500, "无法读取解析进度")
		return
	}
	defer rows.Close()
	type processingView struct {
		Processing
		BookLayout *bookLayoutProgress `json:"bookLayout,omitempty"`
	}
	out := []processingView{}
	for rows.Next() {
		var b string
		var p Processing
		if rows.Scan(&b) != nil || json.Unmarshal([]byte(b), &p) != nil {
			fail(w, 500, "解析进度损坏")
			return
		}
		normalizeNoTextProcessing(&p)
		view := processingView{Processing: p}
		if job, ok := books[p.DocumentID]; ok {
			view.BookLayout = &job
		}
		out = append(out, view)
	}
	respond(w, 200, out)
}
func (s *Server) retryProcessing(w http.ResponseWriter, r *http.Request) {
	d, e := s.Store.Document(r.PathValue("id"))
	if e != nil {
		fail(w, 404, "文档不存在")
		return
	}
	s.processingMu.Lock()
	defer s.processingMu.Unlock()
	p, e := s.Store.processing(d.ID)
	if e != nil {
		e = s.Store.enqueueDocument(d)
		if e == nil {
			p, e = s.Store.processing(d.ID)
		}
	}
	if e != nil {
		fail(w, 500, "无法创建解析任务")
		return
	}
	if !p.Enabled {
		fail(w, 409, "请先开始翻译")
		return
	}
	if p.Status == "complete" || (p.Status == "running" && !hasFailedStage(p)) {
		respond(w, 200, p)
		return
	}
	p.Status = "queued"
	p.Detail = "等待继续处理"
	p.resetStages = true
	if e = s.retryFailedTranslations(d, p); e != nil {
		fail(w, 500, "无法恢复翻译任务")
		return
	}
	if e = s.Store.saveProcessing(p); e != nil {
		fail(w, 500, "无法继续处理")
		return
	}
	latest, err := s.Store.processing(d.ID)
	if err != nil {
		fail(w, 500, "无法读取处理状态")
		return
	}
	respond(w, 200, latest)
}
func (s *Server) documentBlocks(w http.ResponseWriter, r *http.Request) {
	d, e := s.Store.Document(r.PathValue("id"))
	if e != nil {
		fail(w, 404, "文档不存在")
		return
	}
	if d.Library == "books" {
		_ = s.Store.prioritizeBookLayout(d.ID)
	}
	manifest, e := s.readLayout(d.ID)
	if e != nil {
		respond(w, 200, []PDFBlock{})
		return
	}
	if from := cachedScanCandidate(manifest); from > 0 {
		s.probeCachedScan(d, from)
	}
	blocks := []PDFBlock{}
	for _, b := range manifest.Blocks {
		if b.Image != "" || strings.TrimSpace(b.Text) != "" {
			blocks = append(blocks, b)
		}
	}
	respond(w, 200, blocks)
}
func (s *Server) analysisDir(id string) string {
	return filepath.Join(s.Store.Root, "cache", id, "analysis")
}
func (s *Server) readLayout(id string) (layoutManifest, error) {
	return readValidatedLayout(filepath.Join(s.analysisDir(id), "manifest.json"))
}
func readValidatedLayout(path string) (layoutManifest, error) {
	var m layoutManifest
	b, e := os.ReadFile(path)
	if e != nil {
		return m, e
	}
	if len(b) > 32<<20 {
		return m, errors.New("版面索引过大")
	}
	e = json.Unmarshal(b, &m)
	if e != nil || m.Pages < 1 {
		return m, errors.New("版面索引无效")
	}
	// Identifiers name image files and must be exact. Bounds only place
	// highlights and crops: text past the page edge is clipped to the page,
	// and a block with no area on a page of the document is left out.
	blocks := m.Blocks[:0]
	for _, b := range m.Blocks {
		if !blockIDPattern.MatchString(b.ID) || (b.Image != "" && !validBlockImage(b)) {
			return m, errors.New("版面块标识无效")
		}
		r := b.Bounds
		if b.Page < 1 || b.Page > m.Pages {
			continue
		}
		if r.X < 0 || r.Y < 0 || r.X+r.Width > 1 || r.Y+r.Height > 1 {
			x, y := max(r.X, 0), max(r.Y, 0)
			r = pdfPageBounds{X: x, Y: y, Width: min(r.X+r.Width, 1) - x, Height: min(r.Y+r.Height, 1) - y}
		}
		if !(r.Width > 0) || !(r.Height > 0) {
			continue
		}
		b.Bounds = r
		blocks = append(blocks, b)
	}
	m.Blocks = blocks
	m.IncompletePages = nil
	warnings := []string{}
	for _, warning := range m.Warnings {
		if value := withoutNoTextWarning(warning); value != "" {
			warnings = append(warnings, value)
		}
	}
	m.Warnings = warnings
	return m, nil
}

func (s *Server) awaitProcessing(w http.ResponseWriter, r *http.Request) bool {
	select {
	case <-s.processingInitialized:
		if s.processingInitErr != nil {
			fail(w, http.StatusServiceUnavailable, "后台处理启动失败")
			return false
		}
		return true
	case <-r.Context().Done():
		return false
	}
}

// StartProcessingAsync exposes settings and assets before background recovery.
// The returned stop waits for initialization and all workers before DB closure.
func (s *Server) StartProcessingAsync(parent context.Context) func() {
	ctx, cancel := context.WithCancel(parent)
	initialized, done := make(chan struct{}), make(chan struct{})
	s.processingInitialized = initialized
	go func() {
		defer close(done)
		started := time.Now()
		stop, err := s.startProcessing(ctx)
		s.processingInitErr = err
		close(initialized)
		defer stop()
		if err != nil {
			s.diagnosticEvent(slog.LevelError, "startup.processing_failed", "errorCode", "prepare_epub_processing", "durationMs", time.Since(started).Milliseconds())
			return
		}
		if ctx.Err() == nil {
			s.diagnosticEvent(slog.LevelInfo, "startup.processing_ready", "durationMs", time.Since(started).Milliseconds())
		}
		<-ctx.Done()
	}()
	return func() { cancel(); <-done }
}

// A layout queue keeps imports responsive; the post-layout queue translates.
// Stop waits for children before the library database is closed.
func (s *Server) StartProcessing(parent context.Context) func() {
	stop, _ := s.startProcessing(parent)
	return stop
}

func (s *Server) startProcessing(parent context.Context) (func(), error) {
	ctx, cancel := context.WithCancel(parent)
	if err := s.Store.recoverUsage(); err != nil {
		log.Printf("cannot recover processing usage: %v", err)
	}
	if err := s.Store.dropSettlingState(); err != nil {
		log.Printf("cannot migrate processing state: %v", err)
	}
	if err := s.Store.enableLegacyProcessing(); err != nil {
		log.Printf("cannot migrate processing state: %v", err)
	}
	if err := s.Store.recoverPausedPaperParsing(); err != nil {
		log.Printf("cannot recover paper parsing: %v", err)
	}
	if err := s.Store.prepareManualEPUBProcessing(); err != nil {
		log.Printf("cannot prepare EPUB processing: %v", err)
		return cancel, err
	}
	var workers sync.WaitGroup
	workers.Add(1)
	go func() { defer workers.Done(); s.conversionWorker(ctx) }()
	workers.Add(1)
	go func() { defer workers.Done(); s.sealOriginals(ctx) }()
	workers.Add(1)
	go func() {
		defer workers.Done()
		if ctx.Err() != nil {
			return
		}
		if err := s.fillEPUBBookMetadataContext(ctx); err != nil {
			log.Printf("cannot read EPUB book details: %v", err)
		}
	}()
	if _, e := s.Store.DB.Exec("UPDATE document_overview_jobs SET status='queued' WHERE status='running'"); e != nil {
		log.Printf("cannot recover document overviews: %v", e)
	}
	if _, e := s.Store.DB.Exec("UPDATE document_corpus_jobs SET status='queued' WHERE status='running'"); e != nil {
		log.Printf("cannot recover document indexing: %v", e)
	}
	s.recoverConversions()
	if _, e := s.Store.DB.Exec(`INSERT OR IGNORE INTO document_corpus_jobs(document_id,status)
 SELECT d.id,'queued' FROM documents d LEFT JOIN document_corpora c ON c.document_id=d.id
 WHERE c.document_id IS NULL AND d.deleted_at=''`); e != nil {
		log.Printf("cannot queue document indexing: %v", e)
	}
	rows, e := s.Store.DB.Query("SELECT body FROM document_processing WHERE status='running' OR (json_valid(body) AND json_extract(body,'$.translating.status')='running')")
	if e == nil {
		var pending []Processing
		for rows.Next() {
			var b string
			var p Processing
			if rows.Scan(&b) == nil && json.Unmarshal([]byte(b), &p) == nil {
				pending = append(pending, p)
			}
		}
		rows.Close()
		for _, p := range pending {
			if !p.Enabled && len(p.TranslationBlocks) == 0 {
				continue
			}
			p.Status = "queued"
			p.Detail = "继续上次的处理"
			p.recoverStages = true
			_ = s.Store.saveProcessing(p)
		}
	}
	for _, phase := range processingLanes(physicalMemoryBytes()) {
		workers.Add(1)
		go func(phase string) {
			defer workers.Done()
			active := make(chan struct{}, maxDocumentConcurrency)
			tick := time.NewTicker(time.Second)
			defer tick.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-tick.C:
				}
				limit := 1
				if phase == "translating" {
					limit = s.documentConcurrency()
				}
				// Lowering the limit drains existing jobs without interrupting them.
				for range limit - len(active) {
					s.processingMu.Lock()
					var body string
					// Documents in the trash keep their queue position until restored.
					e := s.Store.DB.QueryRow("SELECT p.body FROM document_processing p JOIN documents d ON d.id=p.document_id WHERE p.phase=? AND p.status='queued' AND (json_extract(p.body,'$.enabled')=1 OR json_array_length(json_extract(p.body,'$.translationBlocks'))>0) AND d.deleted_at='' ORDER BY p.rowid LIMIT 1", phase).Scan(&body)
					var p Processing
					if e == nil {
						e = json.Unmarshal([]byte(body), &p)
					}
					if e == nil && (s.activeProcessing[p.DocumentID] != nil || s.blockedProcessing[p.DocumentID]) {
						e = errors.New("processing still finishing")
					}
					var task *documentTask
					workContext := ctx
					if e == nil {
						task = &documentTask{done: make(chan struct{})}
						workContext, task.cancel = context.WithCancel(ctx)
						if s.activeProcessing == nil {
							s.activeProcessing = map[string]*documentTask{}
						}
						s.activeProcessing[p.DocumentID] = task
						p.Status = "running"
						if p.StartedAt == "" {
							p.StartedAt = now()
						}
						p.CompletedAt = ""
						e = s.Store.saveProcessing(p)
					}
					s.processingMu.Unlock()
					if e != nil {
						s.finishProcessingTask(p.DocumentID, task)
						break
					}
					active <- struct{}{}
					workers.Add(1)
					go func() {
						defer workers.Done()
						defer func() { <-active }()
						defer s.finishProcessingTask(p.DocumentID, task)
						s.runProcessingTask(workContext, phase, p)
					}()
				}
			}
		}(phase)
	}
	workers.Add(1)
	go func() { defer workers.Done(); s.corpusWorker(ctx) }()
	workers.Add(1)
	go func() { defer workers.Done(); s.bookLayoutWorker(ctx) }()
	workers.Add(1)
	go func() { defer workers.Done(); s.overviewWorker(ctx) }()
	workers.Add(1)
	go func() { defer workers.Done(); s.classificationWorker(ctx) }()
	workers.Add(1)
	go func() { defer workers.Done(); s.metadataWorker(ctx) }()
	workers.Add(1)
	go func() { defer workers.Done(); s.paperRefreshWorker(ctx) }()
	return func() { cancel(); workers.Wait() }, nil
}

func (s *Server) runProcessingTask(ctx context.Context, phase string, p Processing) {
	work, finish, startErr := s.beginDocumentTask(ctx, p.DocumentID)
	if startErr != nil {
		// Leave a task that could not register runnable for the next poll.
		p.Status = "queued"
		p.Detail = "等待继续处理"
		_ = s.Store.saveProcessing(p)
		return
	}
	defer finish()
	var e error
	taskID := id()
	taskStarted := time.Now()
	s.diagnosticEvent(slog.LevelInfo, "processing.start", "taskId", taskID, "documentId", p.DocumentID, "phase", phase)
	if phase == "learning" {
		finishStage, stageErr := s.startUsageStage(p.DocumentID, "learning")
		if stageErr != nil {
			e = stageErr
		} else {
			e = s.learnPDF(work, &p)
			if endErr := finishStage(); e == nil {
				e = endErr
			}
		}
	} else {
		e = s.processTranslation(work, &p)
	}
	if e != nil && phase == "learning" {
		if ctx.Err() != nil {
			p.Status = "queued"
			p.Detail = "已暂停，将在下次启动时继续"
		} else {
			p.Status = "failed"
			p.Detail = e.Error()
		}
		_ = s.Store.saveProcessing(p)
	}
	level := slog.LevelInfo
	kind := ErrorKind("")
	if e != nil {
		level = slog.LevelError
		kind = errorKind(e)
	}
	s.diagnosticEvent(level, "processing.finish", "taskId", taskID, "durationMs", time.Since(taskStarted).Milliseconds(), "documentId", p.DocumentID, "phase", phase, "errorCode", kind)
}

// wakeProcessing resumes work that waited for a connection. Callers may hold
// configMu (a config save wakes under it), so nothing here takes configMu.
func (s *Server) wakeProcessing() {
	if _, err := s.Store.DB.Exec("UPDATE document_overview_jobs SET status='queued',error='' WHERE status='waiting'"); err != nil {
		log.Printf("cannot wake overview jobs: %v", err)
	}
	s.wakeTranslations()
	// After processingMu is released: admitting conversions takes it again.
	s.queueWaitingConversions()
}

func (s *Server) wakeTranslations() {
	s.processingMu.Lock()
	defer s.processingMu.Unlock()
	s.processingWakes.Add(1)
	// Reset only jobs blocked on a missing connection, never interrupted/failed jobs.
	rows, e := s.Store.DB.Query("SELECT body FROM document_processing WHERE status='waiting' OR json_extract(body,'$.translating.status')='waiting'")
	if e != nil {
		return
	}
	var pending []Processing
	for rows.Next() {
		var b string
		var p Processing
		if rows.Scan(&b) == nil && json.Unmarshal([]byte(b), &p) == nil {
			pending = append(pending, p)
		}
	}
	rows.Close()
	for _, p := range pending {
		if !p.Enabled && len(p.TranslationBlocks) == 0 {
			continue
		}
		p.Status = "queued"
		p.Detail = "等待继续处理"
		p.WaitReason = ""
		p.wakeStages = true
		_ = s.Store.saveProcessing(p)
	}
}

// queueWaitingConversions lifts the conversion wait of documents whose image
// work waited for a usable vision route; their rows were queued when they
// started waiting, so the image queue picks them up on its next pass.
func (s *Server) queueWaitingConversions() {
	if !s.formulaAgentReady(s.readAIConfig()) {
		return
	}
	s.refreshConversionDocuments(`SELECT document_id FROM document_processing WHERE json_extract(body,'$.converting.status')='waiting'`, true)
}

func (s *Server) refreshConversionDocuments(query string, resume bool) {
	rows, err := s.Store.DB.Query(query)
	if err != nil {
		return
	}
	var docs []string
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			docs = append(docs, id)
		}
	}
	rows.Close()
	for _, id := range docs {
		if m, err := s.readLayout(id); err == nil {
			s.refreshConversions(id, m, resume)
		}
	}
}
func (s *Server) learnPDF(ctx context.Context, p *Processing) error {
	d, e := s.Store.Document(p.DocumentID)
	if e != nil {
		return e
	}
	// Persist the refresh before publishing changed layout, so an interrupted
	// parse still prepares its index after restart.
	if e = s.Store.queueDocumentCorpus(d.ID); e != nil {
		return e
	}
	if d.Library == "books" {
		if e = s.learnBookChapter(ctx, d, p); e != nil {
			return e
		}
	}
	m, e := s.readLayout(d.ID)
	if e != nil && d.Library != "books" {
		work := filepath.Join(s.Store.Root, "cache", d.ID, "analysis-work")
		if e = s.runLayout(ctx, d, work, 0, 0, p); e != nil {
			return e
		}
		// A successful worker writes its manifest last. Publish the directory once.
		if _, e = os.Stat(s.analysisDir(d.ID)); e == nil {
			return errors.New("已有解析目录异常，已保留，未覆盖")
		}
		if e = os.Rename(work, s.analysisDir(d.ID)); e != nil {
			return errors.New("无法保存解析附件")
		}
		m, e = s.readLayout(d.ID)
	}
	if e != nil && d.Library == "books" {
		// No chapter has been parsed yet; nothing waits for translation.
		p.Translating = &ProcessingStage{Status: "complete", Detail: "可按章节翻译"}
		aggregateProcessing(p)
		return s.Store.saveProcessing(*p)
	}
	if e != nil {
		return e
	}
	// Publish searchable original passages as part of parsing, before the
	// translation lane. Index failure must not invalidate a successful parse.
	if _, indexErr := s.documentCorpus(ctx, d.ID, nil); indexErr != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		_ = s.Store.queueDocumentCorpus(d.ID)
	}
	p.PagesDone = m.Pages
	p.PagesTotal = m.Pages
	p.Warning = strings.Join(m.Warnings, " ")
	p.Incomplete = false
	items, e := s.translations(d.ID, m)
	if e != nil {
		return e
	}
	p.TranslationsDone, p.TranslationsTotal = translationCounts(items)
	// A paper in the reader's first language needs no automatic translation;
	// only an explicit request translates it, and a requested reparse is explicit.
	inFirstLanguage := !p.Retranslating && d.Library != "books" &&
		s.sameLanguagePDF(d.Metadata.Language, m)
	if limit := p.AutoTranslateMaxPages; inFirstLanguage || (limit != nil && (*limit == 0 || m.Pages > *limit)) {
		detail := "解析完成，等待手动翻译"
		if inFirstLanguage {
			detail = "解析完成，原文与首语言相同，未自动翻译"
		}
		p.Enabled = false
		p.ManualTranslation = true
		p.Phase, p.Status, p.Detail = "translating", "paused", detail
		p.Translating = &ProcessingStage{Status: "paused", Detail: "等待手动翻译"}
		return s.Store.saveProcessing(*p)
	}
	p.AutoTranslateMaxPages = nil
	p.Translating = &ProcessingStage{Status: "queued", Detail: "等待翻译正文与公式"}
	if p.TranslationsDone == p.TranslationsTotal {
		p.Translating.Status = "complete"
	}
	aggregateProcessing(p)
	return s.Store.saveProcessing(*p)
}
