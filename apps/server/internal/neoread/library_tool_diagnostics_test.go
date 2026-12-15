package neoread

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"neoread.local/server/internal/diagnostics"
)

func libraryToolTestLogs(t *testing.T, s *Server) (*diagnostics.Store, context.Context) {
	t.Helper()
	logs, err := diagnostics.New(t.TempDir(), "diagnostic-session")
	if err != nil {
		t.Fatal(err)
	}
	s.SetDiagnostics(logs)
	return logs, context.WithValue(t.Context(), diagnosticRequestKey{}, "chat-request")
}

func libraryToolExportedEvents(t *testing.T, logs *diagnostics.Store, root string, private ...string) []map[string]any {
	t.Helper()
	files, err := filepath.Glob(filepath.Join(logs.Dir, "*.jsonl"))
	if err != nil || len(files) == 0 {
		t.Fatalf("tool logs unavailable: %v", err)
	}
	for _, path := range files {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		for _, value := range private {
			if bytes.Contains(raw, []byte(value)) {
				t.Fatal("sensitive data found in stored diagnostics")
			}
		}
	}
	var output bytes.Buffer
	if err := logs.Export(&output, root, nil, nil); err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(output.Bytes()), int64(output.Len()))
	if err != nil {
		t.Fatal(err)
	}
	var events []map[string]any
	for _, f := range z.File {
		if !strings.HasSuffix(f.Name, ".jsonl") {
			continue
		}
		entry, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		b, err := io.ReadAll(entry)
		entry.Close()
		if err != nil {
			t.Fatal(err)
		}
		for _, value := range private {
			if bytes.Contains(b, []byte(value)) {
				t.Fatal("sensitive data found in exported diagnostics")
			}
		}
		for _, line := range bytes.Split(bytes.TrimSpace(b), []byte("\n")) {
			events = append(events, decodeBody[map[string]any](t, line))
		}
	}
	return events
}

func TestLibraryImportReportsEachFailureBoundary(t *testing.T) {
	s := testServer(t)
	logs, ctx := libraryToolTestLogs(t, s)
	dir := t.TempDir()
	chat := &chatInput{server: s, piRunID: "chat-run", WorkDirectory: dir, WorkPermission: workFullAccess}
	write := func(name string, body []byte) string {
		t.Helper()
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, body, 0600); err != nil {
			t.Fatal(err)
		}
		return p
	}
	samplePDF := sample(t, "reading-notes.pdf")
	blocked := append(bytes.Clone(samplePDF), []byte("\n% save failure")...)
	blockedHash := sha256.Sum256(blocked)
	dest := s.Store.File(Document{ID: fmt.Sprintf("%x", blockedHash[:16]), Type: "pdf"})
	if err := os.Mkdir(dest, 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.DB.Exec(`CREATE TRIGGER reject_chat_import BEFORE INSERT ON documents
		WHEN NEW.title = 'PRIVATE_DATABASE_FILENAME' BEGIN
			SELECT RAISE(ABORT, 'PRIVATE_SQL_FAILURE_BODY');
		END`); err != nil {
		t.Fatal(err)
	}
	batch := libraryImportRequest{Paths: []string{
		filepath.Join(dir, "PRIVATE_MISSING_FILENAME.pdf"),
		write("PRIVATE_INVALID_FILENAME.pdf", []byte("PRIVATE_PDF_CONTENT")),
		write("PRIVATE_ORIGINAL_FILENAME.pdf", blocked),
		write("PRIVATE_DATABASE_FILENAME.pdf", append(bytes.Clone(samplePDF), []byte("\n% database failure")...)),
		write("PRIVATE_OK_FILENAME.pdf", samplePDF),
	}}
	raw, err := chat.callLibraryTool(ctx, "library_import", json.RawMessage(jsonText(batch)), "trace")
	if err != nil {
		t.Fatal(err)
	}
	parsed := decodeBody[libraryImportResult](t, raw)
	if len(parsed.Items) != 5 || parsed.Failed != 4 || parsed.Items[4].Status != "imported" || strings.Contains(string(raw), dir) {
		t.Fatalf("unexpected import result: %s", raw)
	}
	want := []struct{ phase, reason string }{
		{"open_source", "file_not_found"}, {"validate", "invalid_pdf"},
		{"save_original", "original_rename_failed"}, {"persist", "document_insert_failed"},
		{"persist", ""},
	}
	events := libraryToolExportedEvents(t, logs, s.Store.Root, dir, "PRIVATE_", "reject_chat_import")
	var taskID any
	for _, event := range events {
		if event["event"] == "chat.library_tool.start" {
			taskID = event["taskId"]
		}
	}
	if taskID == nil || taskID == "" {
		t.Fatal("tool start did not record an operation ID")
	}
	finished := 0
	for _, event := range events {
		if strings.HasPrefix(fmt.Sprint(event["event"]), "chat.library_") &&
			(event["taskId"] != taskID || event["runId"] != "chat-run" || event["requestId"] != "chat-request") {
			t.Fatalf("uncorrelated import event: %+v", event)
		}
		if event["event"] != "chat.library_import.file.finish" {
			continue
		}
		expected := want[finished]
		if event["fileIndex"] != float64(finished+1) || event["phase"] != expected.phase || event["reasonCode"] != expected.reason ||
			parsed.Items[finished].ErrorCode != expected.reason {
			t.Fatalf("wrong reason at file %d: %+v", finished+1, event)
		}
		finished++
	}
	if finished != len(want) || len(chat.Tools) != 1 || !strings.Contains(chat.Tools[0].Detail, "失败 4 个") {
		t.Fatalf("missing file outcomes or useful activity: %d %+v", finished, chat.Tools)
	}
}

