package neoread

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const tableResult = "| A |\n| --- |\n| 1 |\n"

func TestOriginalImagesControlQueueAndRecovery(t *testing.T) {
	for _, tc := range []struct {
		settings       string
		formula, table bool
	}{
		{`{}`, false, false},
		{`{"formulaOriginal":false}`, true, false},
		{`{"tableOriginal":false}`, false, true},
		{`{"formulaOriginal":false,"tableOriginal":false}`, true, true},
	} {
		t.Run(tc.settings, func(t *testing.T) {
			s, _, m := formulaFixture(t)
			if _, err := s.Store.DB.Exec(`UPDATE settings SET value=? WHERE key='neoread'`, tc.settings); err != nil {
				t.Fatal(err)
			}
			if err := s.queueConversions("doc", m.Blocks, false, 1); err != nil {
				t.Fatal(err)
			}
			for i, want := range []bool{tc.formula, tc.table} {
				b := m.Blocks[i]
				if got := conversionStatus(t, s, b); (got.Status == "pending") != want {
					t.Fatalf("unexpected admission %s: %s", b.ID, got.Status)
				}
				if !want {
					if err := s.requestConversion("doc", b, 1); err != nil {
						t.Fatal(err)
					}
				}
			}
			seen := map[string]bool{}
			for {
				_, _, row, ok := s.claimConversion(t.Context())
				if !ok {
					break
				}
				seen[row.Conversion] = true
			}
			if seen[conversionFormula] != tc.formula || seen[conversionTable] != tc.table {
				t.Fatalf("claimed %v", seen)
			}
		})
	}
}

func TestOriginalImageSettingsRefreshPendingProgress(t *testing.T) {
	for _, stage := range []string{"running", "waiting"} {
		t.Run(stage, func(t *testing.T) {
			s, _, m := formulaFixture(t)
			if err := s.queueConversions("doc", m.Blocks, false, 1); err != nil {
				t.Fatal(err)
			}
			s.refreshConversions("doc", m, true)
			if stage == "waiting" {
				s.setConversionStage("doc", &ProcessingStage{Status: stage}, "missing_model")
			}
			check := func(body, status string, total int) {
				t.Helper()
				if w := request(t, s, "PUT", "/api/settings", strings.NewReader(body)); w.Code != 200 {
					t.Fatalf("save settings: %d %s", w.Code, w.Body.String())
				}
				p, err := s.Store.processing("doc")
				if err != nil || p.Converting == nil || p.Converting.Status != status || p.ConversionsTotal != total || p.ConversionsDone != 0 {
					t.Fatalf("%s: stage=%+v counts=%d/%d err=%v", body, p.Converting, p.ConversionsDone, p.ConversionsTotal, err)
				}
			}
			check(`{"formulaOriginal":true}`, stage, 1)
			check(`{"tableOriginal":true}`, "complete", 0)
			check(`{"tableOriginal":false}`, "running", 1)
			if _, _, row, ok := s.claimConversion(t.Context()); !ok || row.Conversion != conversionTable {
				t.Fatalf("expected the queued table to resume, got %+v", row)
			}
			check(`{"tableOriginal":true}`, "running", 1)
			saveCompleteTable(t, s, m.Blocks[1])
			s.refreshConversions("doc", m, false)
			p, err := s.Store.processing("doc")
			if err != nil || p.Converting == nil || p.Converting.Status != "complete" || p.ConversionsDone != 1 || p.ConversionsTotal != 1 {
				t.Fatalf("finished table and disabled formula: %+v %v", p, err)
			}
		})
	}
}

