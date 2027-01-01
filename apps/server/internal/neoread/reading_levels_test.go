package neoread

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"neoread.local/server/internal/diagnostics"
)

func TestReadingLevelsModelChoice(t *testing.T) {
	s, _, _ := translationFixture(t)
	save := func(fields string) AIConfig {
		t.Helper()
		body := `{"primary":"api","models":{"api":"chat"},"efforts":{"api":{"chat":"high"}},"translationModels":{"api":"fast"}` + fields + "}"
		if res := request(t, s, "PUT", "/api/ai/config", strings.NewReader(body)); res.Code != 200 {
			t.Fatal(res.Code, res.Body.String())
		}
		return s.aiConfig()
	}
	check := func(config AIConfig, model, effort string) {
		t.Helper()
		choice := s.apiAgentAdapter(config.readingLevelConfig(), taskChat).text
		if choice.model != model || choice.level != effort || config.Models["api"] != "chat" || config.TranslationModels["api"] != "fast" {
			t.Fatal(choice)
		}
	}
	check(save(""), "chat", "high")
	check(save(`,"readingLevelModels":{"api":"paper"},"readingLevelEfforts":{"api":{"paper":"low"}}`), "paper", "low")
	check(save(""), "paper", "low")
	check(save(`,"readingLevelModels":{"api":""}`), "chat", "high")
}

func TestReadingLevelsVerifyEvidence(t *testing.T) {
	paragraphs := []levelParagraph{{"p1-b1", []string{"First sentence. ", "Second sentence."}}}
	valid := `{"items":[{"blockId":"p1-b1","role":"method","evidence":[2],"topic":"步骤","takeaway":"方法分两步。","reason":"进一步说明。"}]}`
	levels, err := parseReadingLevels(valid, paragraphs)
	if err != nil || len(levels) != 1 || levels[0].Evidence[0] != "Second sentence." || levels[0].Source != "First sentence. Second sentence." {
		t.Fatal(levels, err)
	}
	for _, invalid := range []string{`{"items":[]}`, valid[:len(valid)-1], strings.Replace(valid, "p1-b1", "p1-b2", 1), strings.Replace(valid, "method", "invalid", 1), strings.Replace(valid, "步骤", "", 1)} {
		if _, err := parseReadingLevels(invalid, paragraphs); err == nil {
			t.Fatalf("accepted %s", invalid)
		}
	}
	for _, ids := range []string{"[]", "[0]", "[3]", "[1,1]", "[2,1]", "[1,2,3,4]"} {
		if _, err := parseReadingLevels(strings.Replace(valid, "[2]", ids, 1), paragraphs); err == nil {
			t.Fatalf("accepted %s", ids)
		}
	}
}

func TestReadingLevelsKeepOnlyCurrentSources(t *testing.T) {
	s, _, m := translationFixture(t)
	b := m.Blocks[0]
	path := "/api/documents/doc/reading-levels?lang=zh"
	get := func(path string) []readingLevel {
		t.Helper()
		res := request(t, s, "GET", path, nil)
		var levels []readingLevel
		if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &levels) != nil {
			t.Fatal(res.Code, res.Body.String())
		}
		return levels
	}
	if len(get(path)) != 0 {
		t.Fatal("unexpected results")
	}
	send := func(text string) int {
		batch := []levelParagraph{{b.ID, []string{text}}}
		return request(t, s, "POST", path, strings.NewReader(jsonText(batch))).Code
	}
	if send("invented source") != 409 || send(b.Text) != 409 {
		t.Fatal("invalid source or missing model was accepted")
	}
	levels := []readingLevel{{BlockID: b.ID, Source: b.Text, Evidence: []string{"First sentence."}, levelText: levelText{Topic: "测试", Takeaway: "原句", Role: "result"}}}
	if err := s.saveReadingLevels(t.Context(), "doc", "zh", levels); err != nil {
		t.Fatal(err)
	}
	if saved := get(path); len(saved) != 1 || saved[0].Source != b.Text || saved[0].Topic != "测试" || len(get(strings.Replace(path, "zh", "en", 1))) != 0 {
		t.Fatal(saved)
	}
	m.Blocks[0].Text = "A different paragraph."
	if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), []byte(jsonText(m)), 0600); err != nil {
		t.Fatal(err)
	}
	if len(get(path)) != 0 || !errors.Is(s.saveReadingLevels(t.Context(), "doc", "zh", levels), errLevelSource) {
		t.Fatal("reused a stale source")
	}
}

