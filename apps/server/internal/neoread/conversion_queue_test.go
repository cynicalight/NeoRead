package neoread

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

const tableResult = "| A |\n| --- |\n| 1 |\n"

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

// With automatic conversion off, explicit requests still run one at a time and
// automatic work stays out of the queue.
func TestExplicitConversionRunsWithConversionOff(t *testing.T) {
	s, _, m := formulaFixture(t)
	if w := request(t, s, "PUT", "/api/settings", strings.NewReader(`{"formulaConcurrency":0}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	limit, explicitOnly := s.conversionSlots()
	if limit != 1 || !explicitOnly {
		t.Fatalf("slots %d explicitOnly=%v", limit, explicitOnly)
	}
	if err := s.requestConversion("doc", m.Blocks[0], 0); err != nil {
		t.Fatal(err)
	}
	if err := s.requestConversion("doc", m.Blocks[1], 1); err != nil {
		t.Fatal(err)
	}
	_, block, _, ok := s.claimConversion(t.Context(), explicitOnly)
	if !ok || block.ID != m.Blocks[1].ID {
		t.Fatalf("explicit request not claimed: %v %s", ok, block.ID)
	}
	if _, _, _, ok = s.claimConversion(t.Context(), explicitOnly); ok {
		t.Fatal("automatic conversion ran with conversion off")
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
	_, block, _, ok := s.claimConversion(t.Context(), false)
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
		if _, _, _, ok := s.claimConversion(t.Context(), false); !ok {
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
	if _, _, _, ok := s.claimConversion(t.Context(), false); ok {
		t.Fatal("unmarked row claimed before requeue")
	}
	if err := s.startConversions(&p, m); err != nil {
		t.Fatal(err)
	}
	_, block, _, ok := s.claimConversion(t.Context(), false)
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
	if _, _, _, ok := s.claimConversion(t.Context(), false); !ok {
		t.Fatal("not claimed")
	}
	if w := request(t, s, "POST", "/api/documents/doc/conversions", strings.NewReader(`{"blockId":"p1-b2"}`)); w.Code != 202 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if row := conversionStatus(t, s, m.Blocks[1]); row.Status != "running" {
		t.Fatalf("running conversion reset: %+v", row)
	}
	if _, _, _, ok := s.claimConversion(t.Context(), false); ok {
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