func TestOriginalImagesKeepResultsAndTextRetrySkipsFailures(t *testing.T) {
	s, p, m := formulaFixture(t)
	saveCompleteTable(t, s, m.Blocks[1])
	failed, _ := conversionItem(m.Blocks[0])
	failed.Status, failed.Error = "failed", "invalid result"
	if err := s.saveConversionRow("doc", failed); err != nil {
		t.Fatal(err)
	}
	before := databaseDigest(t, s)
	if _, err := s.Store.DB.Exec(`DELETE FROM settings WHERE key='neoread'`); err != nil {
		t.Fatal(err)
	}
	if err := s.queueConversions("doc", m.Blocks, true, 0); err != nil {
		t.Fatal(err)
	}
	if err := s.retryFailedTranslations(Document{ID: p.DocumentID, Type: "pdf"}, p); err != nil {
		t.Fatal(err)
	}
	if got := databaseDigest(t, s); got != before {
		t.Fatal("original mode changed a stored result")
	}
	if _, err := s.Store.DB.Exec(`INSERT INTO settings VALUES('neoread','{"formulaOriginal":false,"tableOriginal":false}')`); err != nil {
		t.Fatal(err)
	}
	if err := s.queueConversions("doc", m.Blocks, false, 0); err != nil {
		t.Fatal(err)
	}
	if got := databaseDigest(t, s); got != before {
		t.Fatal("reopening conversions reset a stored result")
	}
}

func saveCompleteTable(t *testing.T, s *Server, table PDFBlock) {
	t.Helper()
	caption := newTranslation(table)
	caption.Status, caption.Sentences = "complete", []TranslationSentence{{Source: table.Caption, Target: "表 5. 结果。"}}
	if err := s.saveTranslation("doc", caption); err != nil {
		t.Fatal(err)
	}
	conv, _ := conversionItem(table)
	conv.Status, conv.TableMarkdown = "complete", tableResult
	if err := s.saveConversionRow("doc", conv); err != nil {
		t.Fatal(err)
	}
}

// The reader's entry for a captioned table is its caption row, so admitting a
// run must consult the stored conversion row: a finished table is kept, not
// requeued and billed again, and it counts toward conversion progress.
func TestRunKeepsFinishedCaptionedTableConversion(t *testing.T) {
	s, _, m := formulaFixture(t)
	table := m.Blocks[1]
	saveCompleteTable(t, s, table)
	if err := s.queueConversions("doc", m.Blocks, false, 0); err != nil {
		t.Fatal(err)
	}
	if row := conversionStatus(t, s, table); row.Status != "complete" || row.TableMarkdown != tableResult {
		t.Fatalf("finished table requeued: %+v", row)
	}
	// The formula had no row and is now queued; the table is done.
	items, _ := s.translations("doc", m)
	if done, total := conversionCounts(items); done != 1 || total != 2 {
		t.Fatalf("conversion counts %d/%d: %+v", done, total, items)
	}
}

// A pending row whose block left the layout is retired instead of stopping
// every later conversion.
func TestStaleConversionRowDoesNotBlockQueue(t *testing.T) {
	s, _, m := formulaFixture(t)
	stale := TranslationBlock{BlockID: "p9-b9", SourceHash: translationHash("formula-image:v1:gone"), Status: "pending", Conversion: conversionFormula, Priority: 1}
	if err := s.saveConversionRow("doc", stale); err != nil {
		t.Fatal(err)
	}
	if err := s.requestConversion("doc", m.Blocks[1], 1); err != nil {
		t.Fatal(err)
	}
	_, block, _, ok := s.claimConversion(t.Context())
	if !ok || block.ID != m.Blocks[1].ID {
		t.Fatalf("stale row blocked the queue: %v %s", ok, block.ID)
	}
	var status string
	if err := s.Store.DB.QueryRow("SELECT status FROM translations WHERE block_id='p9-b9'").Scan(&status); err != nil || status != "idle" {
		t.Fatalf("stale row not retired: %q %v", status, err)
	}
}

// One document's conversions run in parallel up to the configured limit.
func TestOneDocumentClaimsSeveralConversions(t *testing.T) {
	s, _, m := formulaFixture(t)
	for _, b := range m.Blocks {
		if err := s.requestConversion("doc", b, 1); err != nil {
			t.Fatal(err)
		}
	}
	for i := range m.Blocks {
		if _, _, _, ok := s.claimConversion(t.Context()); !ok {
			t.Fatalf("claim %d refused while another conversion of the document ran", i)
		}
	}
}