func configureReadingProvider(t *testing.T, s *Server, url string) {
	t.Helper()
	c := AIConfig{Primary: "codex", Models: map[string]string{}, TextAPI: APIConnection{URL: url, Model: "test"}, Capabilities: map[string]Capability{}}
	c.Capabilities["text-api"] = Capability{Text: true, Fingerprint: configPrint(c, "text-api")}
	if err := s.writeAIConfig(c); err != nil {
		t.Fatal(err)
	}
}

func TestReadingLevelsInputDiagnostics(t *testing.T) {
	s, _, m := translationFixture(t)
	logs, err := diagnostics.New(filepath.Join(s.Store.Root, "logs"), "session", "test-secret")
	if err != nil {
		t.Fatal(err)
	}
	s.SetDiagnostics(logs)
	b := m.Blocks[0]
	valid := levelParagraph{b.ID, []string{b.Text}}
	want := map[string]string{}
	for _, tc := range []struct {
		batch  []levelParagraph
		reason string
	}{
		{[]levelParagraph{{"private-id", []string{b.Text}}}, "source_changed"},
		{[]levelParagraph{{b.ID, []string{"private text"}}}, "source_changed"},
		{[]levelParagraph{valid, valid}, "invalid_sentences"},
		{[]levelParagraph{{b.ID, nil}}, "invalid_sentences"},
		{[]levelParagraph{{b.ID, []string{b.Text, ""}}}, "invalid_sentences"},
		{[]levelParagraph{{b.ID, slices.Repeat([]string{"x"}, 257)}}, "invalid_sentences"},
	} {
		res := request(t, s, "POST", "/api/documents/doc/reading-levels?lang=zh", strings.NewReader(jsonText(tc.batch)))
		rid := res.Header().Get("X-NeoRead-Request-ID")
		if rid == "" || res.Code != 409 || !strings.Contains(res.Body.String(), "原文或分句已变更，请重新打开论文") {
			t.Fatal(res.Code, res.Body.String())
		}
		want[rid] = tc.reason
	}
	events := exportedDiagnosticEvents(t, logs, s.Store.Root)
	rejected := events["reading_levels.rejected"]
	if len(rejected) != len(want) || len(events["reading_levels.save"]) != 0 {
		t.Fatalf("expected %d input rejections and no saves, got %d rejections and %d saves", len(want), len(rejected), len(events["reading_levels.save"]))
	}
	for _, e := range rejected {
		rid, _ := e["requestId"].(string)
		if want[rid] == "" || e["level"] != "error" || e["phase"] != "input_validation" || e["errorCode"] != "protocol" || e["reasonCode"] != want[rid] {
			t.Error("unexpected input diagnostic", e)
		}
		delete(want, rid)
	}
	if data := jsonText(rejected); strings.Contains(data, "private") || strings.Contains(data, b.Text) {
		t.Error("input leaked into diagnostics")
	}
}

