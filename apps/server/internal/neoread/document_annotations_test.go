package neoread

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func pdfAnnotationAgentFixture(t *testing.T) (*Server, *documentAgent, layoutManifest) {
	t.Helper()
	s := testServer(t)
	d := Document{
		ID:           "doc",
		Type:         "pdf",
		Library:      "papers",
		Title:        "Attention Study",
		CreatedAt:    now(),
		LastOpenedAt: now(),
	}
	if _, err := s.Store.DB.Exec("INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at) VALUES(?,?,?,?,?,?,?)", d.ID, d.Type, d.Title, "", 12, d.CreatedAt, d.LastOpenedAt); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(s.Store.File(d), []byte("%PDF-1.4\n"), 0600); err != nil {
		t.Fatal(err)
	}
	manifest := layoutManifest{
		Pages: 2,
		Blocks: []PDFBlock{
			{
				ID:     "p1-b1",
				Page:   1,
				Label:  "text",
				Bounds: pdfPageBounds{X: 0.1, Y: 0.12, Width: 0.8, Height: 0.18},
				Text:   "Abstract. The dominant sequence transduction models rely on recurrence. We propose a new simple network architecture based solely on attention mechanisms.",
			},
			{
				ID:     "p1-b2",
				Page:   1,
				Label:  "text",
				Bounds: pdfPageBounds{X: 0.1, Y: 0.34, Width: 0.8, Height: 0.14},
				Text:   "Our approach achieves efﬁcient inter-\nnational scaling with 28.4 BLEU.",
			},
			{
				ID:      "p1-b3",
				Page:    1,
				Label:   "figure",
				Bounds:  pdfPageBounds{X: 0.15, Y: 0.52, Width: 0.7, Height: 0.25},
				Image:   "assets/p1-b3.png",
				Caption: "Figure 1: Scaled Dot-Product Attention overview.",
				Text:    "Figure 1: Scaled Dot-Product Attention overview.",
			},
			{
				ID:     "p2-b1",
				Page:   2,
				Label:  "text",
				Bounds: pdfPageBounds{X: 0.1, Y: 0.15, Width: 0.8, Height: 0.12},
				Text:   "Repeated phrase appears here. Another detail on page two.",
			},
			{
				ID:     "p2-b2",
				Page:   2,
				Label:  "text",
				Bounds: pdfPageBounds{X: 0.1, Y: 0.32, Width: 0.8, Height: 0.12},
				Text:   "Repeated phrase appears here too in the second block.",
			},
		},
	}
	manifest.Blocks[0].OCRLines = []pdfOCRLine{
		{Text: "Abstract. The dominant sequence transduction models rely on recurrence.", Bounds: pdfPageBounds{X: 0.1, Y: 0.13, Width: 0.7, Height: 0.025}},
		{Text: "We propose a new simple network architecture based solely on attention mechanisms.", Bounds: pdfPageBounds{X: 0.1, Y: 0.16, Width: 0.75, Height: 0.025}},
	}
	manifest.Blocks[1].OCRLines = []pdfOCRLine{
		{Text: "Our approach achieves efﬁcient inter-", Bounds: pdfPageBounds{X: 0.1, Y: 0.35, Width: 0.55, Height: 0.025}},
		{Text: "national scaling with 28.4 BLEU.", Bounds: pdfPageBounds{X: 0.1, Y: 0.38, Width: 0.45, Height: 0.025}},
	}
	for i := 3; i < len(manifest.Blocks); i++ {
		b := &manifest.Blocks[i]
		b.OCRLines = []pdfOCRLine{{Text: b.Text, Bounds: pdfPageBounds{X: b.Bounds.X, Y: b.Bounds.Y, Width: b.Bounds.Width, Height: 0.025}}}
	}
	if err := os.MkdirAll(s.analysisDir(d.ID), 0700); err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(manifest)
	if err := os.WriteFile(filepath.Join(s.analysisDir(d.ID), "manifest.json"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	corpus, err := s.documentCorpus(t.Context(), d.ID, nil)
	if err != nil {
		t.Fatal(err)
	}
	a := &documentAgent{server: s, corpus: corpus, ctx: t.Context(), ID: id(), sessionID: "sess-1"}
	return s, a, manifest
}

func TestDocumentAnnotationToolsPDFSourceAnchoringKindsAndIdempotency(t *testing.T) {
	s, a, _ := pdfAnnotationAgentFixture(t)

	// 1. Highlight with exact quote on page 1.
	raw, err := a.call(t.Context(), "create_annotation", json.RawMessage(jsonText(map[string]any{
		"kind":  "highlight",
		"page":  1,
		"quote": "We propose a new simple network architecture based solely on attention mechanisms.",
		"note":  "核心方法提出",
		"color": "#6cc58c",
		"tags":  []string{"abstract", "method"},
	})))
	if err != nil {
		t.Fatal(err)
	}
	var created struct {
		Status       string `json:"status"`
		Duplicate    bool   `json:"duplicate"`
		AnnotationID string `json:"annotationId"`
	}
	if err := json.Unmarshal(raw, &created); err != nil || created.Status != "created" || created.Duplicate || created.AnnotationID == "" {
		t.Fatalf("create highlight: %s err=%v", raw, err)
	}

	// The reflowed view uses sourceAnchors and the original PDF uses text rectangles.
	var stored Annotation
	if err := json.Unmarshal([]byte(storedAnnotationBody(t, s, created.AnnotationID)), &stored); err != nil {
		t.Fatal(err)
	}
	if stored.Kind != "highlight" || stored.Color != "#6cc58c" || stored.Note != "核心方法提出" {
		t.Fatalf("stored metadata mismatch: %+v", stored)
	}
	var loc struct {
		Type          string            `json:"type"`
		Page          int               `json:"page"`
		X             *float64          `json:"x"`
		Y             *float64          `json:"y"`
		Quote         string            `json:"quote"`
		Rects         []pdfPageBounds   `json:"rects"`
		SourceAnchors []pdfSourceAnchor `json:"sourceAnchors"`
	}
	if err := json.Unmarshal(stored.Location, &loc); err != nil {
		t.Fatal(err)
	}
	if loc.Type != "pdf" || loc.Page != 1 || len(loc.Rects) != 1 || len(loc.SourceAnchors) != 1 || !sameBounds(loc.Rects[0], pdfPageBounds{X: 0.1, Y: 0.16, Width: 0.75, Height: 0.025}) {
		t.Fatalf("unexpected source location: %s", stored.Location)
	}
	anchor := loc.SourceAnchors[0]
	if anchor.BlockID != "p1-b1" || anchor.Source != stored.Quote || anchor.Start <= 0 || anchor.End <= anchor.Start {
		t.Fatalf("unexpected source anchor: %+v", anchor)
	}
	if sliced, ok := textMarkSlice(anchor.Text, anchor.Start, anchor.End); !ok || sliced != anchor.Source {
		t.Fatalf("UTF-16 slice mismatch: ok=%v sliced=%q want=%q", ok, sliced, anchor.Source)
	}
	if loc.X == nil || loc.Y == nil || *loc.Y <= anchor.Bounds.Y {
		t.Fatalf("expected estimated anchor point within block: x=%v y=%v bounds=%+v", loc.X, loc.Y, anchor.Bounds)
	}

	// 2. Idempotent duplicate call must return existing ID without inserting a second row.
	dupRaw, err := a.call(t.Context(), "create_annotation", json.RawMessage(jsonText(map[string]any{
		"kind":  "highlight",
		"page":  1,
		"quote": "We propose a new simple network architecture based solely on attention mechanisms.",
		"note":  "核心方法提出",
	})))
	if err != nil {
		t.Fatal(err)
	}
	var dup struct {
		Status       string `json:"status"`
		Duplicate    bool   `json:"duplicate"`
		AnnotationID string `json:"annotationId"`
	}
	if err := json.Unmarshal(dupRaw, &dup); err != nil || dup.Status != "already_exists" || !dup.Duplicate || dup.AnnotationID != created.AnnotationID {
		t.Fatalf("expected idempotent duplicate: %s err=%v", dupRaw, err)
	}

	// 3. Normalized match handles ligatures ("efficient" vs "efﬁcient") and PDF wrap hyphens ("international" vs "inter-\nnational")
	// and accepts the corpus passage blockId returned by search_document/read_passage.
	var passageBlockID string
	for _, p := range a.corpus.Passages {
		if strings.Contains(p.Text, "28.4 BLEU") {
			passageBlockID = p.ID
			break
		}
	}
	if passageBlockID == "" {
		t.Fatal("missing corpus passage for p1-b2")
	}
	normRaw, err := a.call(t.Context(), "create_annotation", json.RawMessage(jsonText(map[string]any{
		"kind":    "note",
		"blockId": passageBlockID,
		"quote":   "efficient international scaling",
		"note":    "关键性能指标",
	})))
	if err != nil {
		t.Fatal(err)
	}
	var noteRes struct {
		Status       string `json:"status"`
		AnnotationID string `json:"annotationId"`
	}
	if err := json.Unmarshal(normRaw, &noteRes); err != nil || noteRes.Status != "created" {
		t.Fatalf("normalized note failed: %s err=%v", normRaw, err)
	}
	var normStored Annotation
	_ = json.Unmarshal([]byte(storedAnnotationBody(t, s, noteRes.AnnotationID)), &normStored)
	if normStored.Quote != "efﬁcient inter-\nnational scaling" {
		t.Fatalf("expected verbatim matched substring from block text, got %q", normStored.Quote)
	}

	// 4. Question, underline, bookmark, and figure-block note.
	for _, req := range []map[string]any{
		{"kind": "question", "page": 1, "quote": "dominant sequence transduction models", "note": "为什么这里强调循环结构的瓶颈？"},
		{"kind": "underline", "page": 1, "quote": "Abstract.", "color": "#5b9fe8"},
		{"kind": "bookmark", "page": 2, "note": "实验结论页"},
		{"kind": "note", "page": 1, "quote": "Scaled Dot-Product Attention overview.", "note": "核心架构图"},
	} {
		out, err := a.call(t.Context(), "create_annotation", json.RawMessage(jsonText(req)))
		if err != nil || !strings.Contains(string(out), `"status":"created"`) {
			t.Fatalf("create %v failed: %s err=%v", req["kind"], out, err)
		}
	}

	// Verify figure block used rects (not sourceAnchors) so figure-note badge renders natively.
	items, err := s.Store.documentAnnotations(t.Context(), "doc")
	if err != nil || len(items) != 6 {
		t.Fatalf("expected 6 annotations, got %d err=%v", len(items), err)
	}
	foundFigure := false
	for _, item := range items {
		var ann Annotation
		_ = json.Unmarshal(item, &ann)
		if ann.Note == "核心架构图" {
			foundFigure = true
			if !strings.Contains(string(ann.Location), `"rects"`) || strings.Contains(string(ann.Location), `"sourceAnchors"`) {
				t.Fatalf("figure annotation should use rects without sourceAnchors: %s", ann.Location)
			}
		}
	}
	if !foundFigure {
		t.Fatal("figure annotation missing")
	}

	// 5. list_annotations with kind/page filter.
	listRaw, err := a.call(t.Context(), "list_annotations", json.RawMessage(`{"page":1,"kind":"note"}`))
	if err != nil {
		t.Fatal(err)
	}
	var listed struct {
		Items []struct {
			AnnotationID string `json:"annotationId"`
			Kind         string `json:"kind"`
			Page         int    `json:"page"`
		} `json:"items"`
		Total int `json:"total"`
	}
	if err := json.Unmarshal(listRaw, &listed); err != nil || listed.Total != 2 || len(listed.Items) != 2 {
		t.Fatalf("list_annotations filter: %s err=%v", listRaw, err)
	}
}

func TestDocumentAnnotationToolsPDFTranslationAnchoring(t *testing.T) {
	s, a, manifest := pdfAnnotationAgentFixture(t)

	// Before translation completes, translation-side anchoring fails cleanly.
	unavailRaw, err := a.call(t.Context(), "create_annotation", json.RawMessage(jsonText(map[string]any{
		"kind":  "highlight",
		"page":  1,
		"side":  "translation",
		"quote": "我们提出了一种完全基于注意力机制的简单网络架构",
	})))
	if err != nil || !strings.Contains(string(unavailRaw), `"error":"translation_unavailable"`) {
		t.Fatalf("expected translation_unavailable: %s err=%v", unavailRaw, err)
	}

	// Save a completed translation for p1-b1.
	tr := newTranslation(manifest.Blocks[0])
	tr.Status = "complete"
	tr.Sentences = []TranslationSentence{
		{Source: "Abstract.", Target: "摘要。"},
		{Source: "The dominant sequence transduction models rely on recurrence.", Target: "主流序列转换模型依赖循环结构。"},
		{Source: "We propose a new simple network architecture based solely on attention mechanisms.", Target: "我们提出了一种完全基于注意力机制的简单网络架构。"},
	}
	if err := s.saveTranslation("doc", tr, manifest); err != nil {
		t.Fatal(err)
	}

	raw, err := a.call(t.Context(), "create_annotation", json.RawMessage(jsonText(map[string]any{
		"kind":  "note",
		"page":  1,
		"side":  "translation",
		"quote": "完全基于注意力机制的简单网络架构",
		"note":  "译文批注测试",
	})))
	if err != nil {
		t.Fatal(err)
	}
	var res struct {
		Status       string `json:"status"`
		AnnotationID string `json:"annotationId"`
	}
	if err := json.Unmarshal(raw, &res); err != nil || res.Status != "created" {
		t.Fatalf("translation annotation failed: %s err=%v", raw, err)
	}
	var stored Annotation
	_ = json.Unmarshal([]byte(storedAnnotationBody(t, s, res.AnnotationID)), &stored)
	var loc struct {
		Type        string           `json:"type"`
		Page        int              `json:"page"`
		Rects       []pdfPageBounds  `json:"rects"`
		Translation *translationMark `json:"translation"`
	}
	if err := json.Unmarshal(stored.Location, &loc); err != nil {
		t.Fatal(err)
	}
	if loc.Translation == nil || loc.Translation.BlockID != "p1-b1" || len(loc.Translation.SentenceIndexes) != 1 || loc.Translation.SentenceIndexes[0] != 2 || !loc.Translation.Recovered || loc.Translation.MatchedQuote != "完全基于注意力机制的简单网络架构" {
		t.Fatalf("unexpected translation anchor: %s", stored.Location)
	}
	if len(loc.Rects) != 1 || !sameBounds(loc.Rects[0], manifest.Blocks[0].OCRLines[1].Bounds) {
		t.Fatalf("expected aligned source sentence bounds: %+v", loc.Rects)
	}
}

func TestDocumentAnnotationToolsPDFTextGeometryWorker(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not available")
	}
	s, a, manifest := pdfAnnotationAgentFixture(t)
	block := &manifest.Blocks[0]
	block.OCRLines = nil
	if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), []byte(jsonText(manifest)), 0600); err != nil {
		t.Fatal(err)
	}
	a.corpus, err = s.documentCorpus(t.Context(), "doc", nil)
	if err != nil {
		t.Fatal(err)
	}
	worker := filepath.Join(t.TempDir(), "corpus.mjs")
	script := `import { writeFileSync } from 'node:fs';
const option = (name) => process.argv[process.argv.indexOf(name) + 1];
if (option('--pages') !== '1') process.exit(1);
writeFileSync(option('--output'), JSON.stringify({ totalPages: 2, pages: [{ page: 1, spans: [
  { text: 'Abstract.', bounds: { x: 0.1, y: 0.13, width: 0.08, height: 0.025 } },
  { text: 'new simple network', bounds: { x: 0.24, y: 0.16, width: 0.19, height: 0.025 } },
  { text: 'new simple network', bounds: { x: 0.24, y: 0.7, width: 0.19, height: 0.025 } },
] }] }));`
	if err := os.WriteFile(worker, []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_NODE", node)
	t.Setenv("NEOREAD_CORPUS_PROCESSOR", worker)

	raw, err := a.call(t.Context(), "create_annotation", json.RawMessage(`{"kind":"highlight","page":1,"quote":"simple network"}`))
	var result struct {
		AnnotationID string `json:"annotationId"`
	}
	if err != nil || json.Unmarshal(raw, &result) != nil || result.AnnotationID == "" {
		t.Fatalf("native text match failed: %s err=%v", raw, err)
	}
	var stored struct {
		Location struct{ Rects []pdfPageBounds } `json:"location"`
	}
	if err := json.Unmarshal([]byte(storedAnnotationBody(t, s, result.AnnotationID)), &stored); err != nil {
		t.Fatal(err)
	}
	if rects := stored.Location.Rects; len(rects) != 1 || !sameBounds(rects[0], pdfPageBounds{X: 0.24 + 0.19*4/18, Y: 0.16, Width: 0.19 * 14 / 18, Height: 0.025}) {
		t.Fatalf("expected a clipped text span from within the matched block, got %+v", rects)
	}

	missing, err := a.call(t.Context(), "create_annotation", json.RawMessage(`{"kind":"highlight","page":1,"quote":"attention mechanisms."}`))
	if err != nil || !strings.Contains(string(missing), `"error":"geometry_unavailable"`) {
		t.Fatalf("expected recoverable missing geometry: %s err=%v", missing, err)
	}
	items, err := s.Store.documentAnnotations(t.Context(), "doc")
	if err != nil || len(items) != 1 {
		t.Fatalf("missing geometry must not write an annotation, got %d err=%v", len(items), err)
	}
}

