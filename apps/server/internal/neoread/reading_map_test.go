package neoread

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"neoread.local/server/internal/diagnostics"
)

const sampleMap = `[{"title":"效率","points":[{"title":"代价","summary":"训练代价下降","sources":[2,1]}]}]`

func TestReadingMapRequiresPartition(t *testing.T) {
	levels := []readingLevel{{BlockID: "one", Source: "private text", Evidence: []string{"private quote"}, levelText: levelText{Topic: "cost", Reason: "private explanation"}}, {BlockID: "two"}}
	if prompt := mapPrompt("en", levels); strings.Contains(prompt, "private") || !strings.Contains(prompt, "cost") || !strings.Contains(prompt, "English") {
		t.Fatal("unexpected model input")
	}
	branches, err := parseReadingMap(sampleMap, levels, nil)
	if err != nil || strings.Join(branches[0].Points[0].Sources, ",") != "one,two" {
		t.Fatal(branches, err)
	}
	for _, invalid := range []string{"[]", "[1]", "[2,1,2]", "[0,1]", "[1,3]", `["one","two"]`, `[1]},{"title":"其他","summary":"摘要","sources":[1,2]`} {
		if _, err := parseReadingMap(strings.Replace(sampleMap, "[2,1]", invalid, 1), levels, nil); err == nil {
			t.Fatal(invalid)
		}
	}
	for _, invalid := range []string{"[]", "null", "{}", strings.Replace(sampleMap, "代价", " ", 1), strings.Replace(sampleMap, "效率", strings.Repeat("a", 81), 1)} {
		if _, err := parseReadingMap(invalid, levels, nil); err == nil {
			t.Fatal(invalid)
		}
	}
}

func TestReadingMapKeepsSingleSourceClaimsLocal(t *testing.T) {
	levels := []readingLevel{
		{BlockID: "question", levelText: levelText{Topic: "适用性", Takeaway: "能否适用仍待检验。"}},
		{BlockID: "result", levelText: levelText{Topic: "实验", Takeaway: "最优秩随指标变化。"}},
	}
	raw := `[{"title":"适配","points":[{"title":"实验","summary":"最优秩随指标变化。","sources":[1]},{"title":"适用性","summary":"仍待检验。","sources":[2]}]}]`
	branches, err := parseReadingMap(raw, levels, nil)
	if err != nil {
		t.Fatal(err)
	}
	for i, p := range branches[0].Points {
		if p.Title != levels[i].Topic || p.Summary != levels[i].Takeaway || p.Sources[0] != levels[i].BlockID {
			t.Fatal(p)
		}
	}
}

func TestReadingMapAssignsOnlySparseOmissions(t *testing.T) {
	levels := make([]readingLevel, 10)
	levels[2] = readingLevel{BlockID: "third", Source: "private paragraph", levelText: levelText{Topic: "missing topic"}}
	levels[9].BlockID = "last"
	raw := strings.Replace(sampleMap, "[2,1]", "[1,2,4,5,6,7,8,9,10]", 1)
	for _, reply := range []string{"[0]", "[2]", "[1,1]", "[]", "invalid", "[1]"} {
		calls := 0
		branches, err := parseReadingMap(raw, levels, func(prompt string) string {
			calls++
			if strings.Contains(prompt, "private") || !strings.Contains(prompt, "missing topic") {
				t.Fatal("unexpected input")
			}
			return reply
		})
		if calls != 1 || (err == nil) != (reply == "[1]") {
			t.Fatal(reply, calls, err)
		}
		if err == nil {
			sources := branches[0].Points[0].Sources
			if len(sources) != 10 || sources[2] != "third" || sources[9] != "last" {
				t.Fatal(sources)
			}
		}
	}
	for _, invalid := range []string{sampleMap, strings.Replace(raw, "1,2", "1,1", 1)} {
		_, err := parseReadingMap(invalid, levels, func(string) string { t.Fatal("unbounded repair"); return "" })
		if err == nil {
			t.Fatal("invalid assignment accepted")
		}
	}
}

func TestReadingMapFollowsAcknowledgmentsAcrossPages(t *testing.T) {
	layout := layoutManifest{Blocks: []PDFBlock{
		{Label: "paragraph_title", Text: "ACKNOWLEDGMENTS"},
		{ID: "support", Label: "text"},
		{Label: "reference_content"},
		{ID: "authors", Label: "text"},
		{Label: "paragraph_title", Text: "Appendix A"},
		{ID: "data", Label: "text"},
	}}
	levels := []readingLevel{
		{BlockID: "authors", levelText: levelText{Role: "other", Topic: "作者名录"}},
		{BlockID: "support", levelText: levelText{Role: "other", Topic: "计算资源支持"}},
		{BlockID: "data", levelText: levelText{Role: "other", Topic: "计算资源需求"}},
	}
	if got := orderedInsights(layout, levels); len(got) != 1 || got[0].BlockID != "data" {
		t.Fatal(got)
	}
}

func TestReadingMapLeavesCreditsInStructure(t *testing.T) {
	_, _, layout := translationFixture(t)
	levels := []readingLevel{
		{BlockID: "p1-b2", levelText: levelText{Role: "other", Topic: "同行反馈致谢"}},
		{BlockID: "p1-b1", levelText: levelText{Role: "result", Topic: "致谢文本分类结果"}},
	}
	for _, topic := range []string{"同行反馈致谢", "Acknowledgments", "Funding statement"} {
		levels[0].Topic = topic
		if got := orderedInsights(layout, levels); len(got) != 1 || got[0].BlockID != "p1-b1" {
			t.Fatal(got)
		}
	}
}