func TestReadingLevelsProviderRoundTrip(t *testing.T) {
	s, _, _ := translationFixture(t)
	logs, err := diagnostics.New(filepath.Join(s.Store.Root, "logs"), "session", "test-secret")
	if err != nil {
		t.Fatal(err)
	}
	s.SetDiagnostics(logs)
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := calls.Add(1)
		answer := `{"items":[{"blockId":"p1-b1","role":"result","evidence":[2],"topic":"测试","takeaway":"结论","reason":"证据"}]}`
		if n == 1 {
			answer = strings.Replace(answer, "[2]", "[99]", 1)
		}
		writeAPIReply(w, answer)
	}))
	defer provider.Close()
	configureReadingProvider(t, s, provider.URL)
	path := "/api/documents/doc/reading-levels?lang=zh"
	var rid string
	generate := func() int {
		res := request(t, s, "POST", path, strings.NewReader(`[{"blockId":"p1-b1","sentences":["First sentence. ","Second sentence."]}]`))
		rid = res.Header().Get("X-NeoRead-Request-ID")
		return res.Code
	}
	if generate() != 502 || strings.TrimSpace(request(t, s, "GET", path, nil).Body.String()) != "[]" {
		t.Fatal("published unverified result")
	}
	rejected := exportedDiagnosticEvents(t, logs, s.Store.Root)["reading_levels.rejected"]
	if len(rejected) != 1 || rejected[0]["level"] != "error" || rejected[0]["requestId"] != rid || rejected[0]["reasonCode"] != "invalid_evidence" {
		t.Error("expected a correlated protocol error", rejected)
	}
	if generate() != 200 {
		t.Fatal("generation failed")
	}
	var levels []readingLevel
	if json.Unmarshal(request(t, s, "GET", path, nil).Body.Bytes(), &levels) != nil || len(levels) != 1 || levels[0].Evidence[0] != "Second sentence." || !slices.Equal(levels[0].EvidenceIndexes, []int{1}) || calls.Load() != 2 {
		t.Fatal(levels, calls.Load())
	}
	if _, err := s.Store.DB.Exec("CREATE TRIGGER reject_level BEFORE INSERT ON reading_levels BEGIN SELECT RAISE(ABORT, 'private failure'); END"); err != nil {
		t.Fatal(err)
	}
	if generate() != 500 {
		t.Fatal("expected a failed save")
	}
	saved := exportedDiagnosticEvents(t, logs, s.Store.Root)["reading_levels.save"]
	if len(saved) != 2 || saved[0]["level"] != "info" || saved[1]["level"] != "error" || saved[1]["requestId"] != rid || saved[1]["errorCode"] != "save" || saved[1]["reasonCode"] != "write_failed" || strings.Contains(jsonText(saved), "private failure") {
		t.Error("expected a committed save followed by a correlated write failure", saved)
	}
}

func TestReadingLevelsRetryExcessQuotesOnce(t *testing.T) {
	s, _, layout := translationFixture(t)
	batch := []levelParagraph{{"p1-b1", []string{"One. ", "Two. ", "Three. ", "Four."}}}
	layout.Blocks[0].Text = strings.Join(batch[0].Sentences, "")
	if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), []byte(jsonText(layout)), 0600); err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		answer := `{"items":[{"blockId":"p1-b1","role":"result","evidence":[1,2,3,4],"topic":"结果","takeaway":"结论","reason":"证据"}]}`
		if calls.Add(1) == 4 {
			answer = strings.Replace(answer, "[1,2,3,4]", "[2,4]", 1)
		}
		writeAPIReply(w, answer)
	}))
	defer provider.Close()
	configureReadingProvider(t, s, provider.URL)
	path := "/api/documents/doc/reading-levels?lang=zh"
	if res := request(t, s, "POST", path, strings.NewReader(jsonText(batch))); res.Code != 502 || calls.Load() != 2 || strings.TrimSpace(request(t, s, "GET", path, nil).Body.String()) != "[]" {
		t.Fatalf("expected one retry and no partial write, got %d after %d calls", res.Code, calls.Load())
	}
	res := request(t, s, "POST", path, strings.NewReader(jsonText(batch)))
	var saved []readingLevel
	if res.Code != 200 || calls.Load() != 4 || json.Unmarshal(res.Body.Bytes(), &saved) != nil || len(saved) != 1 || strings.Join(saved[0].Evidence, " ") != "Two. Four." {
		t.Fatalf("expected corrected evidence, got %d after %d calls", res.Code, calls.Load())
	}
}