func TestDocumentAnnotationToolsErrorsUpdateDeleteAndSSEStream(t *testing.T) {
	s, a, _ := pdfAnnotationAgentFixture(t)
	client := httptest.NewRequest("POST", "http://127.0.0.1/api/documents/doc/chat", nil)
	client.Header.Set(annotationUndoHeader, "window-undo-session")
	a.ctx = annotationUndoContext(a.ctx, client)

	// Unmatched quote returns quote_not_found with closestMatches and writes nothing.
	missRaw, err := a.call(t.Context(), "create_annotation", json.RawMessage(jsonText(map[string]any{
		"kind":  "highlight",
		"page":  1,
		"quote": "This sentence does not exist anywhere in the paper at all.",
	})))
	if err != nil {
		t.Fatal(err)
	}
	var miss struct {
		Error          string                       `json:"error"`
		ClosestMatches []annotationCandidateSnippet `json:"closestMatches"`
	}
	if err := json.Unmarshal(missRaw, &miss); err != nil || miss.Error != "quote_not_found" || len(miss.ClosestMatches) == 0 {
		t.Fatalf("expected quote_not_found with closestMatches: %s err=%v", missRaw, err)
	}

	// Ambiguous quote on page 2 returns ambiguous_quote with matches and writes nothing.
	ambRaw, err := a.call(t.Context(), "create_annotation", json.RawMessage(jsonText(map[string]any{
		"kind":  "highlight",
		"page":  2,
		"quote": "Repeated phrase appears here",
	})))
	if err != nil || !strings.Contains(string(ambRaw), `"error":"ambiguous_quote"`) {
		t.Fatalf("expected ambiguous_quote: %s err=%v", ambRaw, err)
	}

	// Missing note on kind="note" returns invalid_arguments.
	emptyNoteRaw, err := a.call(t.Context(), "create_annotation", json.RawMessage(jsonText(map[string]any{
		"kind":  "note",
		"page":  1,
		"quote": "Abstract.",
	})))
	if err != nil || !strings.Contains(string(emptyNoteRaw), `"error":"invalid_arguments"`) {
		t.Fatalf("expected invalid_arguments for empty note: %s err=%v", emptyNoteRaw, err)
	}

	if items, _ := s.Store.documentAnnotations(t.Context(), "doc"); len(items) != 0 {
		t.Fatalf("rejected calls must not persist annotations, got %d", len(items))
	}

	// Open SSE stream to verify live broadcasts on create, update, and delete.
	host := httptest.NewServer(s.Handler())
	defer host.Close()
	readRev, closeStream := openAnnotationStream(t, s, host.URL)
	defer closeStream()
	rev0 := readRev()

	createRaw, err := a.call(t.Context(), "create_annotation", json.RawMessage(jsonText(map[string]any{
		"kind":  "question",
		"page":  1,
		"quote": "We propose a new simple network architecture",
		"note":  "初始问题",
	})))
	if err != nil {
		t.Fatal(err)
	}
	var created struct {
		AnnotationID string `json:"annotationId"`
	}
	_ = json.Unmarshal(createRaw, &created)
	rev1 := readRev()
	if rev1 == rev0 {
		t.Fatal("create_annotation did not publish SSE revision change")
	}

	// Update note, color, resolved, and tags -> broadcasts SSE update.
	updRaw, err := a.call(t.Context(), "update_annotation", json.RawMessage(jsonText(map[string]any{
		"annotationId": created.AnnotationID,
		"note":         "已补充说明",
		"color":        "#e8746b",
		"resolved":     true,
		"tags":         []string{"architecture"},
	})))
	if err != nil || !strings.Contains(string(updRaw), `"status":"updated"`) {
		t.Fatalf("update_annotation failed: %s err=%v", updRaw, err)
	}
	rev2 := readRev()
	if rev2 == rev1 {
		t.Fatal("update_annotation did not publish SSE revision change")
	}
	var updated Annotation
	_ = json.Unmarshal([]byte(storedAnnotationBody(t, s, created.AnnotationID)), &updated)
	if updated.Note != "已补充说明" || updated.Color != "#e8746b" || !updated.Resolved || len(updated.Tags) != 1 || updated.Tags[0] != "architecture" {
		t.Fatalf("updated annotation mismatch: %+v", updated)
	}

	// Delete annotation -> broadcasts SSE update and removes row.
	delRaw, err := a.call(t.Context(), "delete_annotation", json.RawMessage(jsonText(map[string]any{
		"annotationId": created.AnnotationID,
	})))
	if err != nil || !strings.Contains(string(delRaw), `"status":"deleted"`) {
		t.Fatalf("delete_annotation failed: %s err=%v", delRaw, err)
	}
	rev3 := readRev()
	if rev3 == rev2 {
		t.Fatal("delete_annotation did not publish SSE revision change")
	}
	if items, _ := s.Store.documentAnnotations(t.Context(), "doc"); len(items) != 0 {
		t.Fatalf("expected 0 annotations after delete, got %d", len(items))
	}

	// Deleting again returns recoverable annotation_not_found.
	delAgain, err := a.call(t.Context(), "delete_annotation", json.RawMessage(jsonText(map[string]any{
		"annotationId": created.AnnotationID,
	})))
	if err != nil || !strings.Contains(string(delAgain), `"error":"annotation_not_found"`) {
		t.Fatalf("expected annotation_not_found: %s err=%v", delAgain, err)
	}

	// Verify undo history recorded all three mutations (create, update, delete) and undo restores deleted item!
	s.annotationMu.Lock()
	historyCount := len(s.annotationHistory)
	s.annotationMu.Unlock()
	if historyCount < 3 {
		t.Fatalf("expected undo history to record agent writes, got %d", historyCount)
	}
	undoReq := httptest.NewRequest("POST", "http://127.0.0.1/api/documents/doc/annotations/undo", nil)
	undoReq.Header.Set("Authorization", "Bearer "+s.Token)
	undoReq.Header.Set(annotationUndoHeader, "window-undo-session")
	undoW := httptest.NewRecorder()
	s.Handler().ServeHTTP(undoW, undoReq)
	if undoW.Code != 200 || !strings.Contains(undoW.Body.String(), `"undone":true`) {
		t.Fatalf("undo agent delete failed: %d %s", undoW.Code, undoW.Body.String())
	}
	if items, _ := s.Store.documentAnnotations(t.Context(), "doc"); len(items) != 1 {
		t.Fatalf("expected undo to restore 1 annotation, got %d", len(items))
	}
}

