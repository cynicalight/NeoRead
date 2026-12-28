package neoread

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func configureTranslationTest(t *testing.T, s *Server, url string) {
	t.Helper()
	c := AIConfig{Primary: "codex", Models: map[string]string{}, TextAPI: APIConnection{URL: url, Model: "test"}, Capabilities: map[string]Capability{}}
	c.Capabilities["text-api"] = Capability{Text: true, Fingerprint: configPrint(c, "text-api")}
	if err := s.writeAIConfig(c); err != nil {
		t.Fatal(err)
	}
}
func translationParagraphLine(p translationParagraph) string {
	data, _ := json.Marshal(map[string]any{"blockId": p.BlockID, "sentences": []TranslationSentence{{Source: p.Source, Target: "译文。"}}})
	return string(data) + "\n"
}
func translationLine(b PDFBlock) string {
	return translationParagraphLine(translationParagraph{BlockID: b.ID, SourceHash: translationHash(translationSource(b)), Source: translationSource(b)})
}

type translationTestInput struct {
	Title       string           `json:"title"`
	Author      string           `json:"author"`
	FrontMatter []string         `json:"frontMatter"`
	Batch       translationBatch `json:"batch"`
}

func readTranslationInput(t *testing.T, r *http.Request) translationTestInput {
	t.Helper()
	var request struct {
		Messages []struct {
			Content string `json:"content"`
		} `json:"messages"`
	}
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
		t.Error(err)
		return translationTestInput{}
	}
	prompt := request.Messages[len(request.Messages)-1].Content
	_, raw, ok := strings.Cut(prompt, "输入资料：\n")
	if !ok {
		t.Error("missing batch input")
		return translationTestInput{}
	}
	var input translationTestInput
	// The batch JSON is followed by a closing reminder; decode only the JSON value.
	if err := json.NewDecoder(strings.NewReader(raw)).Decode(&input); err != nil {
		t.Error(err)
	}
	return input
}
func TestTranslationBatchBoundariesAndContext(t *testing.T) {
	m := layoutManifest{}
	for i, source := range []string{"一二三四五六七", "八九十甲乙丙。", "第三段", "第四段", "第五段"} {
		m.Blocks = append(m.Blocks, PDFBlock{ID: fmt.Sprintf("p1-b%d", i+1), Page: 1, Label: "text", Text: source})
	}
	items := []TranslationBlock{}
	for _, b := range m.Blocks {
		items = append(items, newTranslation(b))
	}
	batches := translationBatches(m, items, 10)
	if len(batches) != 2 || len(batches[0].Paragraphs) != 2 || batches[0].Paragraphs[1].Source != "八九十甲乙丙。" {
		t.Fatalf("split paragraph or counted UTF-8 bytes: %+v", batches)
	}
	if len(batches[0].After) != 2 || len(batches[1].Before) != 2 {
		t.Fatalf("missing context: %+v", batches)
	}
	items[0].Status = "complete"
	retry := translationBatches(m, items, 10)
	if len(retry[0].Paragraphs) != 1 || retry[0].Paragraphs[0].BlockID != m.Blocks[1].ID || retry[0].After[0].BlockID != m.Blocks[2].ID {
		t.Fatal("retry changed boundaries or regenerated completed text")
	}
	prompt := translationPrompt(Document{Title: "论文标题", Author: "作者"}, m, batches[0], "")
	if !strings.Contains(prompt, `"title":"论文标题"`) || !strings.Contains(prompt, `"author":"作者"`) {
		t.Fatal("metadata not attached")
	}
}
func TestTranslationJSONLPublishesOnlyCompleteValidatedLines(t *testing.T) {
	p := translationParagraph{BlockID: "p1-b1", SourceHash: "version", Source: "Sentence."}
	var saved []TranslationBlock
	d := newTranslationJSONL(translationBatch{Paragraphs: []translationParagraph{p}}, func(b TranslationBlock) error { saved = append(saved, b); return nil })
	line := translationParagraphLine(p)
	for _, chunk := range []string{`{"oops":`, "\n", strings.Replace(line, "p1-b1", "p1-b9", 1), line[:len(line)-1]} {
		if err := d.feed(chunk); err != nil {
			t.Fatal(err)
		}
	}
	if len(saved) != 0 {
		t.Fatal("published invalid or incomplete line")
	}
	if err := d.feed("\n" + line); err != nil {
		t.Fatal(err)
	}
	if len(saved) != 1 || saved[0].BlockID != p.BlockID {
		t.Fatalf("line not published immediately or duplicate overwritten: %+v", saved)
	}
}
func sendTranslationDelta(w http.ResponseWriter, text string) {
	data, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": map[string]string{"content": text}}}})
	fmt.Fprintf(w, "data: %s\n\n", data)
	w.(http.Flusher).Flush()
}
func finishTranslationStream(w http.ResponseWriter) {
	fmt.Fprint(w, "data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	w.(http.Flusher).Flush()
}
func waitTranslationSignal(t *testing.T, ch <-chan string) string {
	t.Helper()
	select {
	case id := <-ch:
		return id
	case <-time.After(10 * time.Second):
		t.Fatal("timed out")
		return ""
	}
}
func TestTranslationRunsThreeBatchesAndSavesBeforeProviderCompletes(t *testing.T) {
	s, p, m := translationFixture(t)
	m.Blocks = append(m.Blocks, m.Blocks[1], m.Blocks[1])
	m.Blocks[2].ID = "p1-b3"
	m.Blocks[3].ID = "p1-b4"
	for i := range m.Blocks {
		m.Blocks[i].Text = strings.Repeat(fmt.Sprintf("段%d", i), 5001) + "。"
	}
	started := make(chan string, 4)
	released := make(chan struct{})
	defer close(released)
	var active, maxActive atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		batch := readTranslationInput(t, r).Batch
		n := active.Add(1)
		defer active.Add(-1)
		for old := maxActive.Load(); n > old; old = maxActive.Load() {
			if maxActive.CompareAndSwap(old, n) {
				break
			}
		}
		started <- batch.Paragraphs[0].BlockID
		w.Header().Set("Content-Type", "text/event-stream")
		sendTranslationDelta(w, translationParagraphLine(batch.Paragraphs[0]))
		select {
		case <-released:
		case <-r.Context().Done():
			return
		}
		finishTranslationStream(w)
	}))
	// Close release before the HTTP server so blocked handlers cannot hang cleanup.
	t.Cleanup(provider.Close)
	configureTranslationTest(t, s, provider.URL)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- s.settleTranslations(ctx, &p, m) }()
	first, second, third := waitTranslationSignal(t, started), waitTranslationSignal(t, started), waitTranslationSignal(t, started)
	if first == second || first == third || second == third || first == "p1-b4" || second == "p1-b4" || third == "p1-b4" {
		t.Fatalf("bad batch scheduling: %s %s %s", first, second, third)
	}
	deadline := time.Now().Add(10 * time.Second)
	for {
		items, err := s.translations("doc", m)
		if err != nil {
			t.Fatal(err)
		}
		if items[0].Status == "complete" && items[1].Status == "complete" && items[2].Status == "complete" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("paragraphs waited for provider completion")
		}
		time.Sleep(time.Millisecond)
	}
	select {
	case <-started:
		t.Fatal("started a fourth concurrent batch")
	default:
	}
	cancel()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("workers ignored cancellation")
	}
	items, _ := s.translations("doc", m)
	if maxActive.Load() != 3 || items[0].Status != "complete" || items[1].Status != "complete" || items[2].Status != "complete" || items[3].Status != "pending" {
		t.Fatalf("lost partial results or exceeded concurrency: max=%d %+v", maxActive.Load(), items)
	}
	saved, err := s.Store.processing("doc")
	if err != nil || saved.Phase != "translating" || saved.TranslationsDone != 3 || saved.TranslationsTotal != 4 {
		t.Fatalf("streamed progress was not persisted: %+v, %v", saved, err)
	}
}
func TestTranslationSubscriptionSnapshotAndLiveLine(t *testing.T) {
	s, _, m := translationFixture(t)
	server := httptest.NewServer(s.Handler())
	defer server.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", server.URL+"/api/documents/doc/translations/stream", nil)
	req.Header.Set("Authorization", "Bearer test-secret")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	scan := bufio.NewScanner(res.Body)
	next := func() string {
		t.Helper()
		for scan.Scan() {
			if strings.HasPrefix(scan.Text(), "data: ") {
				return strings.TrimPrefix(scan.Text(), "data: ")
			}
		}
		t.Fatalf("stream ended: %v", scan.Err())
		return ""
	}
	if !strings.Contains(next(), `"pending"`) {
		t.Fatal("missing initial snapshot")
	}
	t1 := newTranslation(m.Blocks[0])
	t1.Status = "complete"
	t1.Sentences = []TranslationSentence{{Source: m.Blocks[0].Text, Target: "译文"}}
	if err = s.saveTranslation("doc", t1); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(next(), `"complete"`) {
		t.Fatal("saved line not pushed")
	}
	cancel()
	res.Body.Close()
	req, _ = http.NewRequest("GET", server.URL+"/api/documents/doc/translations/stream", nil)
	req.Header.Set("Authorization", "Bearer test-secret")
	res, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	scan = bufio.NewScanner(res.Body)
	if !strings.Contains(next(), `"complete"`) {
		t.Fatal("reconnect lost committed paragraph")
	}
}
func TestTranslationTruncatedWindowRetriesBothSides(t *testing.T) {
	s, p, m := translationFixture(t)
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		batch := readTranslationInput(t, r).Batch
		w.Header().Set("Content-Type", "text/event-stream")
		if calls.Add(1) == 1 {
			sendTranslationDelta(w, translationParagraphLine(batch.Paragraphs[0]))
			tail := translationParagraphLine(batch.Paragraphs[1])
			sendTranslationDelta(w, tail[:len(tail)/2])
			return // Upstream disconnects without a successful terminal event.
		}
		if len(batch.Paragraphs) != 2 || batch.Paragraphs[0].BlockID != m.Blocks[0].ID || batch.Paragraphs[1].BlockID != m.Blocks[1].ID {
			t.Errorf("split retry window: %+v", batch.Paragraphs)
		}
		for _, p := range batch.Paragraphs {
			sendTranslationDelta(w, translationParagraphLine(p))
		}
		finishTranslationStream(w)
	}))
	defer provider.Close()
	configureTranslationTest(t, s, provider.URL)
	instantTranslationRetries(t)
	if err := s.settleTranslations(context.Background(), &p, m); err != nil {
		t.Fatalf("individual failure interrupted processing: %v", err)
	}
	// The network retry must retain both sides of the possible continuation.
	items, _ := s.translations("doc", m)
	if calls.Load() != 2 || items[0].Status != "complete" || items[1].Status != "complete" {
		t.Fatalf("truncated row not retried: calls=%d %+v", calls.Load(), items)
	}
}
func TestTranslateBatchUsesBatchDeadline(t *testing.T) {
	s, _, m := translationFixture(t)
	batch := translationBatch{Paragraphs: m.translationParagraphs()}
	service := s.taskGenerationService(AIConfig{Primary: "codex"}, taskTranslation)
	var observed time.Duration
	service.connections["codex"] = generationConnection{VerifiedText: true, Adapter: adapterFunc(func(ctx context.Context, _ GenerateRequest, emit func(ProviderEvent) error) (GenerateResult, error) {
		if deadline, ok := ctx.Deadline(); ok {
			observed = time.Until(deadline)
		}
		var text strings.Builder
		for _, paragraph := range batch.Paragraphs {
			line := translationParagraphLine(paragraph)
			text.WriteString(line)
			if err := emit(ProviderEvent{Text: line}); err != nil {
				return GenerateResult{}, err
			}
		}
		return GenerateResult{Text: text.String(), FinishReason: "stop"}, nil
	})}
	if err := s.translateBatch(t.Context(), Document{ID: "doc"}, m, batch, service, func() {}); err != nil {
		t.Fatal(err)
	}
	if observed < translationBatchTimeout-time.Second || observed > translationBatchTimeout {
		t.Fatalf("provider deadline in %v, want %v", observed, translationBatchTimeout)
	}
}

