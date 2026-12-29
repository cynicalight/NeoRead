package neoread

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestOtherWindowPreservesOriginalImagePreferences(t *testing.T) {
	s := testServer(t)
	for _, invalid := range []string{`{"formulaOriginal":null}`, `{"tableOriginal":0}`} {
		if w := request(t, s, "PUT", "/api/settings", strings.NewReader(invalid)); w.Code != 400 {
			t.Fatalf("accepted %s", invalid)
		}
	}
	for _, step := range []struct {
		body           string
		formula, table bool
	}{
		{`{"zoom":1}`, true, true},
		{`{"formulaOriginal":false}`, false, true},
		{`{"zoom":2}`, false, true},
		{`{"tableOriginal":false}`, false, false},
		{`{"formulaOriginal":true}`, true, false},
		{`{"tableOriginal":true}`, true, true},
	} {
		w := request(t, s, "PUT", "/api/settings", strings.NewReader(step.body))
		got := s.conversionSettings()
		if w.Code != 200 || got.FormulaOriginal != step.formula || got.TableOriginal != step.table {
			t.Fatalf("%s: %d %s, conversion settings %+v", step.body, w.Code, w.Body.String(), got)
		}
	}
}

func TestReaderLayoutSettingsSurviveReopen(t *testing.T) {
	s := testServer(t)
	settings := `{"zoom":1.4,"readerLayout":{"navigationWidth":21,"assistantWidth":32,"navigationOpen":false,"assistantOpen":true,"sourceWidth":63,"swapped":true}}`
	w := request(t, s, "PUT", "/api/settings", strings.NewReader(settings))
	if w.Code != 200 {
		t.Fatalf("save: %d %s", w.Code, w.Body.String())
	}
	s.Close()
	if err := s.Store.DB.Close(); err != nil {
		t.Fatal(err)
	}
	store, err := OpenStore(s.Store.Root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.DB.Close() })
	reopened := NewServer(store, "test-secret", "")
	t.Cleanup(reopened.Close)
	w = request(t, reopened, "GET", "/api/settings", nil)
	if w.Code != 200 {
		t.Fatalf("reload: %d %s", w.Code, w.Body.String())
	}
	var got, want map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(settings), &want); err != nil {
		t.Fatal(err)
	}
	actual, _ := json.Marshal(got)
	expected, _ := json.Marshal(want)
	if string(actual) != string(expected) {
		t.Fatalf("settings changed after reopening: %s", actual)
	}
}