func TestDocumentAnnotationToolsEPUB(t *testing.T) {
	s, a := originalDocumentFixture(t)

	raw, err := a.call(t.Context(), "create_annotation", json.RawMessage(jsonText(map[string]any{
		"kind":  "highlight",
		"href":  "a.xhtml",
		"quote": "nonce COBALT-19",
		"note":  "关键随机值",
	})))
	if err != nil {
		t.Fatal(err)
	}
	var created struct {
		Status       string `json:"status"`
		AnnotationID string `json:"annotationId"`
	}
	if err := json.Unmarshal(raw, &created); err != nil || created.Status != "created" {
		t.Fatalf("EPUB highlight failed: %s err=%v", raw, err)
	}
	var stored Annotation
	_ = json.Unmarshal([]byte(storedAnnotationBody(t, s, created.AnnotationID)), &stored)
	if !validLocation(stored.Location, "epub") {
		t.Fatalf("invalid EPUB location: %s", stored.Location)
	}
	var loc EPUBReadingLocation
	_ = json.Unmarshal(stored.Location, &loc)
	if loc.Href != "a.xhtml" || loc.BlockID == "" || loc.End <= loc.Start || loc.Order == nil {
		t.Fatalf("incomplete EPUB location: %+v", loc)
	}

	// EPUB bookmark.
	bmRaw, err := a.call(t.Context(), "create_annotation", json.RawMessage(jsonText(map[string]any{
		"kind": "bookmark",
		"href": "b.xhtml",
		"note": "评估章节",
	})))
	if err != nil || !strings.Contains(string(bmRaw), `"status":"created"`) {
		t.Fatalf("EPUB bookmark failed: %s err=%v", bmRaw, err)
	}

	// A bookmark on the same paragraph must keep its stable anchor without a quote.
	bmRaw, err = a.call(t.Context(), "create_annotation", json.RawMessage(jsonText(map[string]any{
		"kind":    "bookmark",
		"blockId": loc.BlockID,
	})))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(bmRaw, &created); err != nil || created.Status != "created" {
		t.Fatalf("EPUB paragraph bookmark failed: %s err=%v", bmRaw, err)
	}
	_ = json.Unmarshal([]byte(storedAnnotationBody(t, s, created.AnnotationID)), &stored)
	var bookmark EPUBReadingLocation
	if err := json.Unmarshal(stored.Location, &bookmark); err != nil || !validLocation(stored.Location, "epub") ||
		bookmark.BlockID != loc.BlockID || bookmark.Href != loc.Href || bookmark.Start != bookmark.End {
		t.Fatalf("invalid EPUB paragraph bookmark: %s err=%v", stored.Location, err)
	}
}