// A provider rejection the user must resolve makes the document wait instead
// of retrying every second; a connection change resumes it.
func TestConversionRejectionWaitsUntilWoken(t *testing.T) {
	s, _, m := formulaFixture(t)
	var accepted atomic.Bool
	var calls atomic.Int32
	images := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if !accepted.Load() {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(401)
			_, _ = w.Write([]byte(`{"error":{"message":"rejected"}}`))
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		sendTranslationDelta(w, "$$x=1$$")
		finishTranslationStream(w)
	}))
	defer images.Close()
	configureFormulaTest(t, s, images.URL, images.URL)
	if err := s.requestConversion("doc", m.Blocks[0], 1); err != nil {
		t.Fatal(err)
	}
	drainConversions(t, s, 1)
	if calls.Load() != 1 {
		t.Fatalf("rejected conversion retried %d times", calls.Load())
	}
	p, _ := s.Store.processing("doc")
	if p.Converting == nil || p.Converting.Status != "waiting" || p.WaitReason != "authentication" {
		t.Fatalf("rejection did not wait: %+v %q", p.Converting, p.WaitReason)
	}
	if row := conversionStatus(t, s, m.Blocks[0]); row.Status != "pending" {
		t.Fatalf("rejected row not kept for retry: %+v", row)
	}
	accepted.Store(true)
	s.wakeProcessing()
	drainConversions(t, s, 1)
	if row := conversionStatus(t, s, m.Blocks[0]); row.Status != "complete" {
		t.Fatalf("conversion did not resume after wake: %+v", row)
	}
	// The wake lifts the wait only; the never requested table stays idle.
	if row := conversionStatus(t, s, m.Blocks[1]); row.Status != "idle" {
		t.Fatalf("wake queued unrequested work: %+v", row)
	}
	if p, _ = s.Store.processing("doc"); p.Converting == nil || p.Converting.Status != "complete" || p.WaitReason != "" {
		t.Fatalf("stage not resumed: %+v %q", p.Converting, p.WaitReason)
	}
}

// Streamed rows arrive one at a time; each is sent as the block's whole entry.
func TestStreamComposesConversionAndCaptionUpdates(t *testing.T) {
	s, _, m := formulaFixture(t)
	formula, table := m.Blocks[0], m.Blocks[1]
	saveCompleteTable(t, s, table)
	snapshot, _ := s.visibleTranslations("doc", m)
	c := newBlockComposer(m, snapshot)
	done, _ := conversionItem(formula)
	done.Status, done.FormulaMarkdown = "complete", "$$x=1$$\n"
	if got := c.apply(done); got.Status != "complete" || got.FormulaMarkdown != "$$x=1$$\n" {
		t.Fatalf("formula update sent stale: %+v", got)
	}
	caption := newTranslation(table)
	caption.Status, caption.Sentences = "complete", []TranslationSentence{{Source: table.Caption, Target: "表 5. 新译文。"}}
	got := c.apply(caption)
	if got.Sentences[0].Target != "表 5. 新译文。" || got.Table == nil || got.Table.Markdown != tableResult {
		t.Fatalf("caption update dropped the table: %+v %+v", got, got.Table)
	}
	conv, _ := conversionItem(table)
	conv.Status = "running"
	if got = c.apply(conv); got.Sentences[0].Target != "表 5. 新译文。" || got.Table == nil || got.Table.Status != "running" {
		t.Fatalf("conversion update lost the caption: %+v %+v", got, got.Table)
	}
}

// A chapter request after a finished reparse keeps finished conversions.
func TestChapterRequestDoesNotRedoFinishedConversions(t *testing.T) {
	s, _, m := formulaFixture(t)
	table := m.Blocks[1]
	saveCompleteTable(t, s, table)
	d, err := s.Store.Document("doc")
	if err != nil {
		t.Fatal(err)
	}
	s.processingMu.Lock()
	_, err = s.queueTranslationInput(d, m)
	s.processingMu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if row := conversionStatus(t, s, table); row.Status != "complete" || row.TableMarkdown != tableResult {
		t.Fatalf("chapter request redid a finished conversion: %+v", row)
	}
}

// Retranslating a chapter redoes its captioned tables' conversions too.
func TestChapterRetranslationRedoesCaptionedTable(t *testing.T) {
	s, _, m := formulaFixture(t)
	table := m.Blocks[1]
	saveCompleteTable(t, s, table)
	m.Blocks = m.Blocks[1:]
	s.processingMu.Lock()
	err := s.prepareChapterRetranslation("doc", m)
	s.processingMu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if row := conversionStatus(t, s, table); row.Status != "pending" || row.TableMarkdown != "" {
		t.Fatalf("captioned table not redone: %+v", row)
	}
}

