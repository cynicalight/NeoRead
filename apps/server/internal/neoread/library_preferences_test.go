package neoread

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestLibraryPreferencesRejectStaleWritesAfterTagRename(t *testing.T) {
	s := testServer(t)
	const path = "/api/preferences/library"
	const header = "X-NeoRead-Library-Revision"
	write := func(method, url, body, revision string, status int) string {
		t.Helper()
		r := httptest.NewRequest(method, "http://127.0.0.1:17840"+url, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer test-secret")
		r.Header.Set(header, revision)
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		if w.Code != status {
			t.Errorf("%s %s: got %d, want %d: %s", method, url, w.Code, status, w.Body.String())
		}
		return w.Header().Get(header)
	}
	const rules = `{"papers":{"smartCategories":[{"id":"s","tags":["Draft","Keep"]}]}}`
	initial := request(t, s, "GET", path, nil).Header().Get(header)
	saved := write("PUT", path, rules, initial, 200)
	old := request(t, s, "GET", path, nil).Header().Get(header)
	if w := request(t, s, "POST", "/api/libraries/papers/tags", strings.NewReader(`{"from":"Draft","to":"Final","expectedDocumentIds":[]}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	write("PUT", path, strings.Replace(rules, `"papers":{`, `"papers":{"sort":"title",`, 1), old, 409)
	write("POST", "/api/libraries/papers/folders", `{"from":"A","to":"B","preferences":{"smartCategories":[]}}`, old, 409)
	latest := request(t, s, "GET", path, nil)
	if !strings.Contains(latest.Body.String(), `["Final","Keep"]`) {
		t.Errorf("rules after stale save: %s", latest.Body.String())
	}
	if initial == "" || initial == old || saved != old || old == latest.Header().Get(header) {
		t.Error("missing or stale revision")
	}
	next := write("POST", "/api/libraries/papers/folders", `{"from":"A","to":"B","preferences":{"categories":["B"]}}`, latest.Header().Get(header), 200)
	if next == "" || next != request(t, s, "GET", path, nil).Header().Get(header) {
		t.Error("wrong revision after folder change")
	}
	next = write("PUT", path, rules, next, 200)
	next = write("PUT", path, `{"papers":{"smartCategories":[],"autoLookup":false}}`, next, 200)
	write("PUT", path, `{}`, next, 200)
	if w := request(t, s, "PUT", path, strings.NewReader(rules)); w.Code != 200 {
		t.Fatal("legacy save failed", w.Body.String())
	}
}