func TestGenerationRetainsBackgroundDeadlines(t *testing.T) {
	for _, timeout := range []time.Duration{0, translationBatchTimeout} {
		service := &GenerationService{primary: "codex", timeout: timeout, connections: map[string]generationConnection{}}
		service.connections["codex"] = generationConnection{VerifiedText: true, Adapter: adapterFunc(func(ctx context.Context, _ GenerateRequest, emit func(ProviderEvent) error) (GenerateResult, error) {
			deadline, ok := ctx.Deadline()
			want := timeout
			if want == 0 {
				want = 15 * time.Minute
			}
			if !ok || time.Until(deadline) > want || time.Until(deadline) < want-time.Second {
				t.Errorf("unexpected timeout: %v", time.Until(deadline))
			}
			if err := emit(ProviderEvent{Text: "ok"}); err != nil {
				return GenerateResult{}, err
			}
			return GenerateResult{Text: "ok", FinishReason: "stop"}, nil
		})}
		if _, err := service.Generate(context.Background(), AIInput{}, false, nil); err != nil {
			t.Fatal(err)
		}
	}
}

func TestTranslationJSONLRepairsUnescapedLatexBackslashes(t *testing.T) {
	p := translationParagraph{BlockID: "p1-b2", SourceHash: "h2", Source: "Two."}
	var got TranslationBlock
	d := newTranslationJSONL(translationBatch{Paragraphs: []translationParagraph{p}}, func(block TranslationBlock) error {
		got = block
		return nil
	})
	line := `{"blockId":"p1-b2","sourceHash":"h2","sentences":[{"source":"Two.","target":"$\pi$、$\eta$、$\ll$、$\log n$"}]}`
	if err := d.feed(line + "\n"); err != nil {
		t.Fatal(err)
	}
	if !d.completed[p.BlockID] || len(got.Sentences) != 1 || got.Sentences[0].Target != `$\pi$、$\eta$、$\ll$、$\log n$` {
		t.Fatalf("unescaped LaTeX was not repaired: decoder=%+v block=%+v", d, got)
	}
}

