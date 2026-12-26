package neoread

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestReadingLinksAnchorScope(t *testing.T) {
	levels := []readingLevel{
		{BlockID: "private-a", Source: "Hide this. First. Second.", Evidence: []string{"Invented.", "First.", "Second."}},
		{BlockID: "private-b", Source: "Third.", Evidence: []string{"Third."}},
	}
	branches := []readingBranch[string]{{Title: "Group", Points: []readingPoint[string]{
		{Title: "one", Summary: "private summary", Sources: []string{"private-a"}},
		{Title: "two", Sources: []string{"private-b"}},
	}}}
	prompt, sources := linkPrompt("en", branches, levels)
	if len(sources) != 3 || strings.Contains(prompt, "Invented.") || strings.Contains(prompt, "private") || strings.Contains(prompt, "Hide this.") || !strings.Contains(prompt, "English") {
		t.Fatal("invalid excerpts")
	}
	raw := `[{"from":2,"to":3,"kind":"limit","reason":"Limit"},{"from":3,"to":1,"kind":"support","reason":"Repeat"},{"from":2,"to":1,"kind":"support","reason":"Self"}]`
	links, err := parseReadingLinks(raw, sources)
	if err != nil || len(links) != 1 || links[0].From != (evidenceAnchor{"private-a", 2}) || links[0].To != (evidenceAnchor{"private-b", 0}) || links[0].Kind != "limit" {
		t.Fatal(links, err)
	}
	for _, invalid := range []string{"null", "{}", `[{"from":0,"to":1,"kind":"support","reason":"x"}]`, `[{"from":1,"to":4,"kind":"support","reason":"x"}]`, `[{"from":1,"to":2,"kind":"limit","reason":"x"}]`, `[{"from":1,"to":3,"kind":"other","reason":"x"}]`, `[{"from":1,"to":3,"kind":"support","reason":" "}]`} {
		if _, err := parseReadingLinks(invalid, sources); err == nil {
			t.Fatal("invalid link accepted")
		}
	}
	if empty, err := parseReadingLinks("[]", sources); err != nil || empty == nil || len(empty) != 0 {
		t.Fatal("no evidence must be distinct from not yet generated")
	}
	if prompt, _ := linkPrompt("en", branches, levels[:1]); prompt != "" {
		t.Fatal("can't link a single point")
	}
}

func TestReadingLinksCoverLargerMaps(t *testing.T) {
	var levels []readingLevel
	var points []readingPoint[string]
	var rows []readingLink[int]
	for i := 1; i <= 27; i++ {
		id := jsonText(i)
		levels = append(levels, readingLevel{BlockID: id, Source: "Text.", Evidence: []string{"Text."}})
		points = append(points, readingPoint[string]{Title: id, Sources: []string{id}})
		if i > 1 {
			rows = append(rows, readingLink[int]{i - 1, i, "extend", "Detail"})
		}
	}
	prompt, sources := linkPrompt("zh", []readingBranch[string]{{Title: "Topic", Points: points}}, levels)
	if !strings.Contains(prompt, `"point":27`) {
		t.Fatal("missing distinct point identifiers")
	}
	if links, err := parseReadingLinks(jsonText(rows), sources); err != nil || len(links) != len(rows) {
		t.Fatal("discarded valid pairs on a large map", err)
	}
	if _, err := parseReadingLinks(jsonText(append(rows, rows...)), sources); err == nil {
		t.Fatal("unbounded candidate list")
	}
}

