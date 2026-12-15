package neoread

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

const sampleMap = `[{"title":"效率","points":[{"title":"代价","summary":"训练代价下降","sources":[2,1]}]}]`

func TestReadingMapRequiresPartition(t *testing.T) {
	levels := []readingLevel{{BlockID: "one", Source: "private text", Evidence: []string{"private quote"}, levelText: levelText{Topic: "cost", Reason: "private explanation"}}, {BlockID: "two"}}
	if prompt := mapPrompt("en", levels); strings.Contains(prompt, "private") || !strings.Contains(prompt, "cost") || !strings.Contains(prompt, "English") {
		t.Fatal("unexpected model input")
	}
	branches, err := parseReadingMap(sampleMap, levels)
	if err != nil || strings.Join(branches[0].Points[0].Sources, ",") != "one,two" {
		t.Fatal(branches, err)
	}
	for _, invalid := range []string{"[]", "[1]", "[2,1,2]", "[0,1]", "[1,3]", `["one","two"]`, `[1]},{"title":"其他","summary":"摘要","sources":[1,2]`} {
		if _, err := parseReadingMap(strings.Replace(sampleMap, "[2,1]", invalid, 1), levels); err == nil {
			t.Fatal(invalid)
		}
	}
	for _, invalid := range []string{"[]", "null", "{}", strings.Replace(sampleMap, "代价", " ", 1), strings.Replace(sampleMap, "效率", strings.Repeat("a", 81), 1)} {
		if _, err := parseReadingMap(invalid, levels); err == nil {
			t.Fatal(invalid)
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