func TestTranslationJSONLKeepsServerSourceHash(t *testing.T) {
	p := translationParagraph{BlockID: "p1-b2", SourceHash: "h2", Source: "Two."}
	var got TranslationBlock
	d := newTranslationJSONL(translationBatch{Paragraphs: []translationParagraph{p}}, func(block TranslationBlock) error {
		got = block
		return nil
	})
	// A model that still echoes a miscopied hash must not fail the paragraph.
	line := `{"blockId":"p1-b2","sourceHash":"stale","sentences":[{"source":"Two.","target":"二。"}]}`
	if err := d.feed(line + "\n"); err != nil {
		t.Fatal(err)
	}
	if !d.completed[p.BlockID] || got.SourceHash != "h2" {
		t.Fatalf("paragraph was not saved under the sent hash: decoder=%+v block=%+v", d, got)
	}
	prompt := translationPrompt(Document{Title: "t"}, layoutManifest{Pages: 1}, translationBatch{Paragraphs: []translationParagraph{p}}, "")
	if strings.Contains(prompt, "sourceHash") || strings.Contains(prompt, `"h2"`) {
		t.Fatal("prompt still asks the model for source hashes")
	}
}

func TestRepairInvalidJSONEscapesPreservesValidEscapesAndOutsideText(t *testing.T) {
	valid := `{"target":"quote: \" newline: \n unicode: \u03c0 slash: \\ solidus: \/"}`
	if got, changed := repairInvalidJSONEscapes(valid); changed || got != valid {
		t.Fatalf("valid JSON changed: changed=%v %q", changed, got)
	}
	broken := `{"target":"$\pi$"}\tail`
	want := `{"target":"$\\pi$"}\tail`
	if got, changed := repairInvalidJSONEscapes(broken); !changed || got != want {
		t.Fatalf("wrong repair: changed=%v got=%q want=%q", changed, got, want)
	}
}

