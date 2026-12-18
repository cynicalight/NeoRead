package neoread

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type translationSample struct {
	Scenario     string             `json:"scenario"`
	Ready        float64            `json:"readyMs"`
	ReadyModules []string           `json:"readyModules"`
	Peak         int                `json:"peakKiB"`
	Workers      int                `json:"peakWorkers"`
	Idle         int                `json:"idleKiB"`
	IdleWorkers  int                `json:"idleWorkers"`
	Rounds       []translationRound `json:"rounds"`
}
type translationRound struct {
	Phase      string   `json:"phase"`
	Digest     string   `json:"outputDigest"`
	First      float64  `json:"firstTextMs,omitempty"`
	Usable     float64  `json:"firstUsableMs,omitempty"`
	Total      float64  `json:"totalMs"`
	Chat       float64  `json:"chatFirstMs,omitempty"`
	Count      int      `json:"paragraphs"`
	Rate       float64  `json:"paragraphsPerMinute,omitempty"`
	To         int      `json:"toPi"`
	From       int      `json:"fromPi"`
	Entries    int      `json:"translationEntries"`
	Requests   int      `json:"requests"`
	Retries    int      `json:"retries"`
	Errors     int      `json:"errors"`
	Concurrent int      `json:"maxConcurrent"`
	Modules    []string `json:"modules"`
	Routes     []string `json:"routes"`
}
type translationLab struct {
	*agentLab
	scenario                  string
	trace                     string
	offset                    int
	chatPath                  string
	active, maximum, requests atomic.Int32
	readyModules              []string
}