func TestLibraryToolsReturnClassifiedErrors(t *testing.T) {
	for _, tc := range []struct {
		tool, args, sql, phase, reason string
	}{
		{"library_status", "{}", "UPDATE documents SET metadata='PRIVATE_INVALID_JSON'", "load_documents", "library_status_read_failed"},
		{"library_list", `{"query":"PRIVATE_QUERY","folder":"PRIVATE_FOLDER"}`, "UPDATE documents SET metadata='PRIVATE_INVALID_JSON'", "load_documents", "library_list_read_failed"},
		{"library_show", "{}", "UPDATE documents SET metadata='PRIVATE_INVALID_JSON'", "resolve_document", "document_lookup_failed"},
		{"library_search", `{"query":"PRIVATE_QUERY"}`, "UPDATE documents SET metadata='PRIVATE_INVALID_JSON'", "load_documents", "search_scope_read_failed"},
		{"library_read", `{"side":"both"}`, "ALTER TABLE translations RENAME TO unavailable_translations", "read_translation", "translation_read_failed"},
		{"library_annotations", "{}", `INSERT INTO annotations VALUES('bad','doc','{"kind":"note","note":42,"quote":"PRIVATE_ANNOTATION"}')`, "decode_annotations", "annotation_record_invalid"},
		{"library_note", "{}", "ALTER TABLE document_notes RENAME TO unavailable_notes", "read_note", "paper_note_read_failed"},
		{"library_import", "{}", "", "validate_arguments", "invalid_import_arguments"},
		{"library_import", `{"paths":["relative.pdf"]}`, "", "validate_arguments", "invalid_import_path"},
	} {
		t.Run(tc.tool, func(t *testing.T) {
			s := textFixture(t)
			logs, ctx := libraryToolTestLogs(t, s)
			chat := &chatInput{server: s, piRunID: "chat-run", DocumentID: "doc", WorkDirectory: t.TempDir(), WorkPermission: workFullAccess}
			if tc.sql != "" {
				if _, err := s.Store.DB.Exec(tc.sql); err != nil {
					t.Fatal(err)
				}
			}
			raw, err := chat.callLibraryTool(ctx, tc.tool, json.RawMessage(tc.args), "trace")
			if err != nil {
				t.Fatal(err)
			}
			failure := decodeBody[libraryToolError](t, raw)
			if failure.Reason != tc.reason || failure.Phase != tc.phase || failure.Message == "" ||
				len(chat.Tools) != 1 || chat.Tools[0].Detail != failure.Message || chat.Tools[0].Status != "failed" {
				t.Fatalf("failure details disagree: %s %+v", raw, chat.Tools)
			}
			events := libraryToolExportedEvents(t, logs, s.Store.Root, "PRIVATE_", "unavailable_")
			if len(events) != 2 || events[0]["event"] != "chat.library_tool.start" || events[1]["event"] != "chat.library_tool.finish" ||
				events[0]["taskId"] != events[1]["taskId"] || events[1]["phase"] != tc.phase || events[1]["reasonCode"] != tc.reason {
				t.Fatalf("missing classified diagnostic: %+v", events)
			}
		})
	}
}