func TestTranslationJSONLNamesStructurallyBrokenLines(t *testing.T) {
	a, b := translationParagraph{BlockID: "p1-b1", SourceHash: "h1", Source: "One."}, translationParagraph{BlockID: "p1-b2", SourceHash: "h2", Source: "Two."}
	d := newTranslationJSONL(translationBatch{Paragraphs: []translationParagraph{a, b}}, func(TranslationBlock) error { return nil })
	for _, line := range []string{"```jsonl", `{"blockId":"p1-b2","sourceHash":"h2","sentences":`, translationParagraphLine(a)} {
		if err := d.feed(strings.TrimSuffix(line, "\n") + "\n"); err != nil {
			t.Fatal(err)
		}
	}
	if !strings.HasPrefix(d.invalid["p1-b2"], "第 2 行不是合法的 JSON") || d.malformed != 1 || !strings.HasPrefix(d.firstMalformed, "第 1 行") || !d.completed["p1-b1"] {
		t.Fatalf("broken lines not attributed: %+v %d %q", d.invalid, d.malformed, d.firstMalformed)
	}
}
func TestPDFRetryAcrossSidebar(t *testing.T) {
	s, p, original := translationFixture(t)
	m := continuationFixture()
	m.Blocks[1].Label = "aside_text"
	for i := range m.Blocks {
		m.Blocks[i].Bounds = original.Blocks[0].Bounds
	}
	if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), []byte(jsonText(m)), 0600); err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct{ Messages []struct{ Content string } }
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
			return
		}
		prompt := request.Messages[len(request.Messages)-1].Content
		if strings.Contains(prompt, "mayContinueFrom") || strings.Contains(prompt, "A note.") || strings.Contains(prompt, `"segments"`) {
			t.Error("cross-page sentence was constrained or included sidebar text")
		}
		if calls.Add(1) == 1 {
			writeAPIReply(w, `{}`)
			return
		}
		writeAPIReply(w, continuationLine)
	}))
	defer provider.Close()
	configureTranslationTest(t, s, provider.URL)
	if err := s.settleTranslations(t.Context(), &p, m); err != nil {
		t.Fatal(err)
	}
	rows, err := s.translations("doc", m)
	if err != nil || calls.Load() != 2 || len(rows) != 2 || rows[1].Group == nil || rows[0].Status != "complete" {
		t.Fatal(err, rows)
	}
}