// Only image-queue saves replace the conversion stage; a text lane save that
// carries an old copy leaves it alone.
func TestLaneSaveKeepsConversionStage(t *testing.T) {
	current := Processing{Converting: &ProcessingStage{Status: "running"}, ConversionsDone: 3, ConversionsTotal: 4}
	lane := Processing{lane: "translating", Status: "running", Converting: &ProcessingStage{Status: "waiting"}}
	if got := mergeProcessing(current, lane); got.Converting.Status != "running" || got.ConversionsDone != 3 {
		t.Fatalf("lane save replaced the conversion stage: %+v", got.Converting)
	}
	queue := Processing{Converting: &ProcessingStage{Status: "complete"}, ConversionsDone: 4, ConversionsTotal: 4, convertingUpdate: true}
	if got := mergeProcessing(current, queue); got.Converting.Status != "complete" || got.ConversionsDone != 4 {
		t.Fatalf("image queue save dropped: %+v", got.Converting)
	}
}

// Released versions stored formula rows without a conversion kind. They still
// read as conversions, leave text progress, and an interrupted one is requeued
// by the next run so the image queue can take it.
func TestLegacyFormulaRowsReadAsConversions(t *testing.T) {
	s, p, m := formulaFixture(t)
	formula := m.Blocks[0]
	conv, _ := conversionItem(formula)
	legacy := `{"blockId":"` + formula.ID + `","sourceHash":"` + conv.SourceHash + `","status":"pending","sentences":[]}`
	configureFormulaTest(t, s, "http://127.0.0.1:1", "http://127.0.0.1:1")
	if _, err := s.Store.DB.Exec("INSERT INTO translations(document_id,block_id,source_hash,status,body) VALUES('doc',?,?,'pending',?)", formula.ID, conv.SourceHash, legacy); err != nil {
		t.Fatal(err)
	}
	items, _ := s.translations("doc", m)
	if items[0].Conversion != conversionFormula {
		t.Fatalf("legacy formula read as text: %+v", items[0])
	}
	if _, total := translationCounts(items); total != 1 {
		t.Fatalf("legacy formula counted as a paragraph: %d", total)
	}
	if _, _, _, ok := s.claimConversion(t.Context()); ok {
		t.Fatal("unmarked row claimed before requeue")
	}
	if err := s.startConversions(&p, m); err != nil {
		t.Fatal(err)
	}
	_, block, _, ok := s.claimConversion(t.Context())
	if !ok || block.ID != formula.ID {
		t.Fatalf("legacy pending formula not requeued: %v %s", ok, block.ID)
	}
}

// Asking again while a conversion runs does not start a second provider call.
func TestConversionRequestKeepsRunningRow(t *testing.T) {
	s, _, m := formulaFixture(t)
	configureFormulaTest(t, s, "http://127.0.0.1:1", "http://127.0.0.1:1")
	if err := s.requestConversion("doc", m.Blocks[1], 1); err != nil {
		t.Fatal(err)
	}
	if _, _, _, ok := s.claimConversion(t.Context()); !ok {
		t.Fatal("not claimed")
	}
	if w := request(t, s, "POST", "/api/documents/doc/conversions", strings.NewReader(`{"blockId":"p1-b2"}`)); w.Code != 202 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if row := conversionStatus(t, s, m.Blocks[1]); row.Status != "running" {
		t.Fatalf("running conversion reset: %+v", row)
	}
	if _, _, _, ok := s.claimConversion(t.Context()); ok {
		t.Fatal("running conversion claimed twice")
	}
}

