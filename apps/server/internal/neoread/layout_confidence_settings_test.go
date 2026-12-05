package neoread

import (
	"strings"
	"testing"
)

// A confidence saved by an earlier release (under layoutPanelConfidence) no
// longer applies: parsing uses the 0.25 default until the user picks a new
// value, and the next save drops the old key.
func TestFigurePanelConfidenceResetsSavedLegacyValue(t *testing.T) {
	s := testServer(t)
	s.Token = "test-secret"
	if _, err := s.Store.DB.Exec(`INSERT INTO settings VALUES('neoread','{"layoutPanelConfidence":0.35}') ON CONFLICT(key) DO UPDATE SET value=excluded.value`); err != nil {
		t.Fatal(err)
	}
	if got := s.layoutPanelConfidence(); got != 0.25 {
		t.Fatalf("legacy value applied: %v", got)
	}
	if w := request(t, s, "PUT", "/api/settings", strings.NewReader(`{"layoutPanelConfidence":0.35,"appearance":"dark"}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	var stored string
	if err := s.Store.DB.QueryRow("SELECT value FROM settings WHERE key='neoread'").Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored != `{"appearance":"dark"}` {
		t.Fatalf("legacy key kept: %s", stored)
	}
	if w := request(t, s, "PUT", "/api/settings", strings.NewReader(`{"figurePanelConfidence":0.3}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if got := s.layoutPanelConfidence(); got != 0.3 {
		t.Fatalf("new value ignored: %v", got)
	}
	if w := request(t, s, "PUT", "/api/settings", strings.NewReader(`{"figurePanelConfidence":0.1}`)); w.Code != 400 {
		t.Fatalf("accepted out-of-range value: %d", w.Code)
	}
}