func TestPDFRetryOnlyInvalidFirstParagraph(t *testing.T) {
	s, p, m := translationFixture(t)
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		batch := readTranslationInput(t, r).Batch
		if calls.Add(1) == 1 {
			writeAPIReply(w, fmt.Sprintf(`{"blockId":%q,"sentences":[{"source":%q,"target":""}]}`, m.Blocks[0].ID, m.Blocks[0].Text)+"\n"+translationLine(m.Blocks[1]))
			return
		}
		if len(batch.Paragraphs) != 1 || batch.Paragraphs[0].BlockID != m.Blocks[0].ID {
			t.Errorf("retried valid paragraph: %+v", batch.Paragraphs)
		}
		writeAPIReply(w, translationLine(m.Blocks[0]))
	}))
	defer provider.Close()
	configureTranslationTest(t, s, provider.URL)
	if err := s.settleTranslations(t.Context(), &p, m); err != nil {
		t.Fatal(err)
	}
	items, err := s.translations("doc", m)
	if err != nil || calls.Load() != 2 || len(items) != 2 || items[0].Status != "complete" || items[1].Status != "complete" {
		t.Fatal(err, items)
	}
}

func TestPDFRetryReusesNormalMergeProtocol(t *testing.T) {
	s, p, original := translationFixture(t)
	m := layoutManifest{Pages: 1, Blocks: []PDFBlock{
		{ID: "p1-b1", Page: 1, Label: "text", Text: "We study users’", Bounds: original.Blocks[0].Bounds},
		{ID: "p1-b2", Page: 1, Label: "text", Text: "epistemic activity. Next.", Bounds: original.Blocks[0].Bounds},
	}}
	if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), []byte(jsonText(m)), 0600); err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct{ Messages []struct{ Content string } }
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
			return
		}
		prompt := request.Messages[len(request.Messages)-1].Content
		if strings.Contains(prompt, `"segments"`) {
			t.Error("follow-up retry used per-block segments protocol instead of normal merge protocol")
		}
		if calls.Add(1) == 1 {
			writeAPIReply(w, `{}`)
			return
		}
		writeAPIReply(w, strings.ReplaceAll(continuationLine, "p2-b2", "p1-b2")+"\n")
	}))
	defer provider.Close()
	configureTranslationTest(t, s, provider.URL)
	if err := s.settleTranslations(t.Context(), &p, m); err != nil {
		t.Fatal(err)
	}
	rows, err := s.translations("doc", m)
	if err != nil || calls.Load() != 2 || len(rows) != 2 || rows[0].Status != "complete" || rows[1].Group == nil {
		t.Fatalf("calls=%d err=%v rows=%+v", calls.Load(), err, rows)
	}
}