// An image-queue save built from an older read merges its stage into the
// current record instead of overwriting text lane progress saved meanwhile.
func TestConversionStageSaveKeepsLaneProgress(t *testing.T) {
	s, p, _ := formulaFixture(t)
	stale, err := s.Store.processing("doc")
	if err != nil {
		t.Fatal(err)
	}
	p.lane, p.Status, p.TranslationsDone, p.TranslationsTotal = "translating", "running", 5, 9
	if err = s.Store.saveProcessing(p); err != nil {
		t.Fatal(err)
	}
	stale.Converting, stale.convertingUpdate = &ProcessingStage{Status: "running"}, true
	if err = s.Store.saveProcessing(stale); err != nil {
		t.Fatal(err)
	}
	got, _ := s.Store.processing("doc")
	if got.TranslationsDone != 5 || got.Converting == nil || got.Converting.Status != "running" {
		t.Fatalf("stage save overwrote lane progress: done=%d converting=%+v", got.TranslationsDone, got.Converting)
	}
}

// Concurrency is 1–5: 0 is rejected, and a 0 saved by an older release, when
// it meant "off", now runs one conversion at a time.
func TestConversionConcurrencyNeverZero(t *testing.T) {
	s, _, _ := formulaFixture(t)
	if n := s.conversionConcurrency(); n != 2 {
		t.Fatalf("default conversion concurrency = %d, want 2", n)
	}
	for _, body := range []string{`{"formulaConcurrency":0}`, `{"formulaConcurrency":6}`} {
		if w := request(t, s, "PUT", "/api/settings", strings.NewReader(body)); w.Code != 400 {
			t.Fatalf("accepted %s: %d", body, w.Code)
		}
	}
	if _, err := s.Store.DB.Exec(`INSERT INTO settings VALUES('neoread','{"formulaConcurrency":0}') ON CONFLICT(key) DO UPDATE SET value=excluded.value`); err != nil {
		t.Fatal(err)
	}
	if n := s.conversionConcurrency(); n != 1 {
		t.Fatalf("stored 0 read as %d", n)
	}
}

// The reader reads an entry's sentences without a null check, so a conversion
// row always carries an array: rows saved now, and rows an earlier build of
// this branch stored as null.
func TestConversionRowsKeepSentenceArray(t *testing.T) {
	s, _, m := formulaFixture(t)
	formula := m.Blocks[0]
	if err := s.requestConversion("doc", formula, 1); err != nil {
		t.Fatal(err)
	}
	conv, _ := conversionItem(formula)
	var body string
	if err := s.Store.DB.QueryRow("SELECT body FROM translations WHERE document_id='doc' AND block_id=? AND source_hash=?", formula.ID, conv.SourceHash).Scan(&body); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(body, `"sentences":[]`) {
		t.Fatalf("stored row: %s", body)
	}
	captionless := m.Blocks[1]
	captionless.ID, captionless.Caption, captionless.Image = "p1-b3", "", "assets/p1-b3.png"
	m.Blocks = append(m.Blocks, captionless)
	old, _ := conversionItem(captionless)
	stored := `{"blockId":"p1-b3","sourceHash":"` + old.SourceHash + `","status":"failed","sentences":null,"conversion":"table","error":"boom"}`
	if _, err := s.Store.DB.Exec("INSERT INTO translations(document_id,block_id,source_hash,status,body) VALUES('doc','p1-b3',?,'failed',?)", old.SourceHash, stored); err != nil {
		t.Fatal(err)
	}
	items, err := s.translations("doc", m)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 3 {
		t.Fatalf("entries: %+v", items)
	}
	for _, item := range items {
		if item.Sentences == nil {
			t.Fatalf("entry without a sentence array: %+v", item)
		}
	}
}

// A release whose translation stage ran conversions left an interrupted
// formula row running, without a kind. The next run covering it requeues it;
// once this queue has claimed it, it is never reset again.
func TestLegacyRunningFormulaIsRequeued(t *testing.T) {
	s, p, m := formulaFixture(t)
	formula := m.Blocks[0]
	conv, _ := conversionItem(formula)
	legacy := `{"blockId":"` + formula.ID + `","sourceHash":"` + conv.SourceHash + `","status":"running","sentences":[]}`
	configureFormulaTest(t, s, "http://127.0.0.1:1", "http://127.0.0.1:1")
	if _, err := s.Store.DB.Exec("INSERT INTO translations(document_id,block_id,source_hash,status,body) VALUES('doc',?,?,'running',?)", formula.ID, conv.SourceHash, legacy); err != nil {
		t.Fatal(err)
	}
	s.recoverConversions()
	if err := s.startConversions(&p, m); err != nil {
		t.Fatal(err)
	}
	_, block, _, ok := s.claimConversion(t.Context())
	if !ok || block.ID != formula.ID {
		t.Fatalf("legacy running formula not requeued: %v %s", ok, block.ID)
	}
	if err := s.startConversions(&p, m); err != nil {
		t.Fatal(err)
	}
	if row := conversionStatus(t, s, formula); row.Status != "running" || row.legacy {
		t.Fatalf("claimed conversion reset: %+v", row)
	}
}