// Exercise the real import, chapter segmentation, queue admission, JSONL validator,
// transaction and post-commit notification with deterministic source data.
func (l *translationLab) book(index, count int) (string, epubTranslationDocument) {
	t := l.t
	var body strings.Builder
	for i := range count {
		text := fmt.Sprintf("Source %02d section %02d. ", index, i)
		if count == 9 {
			text += strings.Repeat("Reading is an active process. ", 115)
		}
		fmt.Fprintf(&body, "<p>%s</p>", text)
	}
	opf := `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">lab-%d</dc:identifier><dc:title>Translation fixture</dc:title><dc:language>en</dc:language></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>`
	book := buildEPUB(t, []epubFile{{"META-INF/container.xml", fmt.Sprintf(exportContainer, "book.opf")}, {"book.opf", fmt.Sprintf(opf, index)}, {"c.xhtml", exportChapterXHTML("Chapter", body.String())}})
	out := uploadTo(t, l.s, "books", "sample.epub", book)
	if out.Code != 201 {
		t.Fatal(out.Code, out.Body.String())
	}
	doc := decodeBody[Document](t, out.Body.Bytes())
	blocks, err := l.s.readEPUBBlocks(doc.ID)
	if err != nil || len(blocks) != count {
		t.Fatal("unexpected EPUB input", len(blocks), err)
	}
	return doc.ID, blocks
}
func (l *translationLab) upstream(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
		return
	}
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		return
	}
	if bytes.Contains(raw, []byte("NEOREAD_OK")) || bytes.Contains(raw, []byte("Call neoread_probe once")) {
		r.Body = io.NopCloser(bytes.NewReader(raw))
		l.reply(w, r)
		return
	}
	var body struct {
		Messages []struct {
			Role    string
			Content any
		}
		Tools  []json.RawMessage
		Stream bool
	}
	if json.Unmarshal(raw, &body) != nil || len(body.Messages) < 2 || !body.Stream {
		l.t.Error("invalid stream request")
		w.WriteHeader(400)
		return
	}
	l.requests.Add(1)
	n := l.active.Add(1)
	defer l.active.Add(-1)
	for prev := l.maximum.Load(); n > prev; prev = l.maximum.Load() {
		if l.maximum.CompareAndSwap(prev, n) {
			break
		}
	}
	var parts []string
	if len(body.Tools) > 0 {
		if !bytes.Contains(raw, []byte("chat-sentinel")) || bytes.Contains(raw, []byte("Source 0")) {
			l.t.Error("translation leaked into chat")
		}
		parts = []string{"chat-ok"}
	} else {
		if len(body.Messages) != 2 || bytes.Contains(raw, []byte("chat-sentinel")) {
			l.t.Error("non-stateless translation")
		}
		prompt, _ := body.Messages[len(body.Messages)-1].Content.(string)
		if l.scenario == "selection" {
			if !strings.Contains(prompt, "selection-sentinel") {
				l.t.Error("wrong selection")
			}
			parts = []string{"划词译文"}
		} else {
			_, text, ok := strings.Cut(prompt, "输入资料：\n")
			var in translationTestInput
			if !ok || json.NewDecoder(strings.NewReader(text)).Decode(&in) != nil || len(in.Batch.Paragraphs) == 0 {
				l.t.Error("missing translation batch")
				w.WriteHeader(400)
				return
			}
			for _, p := range in.Batch.Paragraphs {
				parts = append(parts, translationParagraphLine(p))
			}
		}
	}
	w.Header().Set("Content-Type", "text/event-stream")
	time.Sleep(20 * time.Millisecond)
	sendTranslationDelta(w, parts[0])
	time.Sleep(8 * time.Millisecond)
	if len(parts) > 1 {
		sendTranslationDelta(w, strings.Join(parts[1:], ""))
	}
	time.Sleep(4 * time.Millisecond)
	finishTranslationStream(w)
}
func (l *translationLab) frames(start time.Time, row *translationRound) {
	data, err := os.ReadFile(l.trace)
	if err != nil {
		l.t.Fatal(err)
	}
	chat := map[string]bool{}
	for _, line := range bytes.Split(bytes.TrimSpace(data[l.offset:]), []byte{'\n'}) {
		if len(line) == 0 {
			continue
		}
		var f struct {
			Kind, Attempt, Direction string
			Bytes, Entries           int
			FirstTextAt              float64
			Modules                  []string
			Chat, Failed             bool
		}
		if json.Unmarshal(line, &f) != nil {
			l.t.Fatal("invalid meter frame")
		}
		row.Modules = f.Modules
		if f.Failed {
			row.Errors++
		}
		if f.Attempt == "" {
			if f.Direction == "out" {
				l.readyModules = f.Modules
			}
			continue
		}
		if f.Direction == "in" {
			row.To += f.Bytes
			if f.Chat {
				chat[f.Attempt] = true
			}
			if strings.HasSuffix(f.Kind, "/start") {
				row.Routes = append(row.Routes, f.Kind)
			}
		} else {
			row.From += f.Bytes
		}
		if !chat[f.Attempt] {
			row.Entries += f.Entries
			if f.FirstTextAt > 0 && row.First == 0 {
				row.First = f.FirstTextAt - float64(start.UnixMicro())/1000
			}
		}
	}
	l.offset = len(data)
}
func (l *translationLab) round(index int) translationRound {
	t := l.t
	s := l.s
	row := translationRound{Phase: "warm"}
	if index == 0 {
		row.Phase = "cold"
	}
	expected := 1
	switch l.scenario {
	case "single":
		row.Count = 1
	case "chapter":
		row.Count = 6
	case "parallel", "mixed":
		row.Count = 9
		expected = 3
	}
	var doc string
	var blocks epubTranslationDocument
	var notifications chan translationEvent
	if row.Count > 0 {
		doc, blocks = l.book(index, row.Count)
		notifications = make(chan translationEvent, 64)
		s.translationMu.Lock()
		if s.translationSubscribers == nil {
			s.translationSubscribers = make(map[string]map[chan translationEvent]struct{})
		}
		s.translationSubscribers[doc] = map[chan translationEvent]struct{}{notifications: {}}
		s.translationMu.Unlock()
	}
	l.requests.Store(0)
	l.maximum.Store(0)
	start := time.Now()
	if l.scenario == "selection" {
		res := workspaceRequest(t, s, "POST", "/api/translate-selection", `{"text":"selection-sentinel"}`, 200)
		row.Usable = labMS(start)
		row.Digest = sourceKey(string(res))
		if !bytes.Contains(res, []byte("划词译文")) {
			t.Fatal("wrong selection answer")
		}
	}
	type result struct {
		err   error
		total float64
	}
	var done chan result
	var commit chan float64
	if doc != "" {
		prefix := "/api/documents/" + doc + "/translations"
		if row.Count == 1 {
			workspaceRequest(t, s, "POST", prefix, jsonText(map[string]string{"blockId": blocks[0].ID}), 202)
		} else {
			workspaceRequest(t, s, "POST", prefix+"/chapter", jsonText(map[string]any{"location": blocks[0].Location}), 202)
		}
		p, err := s.Store.processing(doc)
		if err != nil {
			t.Fatal(err)
		}
		commit = make(chan float64, 1)
		go func() {
			for event := range notifications {
				if event.block.Status == "complete" {
					commit <- labMS(start)
					return
				}
			}
			commit <- 0
		}()
		done = make(chan result, 1)
		go func() { err := s.processTranslation(t.Context(), &p); done <- result{err, labMS(start)} }()
	}
	var chat ChatRun
	var chatStart time.Time
	if l.chatPath != "" {
		if l.scenario == "mixed" {
			expected++
		}
		chatStart = time.Now()
		chat = l.start(l.chatPath, "chat-sentinel", 202)
		turn := l.finish(l.chatPath, chat, "chat", chatStart)
		row.Chat = turn.First
		history, err := s.Store.chatHistory("", chat.SessionID)
		if err != nil || history[len(history)-1].Content != "chat-ok" {
			t.Fatal("wrong chat answer")
		}
		if doc == "" {
			row.Digest = sourceKey(history[len(history)-1].Content)
		}
	}
	if doc != "" {
		completed := <-done
		s.translationMu.Lock()
		delete(s.translationSubscribers, doc)
		close(notifications)
		s.translationMu.Unlock()
		if completed.err != nil {
			t.Fatal(completed.err)
		}
		row.Usable = <-commit
		if row.Usable == 0 {
			t.Fatal("no committed translation event")
		}
		row.Total = completed.total
	}
	if row.Total == 0 {
		row.Total = labMS(start)
	}
	if doc != "" {
		saved, err := s.translations(doc, blocks)
		if err != nil || len(saved) != row.Count {
			t.Fatal("row count mismatch", err)
		}
		for i, b := range saved {
			if b.Status != "complete" || b.BlockID != blocks[i].ID || len(b.Sentences) != 1 || b.Sentences[0].Target != "译文。" || b.Sentences[0].Source != strings.TrimSpace(blocks[i].Text) {
				t.Fatal("wrong translation", i, b.Status, b.Error)
			}
		}
		var count int
		if err := s.Store.DB.QueryRow("SELECT count(*) FROM translations WHERE document_id=?", doc).Scan(&count); err != nil || count != row.Count {
			t.Fatal("duplicate or missing translation", count, err)
		}
		row.Rate = float64(row.Count) * 60000 / row.Total
		row.Digest = sourceKey(jsonText(saved))
	}
	row.Requests = int(l.requests.Load())
	row.Concurrent = int(l.maximum.Load())
	row.Retries = max(0, row.Requests-expected)
	if row.Requests != expected {
		t.Fatalf("model requests %d, want %d", row.Requests, expected)
	}
	l.frames(start, &row)
	if row.Errors != 0 {
		t.Fatal("unexpected error response")
	}
	if l.scenario != "chat" && row.First <= 0 {
		t.Fatal("no first text")
	}
	return row
}