func TestPDFRetryCitationContinuation(t *testing.T) {
	for _, tc := range []struct {
		sentence, offset, blocks int
		tail                     string
	}{
		{7, 979, 2, " interpretation"},
		{6, 622, 6, " citations"},
	} {
		t.Run(fmt.Sprintf("sentence%d", tc.sentence), func(t *testing.T) {
			s, processing, original := translationFixture(t)
			m := layoutManifest{Pages: 1}
			var sentences []TranslationSentence
			const intro = "We measured the sample. "
			prefix := strings.Repeat(intro, tc.sentence-2)
			for range tc.sentence - 2 {
				sentences = append(sentences, TranslationSentence{Source: strings.TrimSpace(intro), Target: "测量样本。"})
			}
			const cited = "Study. 1 Result. 2"
			padding := strings.Repeat("a", tc.offset-len(prefix)-len(cited)-1) + " "
			first := PDFBlock{ID: "p1-b1", Page: 1, Label: "text", Text: prefix + padding + cited + tc.tail,
				MathText: prefix + padding + "Study.^{1} Result.^{2}" + tc.tail}
			m.Blocks = append(m.Blocks, first, PDFBlock{ID: "p1-b2", Page: 1, Label: "text", Text: "continues here."})
			if tc.blocks == 6 {
				m.Blocks = append(m.Blocks, PDFBlock{ID: "p1-b3", Page: 1, Label: "text", Text: "Further detail."})
				for i := 4; i <= 6; i++ {
					m.Blocks = append(m.Blocks, PDFBlock{ID: fmt.Sprintf("p1-b%d", i), Page: 1, Label: "text", Text: fmt.Sprintf("Independent %d.", i)})
				}
			}
			for i := range m.Blocks {
				m.Blocks[i].Bounds = original.Blocks[0].Bounds
			}
			if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), []byte(jsonText(m)), 0600); err != nil {
				t.Fatal(err)
			}
			ps := m.translationParagraphs()
			marked := strings.TrimSuffix(strings.TrimPrefix(ps[0].Prompt, prefix), tc.tail)
			sentences = append(sentences, TranslationSentence{Source: marked, Target: "研究。[[cite:p1-b1:1]]结果。[[cite:p1-b1:2]]", Parts: []pdfSentencePart{{BlockID: first.ID, Text: marked}}})
			last := TranslationSentence{Target: "下文继续。", Source: strings.TrimSpace(tc.tail), Parts: []pdfSentencePart{{BlockID: first.ID, Text: strings.TrimSpace(tc.tail)}}}
			for _, p := range ps[1:min(3, len(ps))] {
				last.Source += " " + p.Source
				last.Parts = append(last.Parts, pdfSentencePart{BlockID: p.BlockID, Text: p.Source})
			}
			response := jsonText(TranslationBlock{BlockID: first.ID, Sentences: append(sentences, last)}) + "\n"
			for _, p := range ps[min(3, len(ps)):] {
				response += translationParagraphLine(p)
			}
			decoder := pdfParagraphDecoder{input: ps}
			if prefixRows := decoder.decode(sentences); len(prefixRows) != 0 || decoder.units != tc.offset {
				end := decoder.units
				if len(prefixRows) > 0 {
					end = prefixRows[0].Sentences[tc.sentence-2].Parts[0].End
				}
				t.Errorf("cursor before sentence %d: %d/%d, want %d", tc.sentence, end, len(first.Text), tc.offset)
			}
			var calls atomic.Int32
			provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if got := len(readTranslationInput(t, r).Batch.Paragraphs); got != tc.blocks {
					t.Errorf("requested %d blocks, want %d", got, tc.blocks)
				}
				if calls.Add(1) == 1 {
					writeAPIReply(w, `{}`)
					return
				}
				writeAPIReply(w, response)
			}))
			defer provider.Close()
			configureTranslationTest(t, s, provider.URL)
			if err := s.settleTranslations(t.Context(), &processing, m); err != nil {
				t.Fatal(err)
			}
			rows, err := s.translations("doc", m)
			if err != nil || calls.Load() != 2 || len(rows) != tc.blocks {
				t.Fatalf("calls=%d rows=%d err=%v", calls.Load(), len(rows), err)
			}
			done, total := translationCounts(rows)
			if done != tc.blocks || total != tc.blocks {
				t.Fatalf("%d/%d: %s, %s", done, total, rows[0].Error, rows[1].Error)
			}
			before := rows[0].Sentences[tc.sentence-2]
			if before.Parts[0].End != tc.offset || before.Target != `研究。$^{\text{1}}$结果。$^{\text{2}}$` {
				t.Fatalf("%d/%d at %d/%d target=%q", done, total, before.Parts[0].End, len(first.Text), before.Target)
			}
			t.Logf("%d/%d at %d/%d", done, total, before.Parts[0].End, len(first.Text))
		})
	}
}