func TestDocumentAnnotationToolsEPUBTranslationAnchoring(t *testing.T) {
	s, _ := epubRangeFixture(t, nil)
	const source = "😀 First sentence. Second sentence."
	const targetPrefix = "😀 第一句。"
	const targetQuote = "第二句。"
	chapter := filepath.Join(s.Store.Root, "cache", "doc", "a.xhtml")
	if err := os.WriteFile(chapter, []byte("<h1>Introduction</h1><p>Opening.</p><p>"+source+"</p><p>Closing.</p>"), 0600); err != nil {
		t.Fatal(err)
	}
	blocks, err := s.readEPUBBlocks("doc")
	if err != nil {
		t.Fatal(err)
	}
	block := blocks[2]
	if block.Text != source {
		t.Fatalf("unexpected fixture block: %+v", block)
	}
	tr := TranslationBlock{
		BlockID: block.ID, SourceHash: translationHash(source), Status: "complete",
		Sentences: []TranslationSentence{
			{Source: "😀 First sentence.", Target: targetPrefix},
			{Source: " Second sentence.", Target: targetQuote},
		},
	}
	if err := s.saveTranslation("doc", tr, blocks); err != nil {
		t.Fatal(err)
	}
	corpus, err := s.documentCorpus(t.Context(), "doc", nil)
	if err != nil {
		t.Fatal(err)
	}
	a := &documentAgent{server: s, corpus: corpus, ctx: t.Context(), ID: id()}
	for _, test := range []struct{ side, quote string }{{"source", "Second sentence."}, {"translation", targetQuote}} {
		raw, err := a.call(t.Context(), "create_annotation", json.RawMessage(jsonText(createAnnotationRequest{
			Kind: "highlight", Href: "a.xhtml", Side: test.side, Quote: test.quote,
		})))
		if err != nil || !strings.Contains(string(raw), `"status":"created"`) {
			t.Fatalf("create %s annotation: %s (%v)", test.side, raw, err)
		}
	}
	items := decodeBody[[]Annotation](t, workspaceRequest(t, s, "GET", "/api/documents/doc/annotations", "", 200))
	if len(items) != 2 {
		t.Fatalf("got %d annotations, want 2", len(items))
	}
	for _, item := range items {
		var loc struct {
			EPUBReadingLocation
			Translation *translationMark `json:"translation"`
		}
		if err := json.Unmarshal(item.Location, &loc); err != nil {
			t.Fatal(err)
		}
		if loc.Href != "a.xhtml" || loc.BlockID != block.ID || loc.Order == nil || *loc.Order != *block.Location.Order || loc.End != 35 {
			t.Fatalf("unexpected reading location: %s", item.Location)
		}
		if item.Quote != targetQuote {
			if loc.Translation != nil || loc.Start != 19 || loc.Quote != "Second sentence." {
				t.Fatalf("unexpected source annotation: %s", item.Location)
			}
			continue
		}
		mark := loc.Translation
		if mark == nil || len(mark.Ranges) != 1 || loc.Start != 0 || loc.Quote != source {
			t.Fatalf("missing source anchor or translation range: %s", item.Location)
		}
		part := mark.Ranges[0]
		if part.BlockID != block.ID || part.Start != 7 || part.End != 11 || part.Quote != targetQuote || len(part.SentenceIndexes) != 1 || part.SentenceIndexes[0] != 1 {
			t.Fatalf("unexpected translated range: %s", item.Location)
		}
		if string(part.Location) != jsonText(block.Location) {
			t.Fatalf("unexpected source range: %s", part.Location)
		}
	}
}