func TestReviewCannotInventOrRepeatPairs(t *testing.T) {
	a, b := evidenceAnchor{"p1", 0}, evidenceAnchor{"p2", 0}
	input := []readingLink[evidenceAnchor]{{a, b, "support", "model speculation"}, {a, b, "extend", "unverified"}}
	prompt := reviewLinkPrompt("zh", input, []readingLevel{{BlockID: a.BlockID, Evidence: []string{"One."}}, {BlockID: b.BlockID, Evidence: []string{"Two."}}})
	if strings.Contains(prompt, "speculation") || strings.Contains(prompt, "unverified") || !strings.Contains(prompt, "One.") || !strings.Contains(prompt, "Two.") {
		t.Fatal("excerpts must be reviewed independently")
	}
	row := `{"id":1,"kind":"extend","reverse":true,"reason":"mechanism"}`
	links, err := reviewedLinks("["+row+"]", input)
	if err != nil || len(links) != 1 || links[0].From != b || links[0].To != a || links[0].Reason != "mechanism" {
		t.Fatal(links, err)
	}
	for _, raw := range []string{"null", "[" + row + "," + row + "]", "[" + strings.Replace(row, "1", "3", 1) + "]", "[" + strings.Replace(row, "true", "null", 1) + "]", "[" + strings.Replace(row, "extend", "unknown", 1) + "]"} {
		if _, err := reviewedLinks(raw, input); err == nil {
			t.Fatal("invalid review")
		}
	}
}

func TestReadingLinksCacheTracksMapAndExcerpts(t *testing.T) {
	s, _, m := translationFixture(t)
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch calls.Add(1) {
		case 1:
			writeAPIReply(w, `[{"title":"Claims","points":[{"title":"A","summary":"A","sources":[1]},{"title":"B","summary":"B","sources":[2]}]}]`)
		case 2:
			writeAPIReply(w, `[{"from":1,"to":9,"kind":"support","reason":"unverified"}]`)
		case 3:
			writeAPIReply(w, `[{"from":2,"to":1,"kind":"support","reason":"a test"}]`)
		default:
			writeAPIReply(w, `[{"id":1,"kind":"limit","reverse":false,"reason":"reviewed"}]`)
		}
	}))
	defer provider.Close()
	c := AIConfig{Primary: "codex", Models: map[string]string{}, TextAPI: APIConnection{URL: provider.URL, Model: "test"}, Capabilities: map[string]Capability{}}
	c.Capabilities["text-api"] = Capability{Text: true, Fingerprint: configPrint(c, "text-api")}
	if err := s.writeAIConfig(c); err != nil {
		t.Fatal(err)
	}
	var levels []readingLevel
	for _, b := range m.Blocks {
		levels = append(levels, readingLevel{BlockID: b.ID, Source: b.Text, Evidence: []string{b.Text}, levelText: levelText{Topic: "Title", Takeaway: "Finding"}})
	}
	save := func() {
		t.Helper()
		if err := s.saveReadingLevels(t.Context(), "doc", "zh", levels); err != nil {
			t.Fatal(err)
		}
	}
	save()
	path := "/api/documents/doc/reading-links?lang=zh"
	check := func(method, uri string, status int) string {
		t.Helper()
		res := request(t, s, method, uri, nil)
		if res.Code != status {
			t.Fatalf("expected %d, got %d: %s", status, res.Code, res.Body.String())
		}
		return strings.TrimSpace(res.Body.String())
	}
	check("POST", path, 409)
	check("POST", strings.Replace(path, "links", "map", 1), 200)
	if check("GET", path, 200) != "null" || calls.Load() != 1 {
		t.Fatal("unexpected generation")
	}
	check("POST", path, 502)
	if check("GET", path, 200) != "null" {
		t.Fatal("cached invalid links")
	}
	for _, method := range []string{"POST", "GET", "POST"} {
		var rows []readingLink[evidenceAnchor]
		if json.Unmarshal([]byte(check(method, path, 200)), &rows) != nil || len(rows) != 1 || rows[0].From.BlockID != "p1-b2" || rows[0].To.BlockID != "p1-b1" || rows[0].Kind != "limit" || calls.Load() != 4 {
			t.Fatal("wrong anchors or regenerating cached links")
		}
	}
	check("GET", strings.Replace(path, "zh", "en", 1), 409)
	if _, err := s.Store.DB.Exec("UPDATE reading_maps SET body=replace(body,'Claims','Updated') WHERE document_id='doc'"); err != nil {
		t.Fatal(err)
	}
	if check("GET", path, 200) != "null" {
		t.Fatal("stale result after map changed")
	}
	levels[0].Evidence = []string{"First sentence."}
	save()
	check("GET", path, 409)
}