func TestTranslationAsksOnceMoreForParagraphsTheModelSkipped(t *testing.T) {
	s, p, m := translationFixture(t)
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		batch := readTranslationInput(t, r).Batch
		if calls.Add(1) == 2 {
			if len(batch.Paragraphs) != 1 || batch.Paragraphs[0].BlockID != m.Blocks[1].ID {
				t.Errorf("expected just the skipped paragraph: %+v", batch.Paragraphs)
			}
			writeAPIReply(w, translationLine(m.Blocks[1]))
			return
		}
		writeAPIReply(w, translationParagraphLine(batch.Paragraphs[0]))
	}))
	defer provider.Close()
	configureTranslationTest(t, s, provider.URL)
	if err := s.settleTranslations(context.Background(), &p, m); err != nil {
		t.Fatal(err)
	}
	items, _ := s.translations("doc", m)
	if calls.Load() != 2 || items[0].Status != "complete" || items[1].Status != "complete" {
		t.Fatalf("skipped paragraph not recovered: calls=%d %+v", calls.Load(), items)
	}
	if _, err := os.Stat(filepath.Join(s.Store.Root, "cache", "doc", "translation-failures")); !os.IsNotExist(err) {
		t.Fatal("recorded a failure for a recovered batch")
	}
}

func TestTranslationFailureNamesTheCauseWithoutSavingOutput(t *testing.T) {
	s, p, m := translationFixture(t)
	const malformed = "not json at all"
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		batch := readTranslationInput(t, r).Batch
		text := malformed + "\n"
		if calls.Add(1) == 1 {
			text = translationParagraphLine(batch.Paragraphs[0])
		}
		writeAPIReply(w, text)
	}))
	defer provider.Close()
	configureTranslationTest(t, s, provider.URL)
	if err := s.settleTranslations(context.Background(), &p, m); err != nil {
		t.Fatalf("individual failure interrupted processing: %v", err)
	}
	items, err := s.translations("doc", m)
	if err != nil || len(items) != 2 {
		t.Fatalf("read translations: %v, got %d items", err, len(items))
	}
	want := "补译后仍未完成：请求 1 个原文块，0 个通过校验，另有 1 行无法解析（第 1 行不是合法的 JSON，请重试此段）"
	if items[0].Status != "complete" || items[1].Status != "failed" || items[1].Error != want {
		t.Fatalf("failure cause not recorded: %q", items[1].Error)
	}
	dir := filepath.Join(s.Store.Root, "cache", "doc", "translation-failures")
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 1 {
		t.Fatalf("diagnostic not written: %v %v", entries, err)
	}
	data, err := os.ReadFile(filepath.Join(dir, entries[0].Name()))
	if err != nil {
		t.Fatal(err)
	}
	report := string(data)
	for _, part := range []string{
		"batch: p1-b1…p1-b2 (2 paragraphs)",
		"failed p1-b2: " + want,
		"=== attempt 1: 2 paragraphs requested, 1 saved, 1 output lines, 0 unparsable",
		"=== attempt 2: 1 paragraphs requested, 0 saved, 1 output lines, 1 unparsable",
	} {
		if !strings.Contains(report, part) {
			t.Errorf("diagnostic misses %q", part)
		}
	}
	for _, private := range []string{"--- raw output ---", malformed, m.Blocks[0].Text, m.Blocks[1].Text, "译文。"} {
		if strings.Contains(report, private) {
			t.Fatal("diagnostic contains raw input or model output")
		}
	}
	// Only the most recent diagnostics are kept.
	batch := translationBatch{Paragraphs: []translationParagraph{{BlockID: "p1-b2"}}}
	attempt := &translationAttempt{decoder: newTranslationJSONL(batch, nil)}
	for i := 0; i < translationFailureLogs+2; i++ {
		s.recordTranslationFailure("doc", batch, []*translationAttempt{attempt}, []TranslationBlock{{BlockID: "p1-b2", Error: "x"}})
	}
	if entries, _ = os.ReadDir(dir); len(entries) != translationFailureLogs {
		t.Fatalf("kept %d diagnostics", len(entries))
	}
}

