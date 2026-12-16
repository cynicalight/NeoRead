package neoread

import (
	"strings"
	"testing"
)

// Figure confidence was once a user setting; saving settings drops the old
// values instead of keeping or rejecting them.
func TestSettingsDropRetiredFigureConfidence(t *testing.T) {
	s := testServer(t)
	s.Token = "test-secret"
	if w := request(t, s, "PUT", "/api/settings", strings.NewReader(`{"layoutPanelConfidence":0.35,"figurePanelConfidence":0.1,"appearance":"dark"}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	var stored string
	if err := s.Store.DB.QueryRow("SELECT value FROM settings WHERE key='neoread'").Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored != `{"appearance":"dark"}` {
		t.Fatalf("retired keys kept: %s", stored)
	}
}