func TestTranslationLab(t *testing.T) {
	scenario := os.Getenv("NEOREAD_TRANSLATION_LAB")
	if scenario == "" {
		t.Skip("pnpm translation:test")
	}
	warm, err := strconv.Atoi(os.Getenv("NEOREAD_TRANSLATION_WARM"))
	if err != nil {
		t.Fatal(err)
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("NEOREAD_DOCUMENTS_DIRECTORY", home)
	l := &translationLab{agentLab: &agentLab{t: t, s: testServer(t)}, scenario: scenario, trace: filepath.Join(home, "trace")}
	l.host = httptest.NewServer(l.s.Handler())
	defer l.host.Close()
	l.model = httptest.NewServer(http.HandlerFunc(l.upstream))
	defer l.model.Close()
	l.configure()
	if scenario == "mixed" || scenario == "chat" {
		l.chatPath = l.session(workReadOnly)
	}
	meter, err := filepath.Abs("../../../../scripts/agent-meter.mjs")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_AGENT", meter)
	t.Setenv("NEOREAD_AGENT_TRACE", l.trace)
	sample := translationSample{Scenario: scenario}
	ctx, cancel := context.WithCancel(t.Context())
	stop := make(chan struct{})
	defer func() { cancel(); <-stop }()
	go func() {
		defer close(stop)
		timer := time.NewTicker(30 * time.Millisecond)
		defer timer.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-timer.C:
				mem, workers, err := labMemory()
				if err != nil {
					t.Error(err)
					return
				}
				sample.Peak = max(sample.Peak, mem)
				sample.Workers = max(sample.Workers, workers)
			}
		}
	}()
	start := time.Now()
	l.s.StartPiWorker(t.Context())
	awaitResidentPi(t, &l.s.piWorker, nil)
	sample.Ready = labMS(start)
	for i := range warm + 1 {
		sample.Rounds = append(sample.Rounds, l.round(i))
	}
	cancel()
	<-stop
	time.Sleep(250 * time.Millisecond)
	sample.Idle, sample.IdleWorkers, err = labMemory()
	if err != nil || sample.IdleWorkers != 1 || sample.Workers != 1 {
		t.Fatal("unexpected resident process count", sample.Workers, sample.IdleWorkers, err)
	}
	if scenario == "parallel" && !slices.ContainsFunc(sample.Rounds, func(r translationRound) bool { return r.Concurrent == 3 }) {
		t.Fatal("no three-way overlap")
	}
	sample.ReadyModules = l.readyModules
	fmt.Println("TRANSLATION_LAB " + jsonText(sample))
}