// A full retranslation snapshots finished conversions into
// translation_previous, and the reader prefers that snapshot while the row is
// redone. Once the conversion completes again the new result is shown.
func TestCompletedConversionReplacesPreviousSnapshot(t *testing.T) {
	s, _, m := formulaFixture(t)
	formula := m.Blocks[0]
	conv, _ := conversionItem(formula)
	conv.Status, conv.FormulaMarkdown = "complete", "$$old$$"
	if err := s.saveConversionRow("doc", conv); err != nil {
		t.Fatal(err)
	}
	// The copy retranslation.go makes before a full retranslation.
	if _, err := s.Store.DB.Exec(`INSERT INTO translation_previous(document_id,block_id,source_hash,body)
SELECT document_id,block_id,source_hash,body FROM translations WHERE document_id='doc' AND status='complete'`); err != nil {
		t.Fatal(err)
	}
	if err := s.queueConversions("doc", []PDFBlock{formula}, true, 0); err != nil {
		t.Fatal(err)
	}
	conv.FormulaMarkdown = "$$new$$"
	if err := s.saveConversionRow("doc", conv); err != nil {
		t.Fatal(err)
	}
	shown, err := s.visibleTranslations("doc", m)
	if err != nil {
		t.Fatal(err)
	}
	if shown[0].FormulaMarkdown != "$$new$$" {
		t.Fatalf("reader still shows the snapshot: %q", shown[0].FormulaMarkdown)
	}
}

// The earlier table build saved a captioned table's result inside its caption
// row. After upgrading, the table still shows, a run does not convert it
// again, and retranslating the caption keeps it.
func TestNestedTableResultFromEarlierBuild(t *testing.T) {
	s, p, m := formulaFixture(t)
	configureFormulaTest(t, s, "http://127.0.0.1:1", "http://127.0.0.1:1")
	table := m.Blocks[1]
	conv, _ := conversionItem(table)
	caption := newTranslation(table)
	caption.Status = "complete"
	caption.Sentences = []TranslationSentence{{Source: table.Caption, Target: "表 5. 结果。"}}
	caption.Table = &TableConversion{Source: conv.SourceHash, Status: "complete", Markdown: tableResult}
	if _, err := s.Store.DB.Exec("INSERT INTO translations(document_id,block_id,source_hash,status,body) VALUES('doc',?,?,'complete',?)", table.ID, caption.SourceHash, jsonText(caption)); err != nil {
		t.Fatal(err)
	}
	shown := func() *TableConversion {
		t.Helper()
		items, err := s.visibleTranslations("doc", m)
		if err != nil {
			t.Fatal(err)
		}
		return items[1].Table
	}
	if got := shown(); got == nil || got.Status != "complete" || got.Markdown != tableResult {
		t.Fatalf("nested result not shown: %+v", got)
	}
	if err := s.startConversions(&p, m); err != nil {
		t.Fatal(err)
	}
	if row := conversionStatus(t, s, table); row.Status != "complete" {
		t.Fatalf("nested result queued again: %+v", row)
	}
	p.Phase, p.Status, p.Enabled = "ready", "complete", true
	if _, err := s.Store.DB.Exec("UPDATE document_processing SET phase=?,status=?,body=? WHERE document_id='doc'", p.Phase, p.Status, jsonText(p)); err != nil {
		t.Fatal(err)
	}
	if w := request(t, s, "POST", "/api/documents/doc/translations", strings.NewReader(`{"blockId":"p1-b2","force":true}`)); w.Code != 202 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	// The current rows, not the snapshot the reader shows while it retranslates.
	items, err := s.translations("doc", m)
	if err != nil {
		t.Fatal(err)
	}
	if got := items[1].Table; items[1].Status != "pending" || got == nil || got.Markdown != tableResult {
		t.Fatalf("caption retry dropped the nested result: %s %+v", items[1].Status, got)
	}
}

