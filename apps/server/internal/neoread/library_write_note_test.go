package neoread

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestLibraryWriteNoteAppendReplace(t *testing.T) {
	s := textFixture(t)
	ctx := t.Context()
	chat := &chatInput{server: s}
	write := func(action, body, revision string) error {
		t.Helper()
		raw := json.RawMessage(jsonText(map[string]string{"document": "doc", "action": action, "body": body, "expectedRevision": revision}))
		_, err := chat.libraryWriteNote(ctx, raw, &libraryToolReport{})
		return err
	}
	read := func(want string) string {
		t.Helper()
		result, err := chat.libraryNote(ctx, json.RawMessage(`{"document":"doc"}`), &libraryToolReport{})
		if err != nil {
			t.Fatal(err)
		}
		note := result.(map[string]any)
		revision, _ := note["revision"].(string)
		if note["body"] != want || revision == "" {
			t.Fatalf("unexpected paper note: %v", note)
		}
		return revision
	}
	const original = "# Reading  \nfirst paragraph  "
	if err := write("append", original, ""); err != nil {
		t.Fatal(err)
	}
	old := read(original)
	if err := write("append", "另一个段落", ""); err != nil {
		t.Fatal(err)
	}
	if err := write("replace", "stale edit", old); err == nil {
		t.Fatal("stale revision accepted")
	}
	current := read(original + "\n\n另一个段落")
	if err := write("replace", "修订后的正文", current); err != nil {
		t.Fatal(err)
	}
	read("修订后的正文")
}

func TestLibraryWriteNoteProtectsExistingContent(t *testing.T) {
	s := textFixture(t)
	ctx := t.Context()
	chat := &chatInput{server: s, DocumentID: "doc"}
	write := func(raw string) error {
		t.Helper()
		_, err := chat.libraryWriteNote(ctx, json.RawMessage(raw), &libraryToolReport{})
		return err
	}
	body := strings.Repeat("文", 100000)
	if err := write(jsonText(map[string]string{"document": "doc", "action": "append", "body": body})); err != nil {
		t.Fatal(err)
	}
	for _, raw := range []string{
		`{"document":"doc","action":"append","body":"overflow"}`,
		`{"document":"doc","action":"replace","body":"no revision"}`,
		`{"document":"doc","action":"replace","body":"  ","expectedRevision":"` + libraryNoteRevision("doc", body) + `"}`,
		`{"document":"doc","action":"replace","body":"wrong document","expectedRevision":"` + libraryNoteRevision("other", body) + `"}`,
	} {
		if err := write(raw); err == nil {
			t.Fatalf("accepted unsafe edit: %s", raw)
		}
	}
	note, err := s.Store.readDocumentNote(ctx, "doc")
	if err != nil || note.Body != body {
		t.Fatalf("original note not preserved: %v", err)
	}
}