func TestReadingMapCacheAndSources(t *testing.T) {
	s, _, m := translationFixture(t)
	path := "/api/documents/doc/reading-map?lang=zh"
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			writeAPIReply(w, strings.Replace(sampleMap, "[2,1]", "[1]", 1))
			return
		}
		writeAPIReply(w, sampleMap)
	}))
	defer provider.Close()
	c := AIConfig{Primary: "codex", Models: map[string]string{}, TextAPI: APIConnection{URL: provider.URL, Model: "test"}, Capabilities: map[string]Capability{}}
	c.Capabilities["text-api"] = Capability{Text: true, Fingerprint: configPrint(c, "text-api")}
	if err := s.writeAIConfig(c); err != nil {
		t.Fatal(err)
	}
	empty := func(path string) bool {
		t.Helper()
		res := request(t, s, "GET", path, nil)
		return res.Code == 200 && strings.TrimSpace(res.Body.String()) == "[]"
	}
	if !empty(path) || request(t, s, "POST", path, nil).Code != 409 || calls.Load() != 0 {
		t.Fatal("ran without insights")
	}
	var levels []readingLevel
	for _, b := range m.Blocks {
		levels = append(levels, readingLevel{BlockID: b.ID, Source: b.Text, levelText: levelText{Topic: "主题", Takeaway: "要点"}})
	}
	save := func() {
		t.Helper()
		if err := s.saveReadingLevels(t.Context(), "doc", "zh", levels); err != nil {
			t.Fatal(err)
		}
	}
	save()
	if !empty(path) || request(t, s, "POST", path, nil).Code != 502 || !empty(path) {
		t.Fatal("saved incomplete map")
	}
	for _, method := range []string{"POST", "GET", "POST"} {
		res := request(t, s, method, path, nil)
		var branches []readingBranch[string]
		if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &branches) != nil || len(branches) != 1 || strings.Join(branches[0].Points[0].Sources, ",") != "p1-b1,p1-b2" {
			t.Fatal(res.Code, res.Body.String())
		}
	}
	if !empty(strings.Replace(path, "zh", "en", 1)) || calls.Load() != 2 {
		t.Fatal("language or cache miss")
	}
	levels[0].Takeaway = "新结论"
	save()
	if !empty(path) {
		t.Fatal("stale map after insight changed")
	}
}

func TestReadingGenerationRechecksInputs(t *testing.T) {
	for _, kind := range []string{"map", "links"} {
		for _, change := range []string{"database", "layout", "revision"} {
			t.Run(kind+"/"+change, func(t *testing.T) {
				s, _, m := translationFixture(t)
				logs, err := diagnostics.New(filepath.Join(s.Store.Root, "logs"), "session", "test-secret")
				if err != nil {
					t.Fatal(err)
				}
				s.SetDiagnostics(logs)
				var levels []readingLevel
				for _, b := range m.Blocks {
					levels = append(levels, readingLevel{BlockID: b.ID, Source: b.Text, Evidence: []string{b.Text}, levelText: levelText{Topic: "Topic", Takeaway: "Finding"}})
				}
				if err := s.saveReadingLevels(t.Context(), "doc", "zh", levels); err != nil {
					t.Fatal(err)
				}
				reply := sampleMap
				if kind == "links" {
					body := `[{"title":"Claims","points":[{"title":"A","sources":["p1-b1"]},{"title":"B","sources":["p1-b2"]}]}]`
					if _, err := s.Store.DB.Exec("INSERT INTO reading_maps VALUES('doc','zh',?,?)", sourceKey(jsonText(orderedInsights(m, levels))), body); err != nil {
						t.Fatal(err)
					}
					reply = "[]"
				}
				provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					var err error
					switch change {
					case "database":
						_, err = s.Store.DB.Exec("ALTER TABLE reading_levels RENAME TO unavailable")
					case "layout":
						err = os.Remove(filepath.Join(s.analysisDir("doc"), "manifest.json"))
					case "revision":
						_, err = s.Store.DB.Exec("DELETE FROM reading_levels")
					}
					if err != nil {
						t.Error(err)
					}
					writeAPIReply(w, reply)
				}))
				defer provider.Close()
				configureReadingProvider(t, s, provider.URL)
				res := request(t, s, "POST", "/api/documents/doc/reading-"+kind+"?lang=zh", nil)
				events := exportedDiagnosticEvents(t, logs, s.Store.Root)["reading_inputs.read_failed"]
				if change == "revision" {
					if res.Code != 409 || !strings.Contains(res.Body.String(), "段落提炼已变更") || len(events) != 0 {
						t.Fatal(res.Code, res.Body.String(), events)
					}
					return
				}
				if res.Code != 500 || strings.Contains(res.Body.String(), "已变更") {
					t.Fatal(res.Code, res.Body.String())
				}
				rid := res.Header().Get("X-NeoRead-Request-ID")
				if len(events) != 1 || rid == "" || events[0]["requestId"] != rid || events[0]["errorCode"] != "read" || events[0]["reasonCode"] != change+"_unavailable" {
					t.Fatal(events)
				}
				for _, private := range []string{"no such table", s.Store.Root, m.Blocks[0].Text} {
					if strings.Contains(jsonText(events)+res.Body.String(), private) {
						t.Fatal("leaked input or storage details")
					}
				}
			})
		}
	}
}