func TestTranslationPromptSendsMathTextButAlignsExtractedText(t *testing.T) {
	text := "where L (1) i ( ξ ) are polynomials. They interpolate."
	m := layoutManifest{Blocks: []PDFBlock{{ID: "p1-b1", Page: 1, Label: "text", Text: text, MathText: "where L^{(1)}_{i} ( ξ ) are polynomials. They interpolate."}}}
	paragraphs := m.translationParagraphs()
	if paragraphs[0].Source != text || paragraphs[0].SourceHash != translationHash(text) {
		t.Fatalf("paragraph = %+v", paragraphs[0])
	}
	prompt := translationPrompt(Document{Title: "Test"}, m, translationBatch{Paragraphs: paragraphs}, "")
	if !strings.Contains(prompt, `"source":"where L^{(1)}_{i} ( ξ ) are polynomials. They interpolate."`) || strings.Contains(prompt, `"source":"where L (1)`) {
		t.Fatalf("prompt does not carry mathText:\n%s", prompt)
	}
	var saved []TranslationBlock
	d := newTranslationJSONL(translationBatch{Paragraphs: paragraphs}, func(b TranslationBlock) error { saved = append(saved, b); return nil })
	line := `{"blockId":"p1-b1","sentences":[{"source":"where $L^{(1)}_i(\\xi)$ are polynomials.","target":"其中 $L^{(1)}_i(\\xi)$ 是多项式。"},{"source":"They interpolate.","target":"它们用于插值。"}]}` + "\n"
	if err := d.feed(line); err != nil {
		t.Fatal(err)
	}
	if len(saved) != 1 || saved[0].SourceHash != translationHash(text) || len(saved[0].Sentences) != 2 {
		t.Fatalf("saved = %+v", saved)
	}
}