func TestDocumentAnnotationToolsEndToEndAPIChatAndResponses(t *testing.T) {
	for _, protocol := range []string{"openai", "responses"} {
		t.Run(protocol, func(t *testing.T) {
			s, a, _ := pdfAnnotationAgentFixture(t)
			calls := 0
			var seenTools []string
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				var body map[string]any
				_ = json.NewDecoder(r.Body).Decode(&body)
				if rawTools, ok := body["tools"].([]any); ok && len(seenTools) == 0 {
					for _, rawTool := range rawTools {
						tm, _ := rawTool.(map[string]any)
						if fn, ok := tm["function"].(map[string]any); ok {
							if name, _ := fn["name"].(string); name != "" {
								seenTools = append(seenTools, name)
							}
						} else if name, _ := tm["name"].(string); name != "" {
							seenTools = append(seenTools, name)
						}
					}
				}
				w.Header().Set("Content-Type", "text/event-stream")
				if protocol == "openai" {
					switch calls {
					case 1:
						writeToolReply(w, "read_passage", `{"fromPage":1,"toPage":1}`)
					case 2:
						writeToolReply(w, "create_annotation", `{"kind":"note","page":1,"quote":"We propose a new simple network architecture based solely on attention mechanisms.","note":"摘要核心贡献"}`)
					default:
						writeAPIReply(w, "已为第 1 页摘要核心句写入 1 条批注 [S1]。")
					}
					return
				}
				switch calls {
				case 1:
					fmt.Fprint(w, "data: {\"type\":\"response.output_item.added\",\"item\":{\"type\":\"function_call\",\"call_id\":\"c1\",\"name\":\"read_passage\"}}\n\n")
					fmt.Fprint(w, "data: {\"type\":\"response.output_item.done\",\"item\":{\"type\":\"function_call\",\"call_id\":\"c1\",\"name\":\"read_passage\",\"arguments\":\"{\\\"fromPage\\\":1,\\\"toPage\\\":1}\"}}\n\n")
					fmt.Fprint(w, "data: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\",\"model\":\"gpt-test\"}}\n\n")
				case 2:
					args := `{\"kind\":\"note\",\"page\":1,\"quote\":\"We propose a new simple network architecture based solely on attention mechanisms.\",\"note\":\"摘要核心贡献\"}`
					fmt.Fprintf(w, "data: {\"type\":\"response.output_item.added\",\"item\":{\"type\":\"function_call\",\"call_id\":\"c2\",\"name\":\"create_annotation\"}}\n\n")
					fmt.Fprintf(w, "data: {\"type\":\"response.output_item.done\",\"item\":{\"type\":\"function_call\",\"call_id\":\"c2\",\"name\":\"create_annotation\",\"arguments\":\"%s\"}}\n\n", args)
					fmt.Fprint(w, "data: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\",\"model\":\"gpt-test\"}}\n\n")
				default:
					fmt.Fprint(w, "data: {\"type\":\"response.output_text.delta\",\"delta\":\"已写入第 1 页批注 [S1]。\"}\n\n")
					fmt.Fprint(w, "data: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\",\"model\":\"gpt-test\"}}\n\n")
				}
			}))
			defer upstream.Close()

			conn := APIConnection{URL: upstream.URL, Protocol: protocol, Key: "test-key"}
			req := completionRequest{Model: "gpt-test", Tools: true, Vision: false}
			in := AIInput{
				Chat: &chatInput{
					DocumentID: "doc",
					Question:   "对摘要部分进行批注",
					Agent:      a,
					server:     s,
				},
			}
			res, err := streamAPIDocumentChat(context.Background(), conn, req, in, nil)
			if err != nil {
				t.Fatalf("streamAPIDocumentChat(%s): %v", protocol, err)
			}
			if !strings.Contains(res.Text, "第 1 页") {
				t.Fatalf("unexpected answer: %q", res.Text)
			}
			for _, name := range []string{"list_annotations", "create_annotation", "update_annotation", "delete_annotation"} {
				found := false
				for _, tool := range seenTools {
					if tool == name {
						found = true
						break
					}
				}
				if !found {
					t.Fatalf("%s missing tool %q in %v", protocol, name, seenTools)
				}
			}
			items, err := s.Store.documentAnnotations(t.Context(), "doc")
			if err != nil || len(items) != 1 {
				t.Fatalf("expected 1 persisted annotation via %s, got %d err=%v", protocol, len(items), err)
			}
		})
	}
}