func TestLibrarySearchReportsUnreadableDocumentsAndKeepsMatches(t *testing.T) {
	s := textFixture(t)
	const badID = "bad"
	if _, err := s.Store.DB.Exec("INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library) VALUES(?,'pdf','PRIVATE_TITLE','',1,?,?,'papers')", badID, now(), now()); err != nil {
		t.Fatal(err)
	}
	badDir := s.analysisDir(badID)
	if err := os.MkdirAll(badDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(badDir, "manifest.json"), []byte("PRIVATE_LAYOUT"), 0600); err != nil {
		t.Fatal(err)
	}
	logs, ctx := libraryToolTestLogs(t, s)
	chat := &chatInput{server: s, piRunID: "chat-run"}
	raw, err := chat.callLibraryTool(ctx, "library_search", json.RawMessage(`{"query":"transactions"}`), "trace")
	if err != nil {
		t.Fatal(err)
	}
	result := decodeBody[struct {
		Items    []searchHit
		Coverage librarySearchCoverage
		Warning  string
	}](t, raw)
	if len(result.Items) != 1 || result.Coverage.Failed != 1 || result.Coverage.Reasons["pdf_layout_invalid"] != 1 || result.Warning == "" {
		t.Fatalf("search lost matches or coverage: %s", raw)
	}
	events := libraryToolExportedEvents(t, logs, s.Store.Root, "PRIVATE_", "transactions")
	if len(events) != 2 || events[1]["status"] != "partial" || events[1]["reasonCode"] != "partial_search" {
		t.Fatalf("partial search was not recorded: %+v", events)
	}
}

func TestLibraryToolCancellationRecordsTerminalOutcome(t *testing.T) {
	s := testServer(t)
	logs, root := libraryToolTestLogs(t, s)
	ctx, cancel := context.WithCancel(root)
	cancel()
	chat := &chatInput{server: s, piRunID: "chat-run"}
	if _, err := chat.callLibraryTool(ctx, "library_status", json.RawMessage("{}"), "trace"); err != context.Canceled {
		t.Fatalf("unexpected cancel error: %v", err)
	}
	events := libraryToolExportedEvents(t, logs, s.Store.Root)
	if len(events) != 2 || events[1]["status"] != "cancelled" || events[1]["phase"] != "cancel" || chat.Tools[0].Status != "cancelled" {
		t.Fatalf("missing cancellation outcome: %+v %+v", events, chat.Tools)
	}
}

func TestCancelledDocumentImportReturnsValidHTTPStatus(t *testing.T) {
	s := testServer(t)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, status, err := s.importFile(ctx, "", "unused.pdf", "papers", false); status != http.StatusRequestTimeout || err != context.Canceled {
		t.Fatalf("cancelled import returned status %d and error %v", status, err)
	}
}
