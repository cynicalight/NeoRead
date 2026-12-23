package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// os/exec reads stdin after starting the process. Cancel at that boundary
// to exercise a killed extractor rather than rejecting the tool at admission.
type cancelPDFInput struct{ cancel context.CancelFunc }

func (r cancelPDFInput) Read([]byte) (int, error) {
	r.cancel()
	return 0, io.EOF
}

func TestWorkspaceAttachmentPDFDiagnostics(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Fatal(err)
	}
	folder := filepath.Join(t.TempDir(), "PRIVATE_FOLDER")
	if err := os.Mkdir(folder, 0700); err != nil {
		t.Fatal(err)
	}
	extractor := filepath.Join(folder, "agent-pdf.mjs")
	const script = `
let body = "";
for await (const chunk of process.stdin) body += chunk;
process.stderr.write("PRIVATE_STDERR " + body);
if (body.includes("success")) process.stdout.write("PRIVATE_OUTPUT");
else if (body.includes("parse_failed")) process.exitCode = 1;
else if (!body.includes("no_text")) setInterval(() => {}, 1000);
`
	if err := os.WriteFile(extractor, []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_NODE", node)
	t.Setenv("NEOREAD_AGENT_PDF", extractor)
	for _, tc := range []struct{ status, reason, message string }{
		{"success", "", "PRIVATE_OUTPUT"},
		{"failed", "start_failed", "无法启动"},
		{"failed", "parse_failed", "无法提取"},
		{"failed", "no_text", "OCR"},
		{"failed", "timeout", "超时"},
		{"cancelled", "cancelled", ""},
	} {
		t.Run(tc.status+"/"+tc.reason, func(t *testing.T) {
			s := textFixture(t)
			data := "%PDF-1.7 PRIVATE_CONTENT " + tc.status + " " + tc.reason
			item := addedAttachment(t, s, "doc", "PRIVATE_NAME.pdf", []byte(data))
			logs, ctx := libraryToolTestLogs(t, s)
			chat := &chatInput{server: s, SessionID: "reader", DocumentID: "doc", piRunID: "pdf-run"}
			switch tc.reason {
			case "cancelled":
				child, cancel := context.WithCancel(ctx)
				defer cancel()
				if _, err := s.extractAttachmentPDF(child, chat.piRunID, cancelPDFInput{cancel}); !errors.Is(err, context.Canceled) {
					t.Fatalf("expected cancellation, got %v", err)
				}
			case "timeout":
				child, cancel := context.WithTimeout(ctx, 100*time.Millisecond)
				defer cancel()
				if _, err := s.extractAttachmentPDF(child, chat.piRunID, strings.NewReader(data)); err == nil || !strings.Contains(err.Error(), tc.message) {
					t.Fatalf("expected timeout, got %v", err)
				}
			default:
				if tc.reason == "start_failed" {
					t.Setenv("NEOREAD_NODE", filepath.Join(folder, "PRIVATE_MISSING_NODE"))
				}
				args := json.RawMessage(jsonText(map[string]string{"documentId": "doc", "attachmentId": item.ID}))
				content, err := chat.callScopedWorkspaceTool(ctx, nil, false, "workspace_read", args, "pdf-call")
				if err != nil || !strings.Contains(jsonText(content), tc.message) {
					t.Fatalf("unexpected tool result for %s: %v", tc.reason, err)
				}
			}
			events := libraryToolExportedEvents(t, logs, s.Store.Root, "PRIVATE_", s.Store.Root, "agent-pdf.mjs", node, item.ID)
			if len(events) != 2 || events[0]["event"] != "chat.attachment_pdf.start" || events[1]["event"] != "chat.attachment_pdf.finish" {
				t.Fatalf("expected one start and one finish: %+v", events)
			}
			for _, event := range events {
				if event["requestId"] != "chat-request" || event["runId"] != chat.piRunID || event["taskId"] == nil || event["taskId"] == "" || event["taskId"] != events[0]["taskId"] {
					t.Fatalf("uncorrelated PDF event: %+v", event)
				}
			}
			finish := events[1]
			if ms, ok := finish["durationMs"].(float64); !ok || ms < 0 || finish["status"] != tc.status || finish["reasonCode"] != tc.reason {
				t.Fatalf("unclassified PDF result: %+v", finish)
			}
		})
	}
}