func TestDocumentAnnotationToolsEndToEndAnthropicAndGemini(t *testing.T) {
	for _, protocol := range []string{"anthropic", "gemini"} {
		t.Run(protocol, func(t *testing.T) {
			s, a, _ := pdfAnnotationAgentFixture(t)
			calls := 0
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				var req map[string]json.RawMessage
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
					t.Error(err)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				for _, name := range []string{"list_annotations", "create_annotation", "update_annotation", "delete_annotation"} {
					if !strings.Contains(string(req["tools"]), `"`+name+`"`) {
						t.Errorf("missing tool %s", name)
					}
				}
				w.Header().Set("Content-Type", "text/event-stream")
				args := map[string]any{"kind": "note", "page": 1, "quote": "The dominant sequence transduction models", "note": "摘要批注"}
				if protocol == "gemini" {
					if calls == 1 {
						fmt.Fprint(w, geminiFunctionCallWire("annotation-tool", "create_annotation", args, ""))
						return
					}
					if !strings.Contains(string(req["contents"]), `\"status\":\"created\"`) {
						t.Error("missing Gemini tool result")
					}
					fmt.Fprint(w, geminiTestWire("已写入第 1 页批注。"))
					return
				}
				frames := []string{`{"type":"message_start","message":{"model":"claude-test"}}`}
				if calls == 1 {
					frames = append(frames,
						`{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}`,
						`{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"checking"}}`,
						`{"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"signature-test"}}`,
						`{"type":"content_block_stop","index":0}`,
						`{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"annotation-tool","name":"create_annotation","input":{}}}`,
						`{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":`+jsonText(jsonText(args))+`}}`,
						`{"type":"content_block_stop","index":1}`,
						`{"type":"message_delta","delta":{"stop_reason":"tool_use"}}`,
					)
				} else {
					history := string(req["messages"])
					if !strings.Contains(history, `"signature":"signature-test"`) || !strings.Contains(history, `"tool_use_id":"annotation-tool"`) || !strings.Contains(history, `\"status\":\"created\"`) {
						t.Error("missing Anthropic continuation blocks or tool result")
					}
					frames = append(frames,
						`{"type":"content_block_start","index":0,"content_block":{"type":"text","text":"已写入第 1 页批注。"}}`,
						`{"type":"content_block_stop","index":0}`,
						`{"type":"message_delta","delta":{"stop_reason":"end_turn"}}`,
					)
				}
				for _, frame := range append(frames, `{"type":"message_stop"}`) {
					fmt.Fprintf(w, "data: %s\n\n", frame)
				}
			}))
			defer upstream.Close()
			conn := APIConnection{URL: upstream.URL, Protocol: protocol, Key: "test-key"}
			in := AIInput{Chat: &chatInput{DocumentID: "doc", Question: "对摘要部分进行批注", Agent: a, server: s}}
			res, err := streamAPIDocumentChat(t.Context(), conn, completionRequest{Model: "annotation-test", Tools: true}, in, nil)
			if err != nil || !strings.Contains(res.Text, "第 1 页") || calls != 2 {
				t.Fatalf("chat=%+v calls=%d err=%v", res, calls, err)
			}
			items, err := s.Store.documentAnnotations(t.Context(), "doc")
			if err != nil || len(items) != 1 {
				t.Fatalf("expected 1 persisted annotation, got %d err=%v", len(items), err)
			}
		})
	}
}