func TestChapterPauseBetweenClaimAndDispatch(t *testing.T) {
	s, p, m := formulaFixture(t)
	var calls atomic.Int32
	images := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer images.Close()
	configureFormulaTest(t, s, images.URL, images.URL)
	if _, err := s.Store.DB.Exec("UPDATE documents SET library='books' WHERE id='doc'"); err != nil {
		t.Fatal(err)
	}
	p.TranslationScopeKind = "chapter"
	p.TranslationBlocks = []string{m.Blocks[0].ID, m.Blocks[1].ID}
	if err := s.Store.saveProcessing(p); err != nil {
		t.Fatal(err)
	}
	if err := s.queueConversions("doc", m.Blocks, false, 0); err != nil {
		t.Fatal(err)
	}
	if err := s.startConversions(&p, m); err != nil {
		t.Fatal(err)
	}
	doc, block, row, ok := s.claimConversion(t.Context())
	if !ok || block.ID != m.Blocks[0].ID {
		t.Fatal("expected the first chapter formula")
	}
	assistanceRequest(t, s, "pause")
	s.convertImage(t.Context(), doc, block, row)
	if calls.Load() != 0 || conversionStatus(t, s, block).Status != "pending" {
		t.Fatal("paused claim reached the provider or was not requeued")
	}
	if _, _, _, ok := s.claimConversion(t.Context()); ok {
		t.Fatal("chapter table or cancelled formula escaped pause")
	}
	// Old chapter rows were promoted to 1; only a new single-image request
	// should be admitted while the document remains paused.
	if err := s.requestConversion(doc, block, 1); err != nil {
		t.Fatal(err)
	}
	if w := request(t, s, "POST", "/api/documents/doc/conversions", strings.NewReader(`{"blockId":"p1-b2"}`)); w.Code != 202 {
		t.Fatal(w.Body.String())
	}
	if _, _, claimed, ok := s.claimConversion(t.Context()); !ok || claimed.Conversion != conversionTable {
		t.Fatal("manual table conversion did not run independently")
	}
	if _, _, _, ok := s.claimConversion(t.Context()); ok {
		t.Fatal("legacy chapter conversion escaped pause")
	}
}

func TestChapterResumesOnlyPendingTableWithCompletedCaption(t *testing.T) {
	s, _, m := formulaFixture(t)
	configureFormulaTest(t, s, "http://127.0.0.1:1", "http://127.0.0.1:1")
	if _, err := s.Store.DB.Exec("UPDATE documents SET library='books' WHERE id='doc'"); err != nil {
		t.Fatal(err)
	}
	table := m.Blocks[1]
	caption := newTranslation(table)
	caption.Status, caption.Sentences = "complete", []TranslationSentence{{Source: table.Caption, Target: "结果"}}
	if err := s.saveTranslation("doc", caption); err != nil {
		t.Fatal(err)
	}
	formula, _ := conversionItem(m.Blocks[0])
	formula.Status, formula.FormulaMarkdown = "complete", "$$x$$"
	if err := s.saveConversionRow("doc", formula); err != nil {
		t.Fatal(err)
	}
	if err := s.requestConversion("doc", table, 0); err != nil {
		t.Fatal(err)
	}
	s.refreshConversions("doc", m, true)
	p := assistanceRequest(t, s, "pause")
	if p.AutomaticConversionBlock != table.ID {
		t.Fatalf("missing automatic table: %+v", p)
	}
	setOriginal := func(original bool) {
		t.Helper()
		if w := request(t, s, "PUT", "/api/settings", strings.NewReader(jsonText(map[string]bool{"tableOriginal": original}))); w.Code != 200 {
			t.Fatal(w.Body.String())
		}
	}
	setOriginal(true)
	if code, status := requestChapterStatus(t, s, `{"fromPage":1,"toPage":1}`); code != 200 || status.Complete != 2 || status.Pending != 0 {
		t.Fatalf("suspended table kept chapter open: %d %+v", code, status)
	}
	if code, _ := requestRange(t, s, 1, 1); code != 202 {
		t.Fatalf("request suspended chapter: %d", code)
	}
	if next, err := s.Store.processing("doc"); err != nil || next.Enabled {
		t.Fatalf("suspended table restarted chapter: %+v %v", next, err)
	}
	setOriginal(false)
	if code, status := requestChapterStatus(t, s, `{"fromPage":1,"toPage":1}`); code != 200 || status.Pending != 1 {
		t.Fatalf("chapter not resumable: %d %+v", code, status)
	}
	if code, result := requestRange(t, s, 1, 1); code != 202 || result.Queued != 0 {
		t.Fatalf("caption translated twice: %d %+v", code, result)
	}
	if _, _, row, ok := s.claimConversion(t.Context()); !ok || row.Conversion != conversionTable {
		t.Fatal("table did not resume")
	}
	setOriginal(true)
	if code, status := requestChapterStatus(t, s, `{"fromPage":1,"toPage":1}`); code != 200 || status.Running != 1 {
		t.Fatalf("in-flight table disappeared: %d %+v", code, status)
	}
	setOriginal(false)
	saveCompleteTable(t, s, table)
	if w := request(t, s, "POST", "/api/documents/doc/conversions", strings.NewReader(`{"blockId":"p1-b2"}`)); w.Code != 202 {
		t.Fatal(w.Body.String())
	}
	if next, err := s.Store.processing("doc"); err != nil || next.AutomaticConversionBlock != "" {
		t.Fatalf("manual image reported as batch work: %+v %v", next, err)
	}
}