func TestDocumentAnnotationToolsMultiBlockPDFQuote(t *testing.T) {
	s, a, _ := pdfAnnotationAgentFixture(t)
	raw, err := a.call(t.Context(), "create_annotation", json.RawMessage(jsonText(map[string]any{
		"kind":  "highlight",
		"page":  1,
		"quote": "based solely on attention mechanisms. Our approach achieves",
	})))
	if err != nil {
		t.Fatal(err)
	}
	var created struct {
		Status       string `json:"status"`
		AnnotationID string `json:"annotationId"`
	}
	if err := json.Unmarshal(raw, &created); err != nil || created.Status != "created" {
		t.Fatalf("multi-block highlight failed: %s err=%v", raw, err)
	}
	var stored Annotation
	_ = json.Unmarshal([]byte(storedAnnotationBody(t, s, created.AnnotationID)), &stored)
	var loc struct {
		SourceAnchors []pdfSourceAnchor `json:"sourceAnchors"`
		Rects         []pdfPageBounds   `json:"rects"`
	}
	_ = json.Unmarshal(stored.Location, &loc)
	if len(loc.SourceAnchors) != 2 || loc.SourceAnchors[0].BlockID != "p1-b1" || loc.SourceAnchors[1].BlockID != "p1-b2" {
		t.Fatalf("expected 2 source anchors spanning p1-b1..p1-b2, got %s", stored.Location)
	}
	if len(loc.Rects) != 2 || loc.Rects[0].X <= 0.1 || loc.Rects[1].Width >= 0.55 {
		t.Fatalf("expected individually clipped rectangles across blocks, got %+v", loc.Rects)
	}
}