// Pausing a document stops its automatic conversions already in flight: the
// provider call is cancelled and the row waits in the queue for resume.
func TestPauseCancelsAutomaticConversion(t *testing.T) {
	s, p, m := formulaFixture(t)
	started := make(chan struct{}, 1)
	stop := make(chan struct{})
	images := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started <- struct{}{}
		select {
		case <-r.Context().Done():
		case <-stop:
		}
	}))
	defer images.Close()
	// Runs first: a failing test must not leave the handler blocking Close.
	defer close(stop)
	configureFormulaTest(t, s, images.URL, images.URL)
	p.Phase, p.Status, p.Enabled = "translating", "running", true
	if _, err := s.Store.DB.Exec("UPDATE document_processing SET phase=?,status=?,body=? WHERE document_id='doc'", p.Phase, p.Status, jsonText(p)); err != nil {
		t.Fatal(err)
	}
	if err := s.requestConversion("doc", m.Blocks[0], 0); err != nil {
		t.Fatal(err)
	}
	doc, block, row, ok := s.claimConversion(t.Context())
	if !ok {
		t.Fatal("not claimed")
	}
	finished := make(chan struct{})
	go func() { s.convertImage(t.Context(), doc, block, row); close(finished) }()
	waitFormulaSignal(t, started)
	if w := request(t, s, "POST", "/api/documents/doc/assistance", strings.NewReader(`{"action":"pause"}`)); w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	select {
	case <-finished:
	case <-time.After(10 * time.Second):
		t.Fatal("pause left the conversion running")
	}
	if row := conversionStatus(t, s, m.Blocks[0]); row.Status != "pending" {
		t.Fatalf("cancelled conversion not returned to the queue: %+v", row)
	}
	if _, _, _, ok := s.claimConversion(t.Context()); ok {
		t.Fatal("paused document's automatic conversion claimed again")
	}
}

// A captioned table converted before its caption is translated still reaches
// the command line text and the Markdown export.
func TestConvertedTableOutputBeforeCaption(t *testing.T) {
	s, _, m := formulaFixture(t)
	conv, _ := conversionItem(m.Blocks[1])
	conv.Status, conv.TableMarkdown = "complete", tableResult
	if err := s.saveConversionRow("doc", conv); err != nil {
		t.Fatal(err)
	}
	w := request(t, s, "GET", "/api/documents/doc/text?side=translation", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `| A |`) {
		t.Fatalf("text: %d %s", w.Code, w.Body.String())
	}
	w = request(t, s, "GET", "/api/documents/doc/translations/export", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "| A |") {
		t.Fatalf("export: %d %s", w.Code, w.Body.String())
	}
}