func TestDocumentAnnotationToolsPiWorkerBridge(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not available")
	}
	script := `
import { createInterface } from 'node:readline';
const lines = createInterface({ input: process.stdin });
let runId = '';
let step = 0;
let createdId = '';
const send = (e) => process.stdout.write(JSON.stringify({ version: 1, runId, ...e }) + '\n');
lines.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.type === 'start') {
    runId = m.input.runId;
    const names = (m.input.tools || []).map((t) => t.name);
    for (const req of ['list_annotations', 'create_annotation', 'update_annotation', 'delete_annotation']) {
      if (!names.includes(req)) {
        send({ type: 'error', message: 'missing tool ' + req });
        return;
      }
    }
    if (!String(m.input.system || '').includes('create_annotation')) {
      send({ type: 'error', message: 'missing annotation instructions' });
      return;
    }
    step = 1;
    send({ type: 'tool', id: 'call-1', name: 'create_annotation', args: { kind: 'note', page: 1, quote: 'We propose a new simple network architecture based solely on attention mechanisms.', note: '来自 Pi Worker 的真实批注：' + '详'.repeat(1800) } });
  } else if (m.type === 'toolResult' && step === 1) {
    const res = JSON.parse(m.content[0].text);
    if (res.status !== 'created' || !res.annotationId) {
      send({ type: 'error', message: 'create failed: ' + m.content[0].text });
      return;
    }
    createdId = res.annotationId;
    step = 2;
    send({ type: 'tool', id: 'call-2', name: 'update_annotation', args: { annotationId: createdId, color: '#5b9fe8', note: '已更新的 Pi 批注' } });
  } else if (m.type === 'toolResult' && step === 2) {
    const res = JSON.parse(m.content[0].text);
    if (res.status !== 'updated') {
      send({ type: 'error', message: 'update failed: ' + m.content[0].text });
      return;
    }
    step = 3;
    send({ type: 'tool', id: 'call-3', name: 'list_annotations', args: { page: 1 } });
  } else if (m.type === 'toolResult' && step === 3) {
    const res = JSON.parse(m.content[0].text);
    if (res.total !== 1) {
      send({ type: 'error', message: 'list failed: ' + m.content[0].text });
      return;
    }
    send({ type: 'complete', text: '已通过 Pi Worker 写入并更新第 1 页批注（ID: ' + createdId + '）。', entries: [{ type: 'session', id: 's1' }] });
    lines.close();
    process.stdin.destroy();
  }
});
`
	worker := filepath.Join(t.TempDir(), "pi-annotation-mock.mjs")
	if err := os.WriteFile(worker, []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_NODE", node)
	t.Setenv("NEOREAD_AGENT", worker)

	s, a, _ := pdfAnnotationAgentFixture(t)
	host := httptest.NewServer(s.Handler())
	defer host.Close()
	readRev, closeStream := openAnnotationStream(t, s, host.URL)
	defer closeStream()
	rev0 := readRev()

	chat := &chatInput{
		DocumentID: "doc",
		Question:   "请批注摘要的核心句",
		Agent:      a,
		server:     s,
	}
	conn := APIConnection{URL: "https://api.openai.com/v1", Protocol: "responses", Key: "test-key"}
	req := completionRequest{Model: "gpt-6.2-sol", Tools: true, Vision: true}
	res, err := streamPiChat(t.Context(), conn, req, AIInput{Chat: chat}, nil)
	if err != nil {
		t.Fatalf("streamPiChat: %v", err)
	}
	if !strings.Contains(res.Text, "已通过 Pi Worker 写入") {
		t.Fatalf("unexpected answer: %q", res.Text)
	}

	// Verify SSE notification fired for Pi worker write.
	rev1 := readRev()
	if rev1 == rev0 {
		t.Fatal("Pi worker annotation write did not trigger SSE revision")
	}

	// Verify ToolActivity recorded localized titles for annotation tools.
	titles := map[string]string{}
	for _, tool := range chat.toolSnapshot() {
		titles[tool.Tool] = tool.Title
	}
	if titles["create_annotation"] != "添加批注" || titles["update_annotation"] != "更新批注" || titles["list_annotations"] != "查看批注" {
		t.Fatalf("unexpected tool titles: %+v", titles)
	}

	// Verify updated annotation is persisted in SQLite with sourceAnchors.
	items, err := s.Store.documentAnnotations(t.Context(), "doc")
	if err != nil || len(items) != 1 {
		t.Fatalf("expected 1 persisted annotation, got %d err=%v", len(items), err)
	}
	var ann Annotation
	_ = json.Unmarshal(items[0], &ann)
	if ann.Note != "已更新的 Pi 批注" || ann.Color != "#5b9fe8" || !strings.Contains(string(ann.Location), `"sourceAnchors"`) {
		t.Fatalf("unexpected persisted Pi annotation: %+v loc=%s", ann, ann.Location)
	}
}
