package neoread

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"

	"neoread.local/server/internal/diagnostics"
)

// Run the real registry dispatch while SQLite rejects every write. Check that
// the wire event and conversation snapshot agree before saving.
func previewProposal(t *testing.T, resources agentToolContext, tool, args string) ActionProposal {
	t.Helper()
	s := resources.chat.server
	userDataExec(t, s, "PRAGMA query_only=ON")
	var events []ActionProposal
	resources.chat.proposalEvent = func(p ActionProposal) error { events = append(events, p); return nil }
	defer func() { resources.chat.proposalEvent = nil; userDataExec(t, s, "PRAGMA query_only=OFF") }()
	var result struct {
		Proposal  ActionProposal
		Error     string
		Untrusted bool
	}
	raw, err := chatTools.dispatch(t.Context(), resources, tool, json.RawMessage(args))
	if err != nil || json.Unmarshal(raw, &result) != nil || result.Error != "" || !result.Untrusted || result.Proposal.Status != proposalPending || len(events) != 1 {
		t.Fatalf("%s: %v, %s", tool, err, raw)
	}
	snapshot := resources.chat.proposalSnapshot()
	p := events[0]
	if !p.valid() || !reflect.DeepEqual(p, snapshot[len(snapshot)-1]) || result.Proposal.ID != p.ID || len(result.Proposal.Items) != len(p.Items) {
		t.Fatal("tool confirmation differs from the saved or streamed proposal")
	}
	for i, item := range p.Items {
		confirmation := result.Proposal.Items[i]
		if item.ID != confirmation.ID || item.Summary != confirmation.Summary || (p.Kind == proposalPaperEdits && (string(item.Before) != string(confirmation.Before) || string(item.After) != string(confirmation.After))) {
			t.Fatal("model received the wrong confirmation")
		}
		if item.Status != proposalItemPending || item.Summary == "" || len(item.Before) == 0 || len(item.After) == 0 {
			t.Fatal("incomplete preview", item)
		}
	}
	return p
}

func savePreview(t *testing.T, s *Server, p ActionProposal) string {
	t.Helper()
	chat := &chatInput{DocumentID: "doc", proposals: []ActionProposal{p}}
	if err := s.Store.saveChatAnswer(t.Context(), chat, "Assistant answer", ""); err != nil {
		t.Fatal(err)
	}
	var owner string
	if err := s.Store.DB.QueryRow("SELECT message_id FROM chat_proposals WHERE id=? AND document_id='doc'", p.ID).Scan(&owner); err != nil {
		t.Fatal(err)
	}
	return owner
}

func confirmPreview(t *testing.T, s *Server, p ActionProposal, action, body string, code int) applyProposalResult {
	t.Helper()
	out := request(t, s, "POST", "/api/chat/proposals/"+p.ID+"/"+action, strings.NewReader(body))
	if out.Code != code {
		t.Fatalf("%s: %d %s", action, out.Code, out.Body.String())
	}
	var result applyProposalResult
	if code == 200 {
		if err := json.Unmarshal(out.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		if result.Proposal.ID != p.ID {
			t.Fatal("unexpected proposal", out.Body.String())
		}
		var transcript string
		if err := s.Store.DB.QueryRow("SELECT j.value FROM messages m,json_each(m.body,'$.proposals') j WHERE j.value->>'$.id'=?", p.ID).Scan(&transcript); err != nil {
			t.Fatal(err)
		}
		var saved ActionProposal
		if json.Unmarshal([]byte(transcript), &saved) != nil || !reflect.DeepEqual(saved, result.Proposal) {
			t.Fatal("confirmation not persisted")
		}
	}
	return result
}

func TestProposalPaperEditsReadOnlyThenApply(t *testing.T) {
	s, r := userDataFixture(t)
	userDataExec(t, s, `UPDATE documents SET tags='["Old"]',folders='["Old/Topic"]',metadata='{"venue":"Keep"}' WHERE id='doc'`)
	userDataExec(t, s, "INSERT INTO document_relations VALUES('a','doc','')")
	p := previewProposal(t, r, "propose_paper_edits", `{"edits":[{"addTags":[" New ","new"],"removeTags":["OLD"],"addFolders":["AI/Reading"],"removeFolders":["Old/Topic"],"setReadingStatus":"done","setRating":4,"setFavorite":true,"setRemark":"Reviewed","addRelatedIds":["z"],"removeRelatedIds":["a"],"reason":"By request"}]}`)
	item := p.Items[0]
	var payload paperEditPayload
	if json.Unmarshal(item.Payload, &payload) != nil || !slices.Equal(payload.ExpectedFolders, []string{"Old/Topic"}) || !strings.Contains(string(item.After), `"tags":["New"]`) || item.Reason != "By request" {
		t.Fatal(item)
	}
	savePreview(t, s, p)
	userDataExec(t, s, `UPDATE documents SET tags='["Old","Concurrent"]' WHERE id='doc'`)
	result := confirmPreview(t, s, p, "apply", "{}", 200)
	if result.Proposal.Status != proposalApplied || result.Proposal.AppliedAt == "" || len(result.UpdatedDocuments) != 3 {
		t.Fatal(result)
	}
	d, err := s.Store.Document("doc")
	if err != nil || !slices.Equal(d.Tags, []string{"Concurrent", "New"}) || !slices.Equal(d.Folders, []string{"AI/Reading"}) || d.ReadingStatus != "done" || !d.Favorite || d.Metadata.Rating != 4 || d.Metadata.Remark != "Reviewed" || d.Metadata.Venue != "Keep" || d.Metadata.Sources["rating"] != "manual" || !slices.Equal(d.Related, []string{"z"}) {
		t.Fatal(d, err)
	}
	confirmPreview(t, s, p, "apply", "{}", 409)
	confirmPreview(t, s, p, "dismiss", "", 409)
}

func TestProposalSelectionsAndFolderConflict(t *testing.T) {
	s, r := userDataFixture(t)
	r.allowDocument = func(id string) bool { return slices.Contains([]string{"doc", "a", "z"}, id) }
	p := previewProposal(t, r, "propose_paper_edits", `{"edits":[{"addFolders":["AI"]},{"documentId":"a","setFavorite":true},{"documentId":"z","setFavorite":true}]}`)
	savePreview(t, s, p)
	userDataExec(t, s, `UPDATE documents SET folders='["Manual"]' WHERE id='doc'`)
	for _, body := range []string{`{"selectedItemIds":null}`, `{"selectedItemIds":["unknown"]}`, `{"payload":{"setRating":5}}`} {
		confirmPreview(t, s, p, "apply", body, 400)
	}
	result := confirmPreview(t, s, p, "apply", jsonText(map[string]any{"selectedItemIds": []string{p.Items[0].ID, p.Items[1].ID}}), 200)
	items := result.Proposal.Items
	if result.Proposal.Status != proposalPartial || result.Proposal.AppliedAt == "" || len(result.UpdatedDocuments) != 1 || result.UpdatedDocuments[0].ID != "a" || !result.UpdatedDocuments[0].Favorite || items[0].Status != proposalItemFailed || items[0].Error != "folders_conflict" || items[1].Status != proposalItemApplied || items[2].Status != proposalItemSkipped {
		t.Fatal(result)
	}
	d, _ := s.Store.Document("doc")
	z, _ := s.Store.Document("z")
	if !slices.Equal(d.Folders, []string{"Manual"}) || z.Favorite {
		t.Fatal(d, z)
	}
	result = confirmPreview(t, s, p, "apply", "{}", 200)
	if len(result.UpdatedDocuments) != 0 || result.Proposal.Status != proposalPartial {
		t.Fatal("skipped changes replayed", result)
	}
	dismissed := confirmPreview(t, s, p, "dismiss", "", 200).Proposal
	if dismissed.Status != proposalDismissed || dismissed.Items[1].Status != proposalItemApplied || dismissed.AppliedAt != result.Proposal.AppliedAt {
		t.Fatal(dismissed)
	}
	confirmPreview(t, s, p, "apply", "{}", 409)
}

func TestProposalRejectsStalePaperScalarsAsOneDocumentGroup(t *testing.T) {
	for _, tc := range []struct {
		field, edit, manual string
		current             any
	}{
		{"remark", `{"setRemark":"AI remark"}`, `metadata='{"remark":"my remark"}'`, "my remark"},
		{"rating", `{"setRating":4}`, `metadata='{"rating":2}'`, float64(2)},
		{"readingStatus", `{"setReadingStatus":"done"}`, `reading_status='reading'`, "reading"},
		{"favorite", `{"setFavorite":true}`, `favorite=1`, true},
	} {
		t.Run(tc.field, func(t *testing.T) {
			s, r := userDataFixture(t)
			r.allowDocument = func(string) bool { return true }
			p := previewProposal(t, r, "propose_paper_edits", `{"edits":[{"addTags":["AI"]},`+tc.edit+`,{"documentId":"a","setRating":3}]}`)
			savePreview(t, s, p)
			userDataExec(t, s, "UPDATE documents SET "+tc.manual+" WHERE id='doc'")
			manual, err := s.Store.Document("doc")
			if err != nil {
				t.Fatal(err)
			}
			result := confirmPreview(t, s, p, "apply", `{"forceNoteOverwrite":true}`, 200)
			after, err := s.Store.Document("doc")
			items := result.Proposal.Items
			if err != nil || !reflect.DeepEqual(after, manual) || result.Proposal.Status != proposalPartial ||
				items[0].Error != "paper_conflict" || items[1].Error != "paper_conflict" || items[2].Status != proposalItemApplied ||
				len(items[0].Current) != 0 || !reflect.DeepEqual(items[1].Current, map[string]any{tc.field: tc.current}) || len(items[2].Current) != 0 ||
				len(result.UpdatedDocuments) != 1 || result.UpdatedDocuments[0].ID != "a" {
				t.Fatalf("paper after apply: %+v, result: %+v, error: %v", after, result, err)
			}
		})
	}
}

func TestProposalRefreshesComparisonOnRetry(t *testing.T) {
	s, r := userDataFixture(t)
	p := previewProposal(t, r, "propose_paper_edits", `{"edits":[{"setRating":5,"setRemark":"AI","addFolders":["Review"]}]}`)
	savePreview(t, s, p)
	selected := jsonText(map[string]any{"selectedItemIds": []string{p.Items[0].ID}})
	for _, tc := range []struct {
		meta, folders string
		want          map[string]any
	}{
		{`{"rating":2,"remark":"mine","venue":"private"}`, `["Manual"]`, map[string]any{"rating": float64(2), "remark": "mine", "folders": []any{"Manual"}}},
		{`{"rating":3,"venue":"private"}`, `[]`, map[string]any{"rating": float64(3)}},
		{`{"venue":"private"}`, `[]`, nil},
	} {
		userDataExec(t, s, "UPDATE documents SET metadata=?, folders=? WHERE id='doc'", tc.meta, tc.folders)
		result := confirmPreview(t, s, p, "apply", selected, 200)
		item := result.Proposal.Items[0]
		if !reflect.DeepEqual(item.Current, tc.want) || (tc.want == nil) != (item.Status == proposalItemApplied) {
			t.Fatal(item)
		}
	}
}

func TestProposalPreservesUnrelatedPaperChanges(t *testing.T) {
	s, r := userDataFixture(t)
	p := previewProposal(t, r, "propose_paper_edits", `{"edits":[{"setRating":4},{"setRating":5}]}`)
	savePreview(t, s, p)
	userDataExec(t, s, `UPDATE documents SET metadata='{"remark":"my remark"}', folders='["Manual"]', reading_status='reading', favorite=1 WHERE id='doc'`)
	result := confirmPreview(t, s, p, "apply", "{}", 200)
	d, err := s.Store.Document("doc")
	if err != nil || result.Proposal.Status != proposalApplied || d.Metadata.Rating != 5 || d.Metadata.Remark != "my remark" ||
		!slices.Equal(d.Folders, []string{"Manual"}) || d.ReadingStatus != "reading" || !d.Favorite {
		t.Fatal(result, d, err)
	}
}

func TestProposalRollsBackEveryItemForFailedDocument(t *testing.T) {
	s, r := userDataFixture(t)
	r.allowDocument = func(string) bool { return true }
	p := previewProposal(t, r, "propose_paper_edits", `{"edits":[{"setFavorite":true},{"addRelatedIds":["z"]},{"documentId":"a","setRating":3}]}`)
	savePreview(t, s, p)
	userDataExec(t, s, "UPDATE documents SET deleted_at='trashed' WHERE id='z'")
	result := confirmPreview(t, s, p, "apply", "{}", 200)
	d, _ := s.Store.Document("doc")
	if d.Favorite || result.Proposal.Status != proposalPartial || result.Proposal.Items[0].Status != proposalItemFailed || result.Proposal.Items[1].Error != "invalid_relation" || result.UpdatedDocuments[0].Metadata.Rating != 3 {
		t.Fatal(d, result)
	}
}

func TestProposalNoteModesAndRuneLimit(t *testing.T) {
	s, r := userDataFixture(t)
	base := "# Intro\n\n## Methods\nold\n### Detail\nold detail\n## Next\nkeep"
	userDataExec(t, s, "INSERT INTO document_notes VALUES('doc',?,'v1')", base)
	for _, tc := range []struct{ args, want string }{
		{`{"content":"新段落"}`, base + "\n\n新段落"},
		{`{"mode":"replace_section","heading":"Methods","content":"new"}`, "# Intro\n\n## Methods\n\nnew\n\n## Next\nkeep"},
		{`{"mode":"replace_all","content":"replacement"}`, "replacement"},
	} {
		p := previewProposal(t, r, "propose_note_update", tc.args)
		var payload noteUpdatePayload
		if json.Unmarshal(p.Items[0].Payload, &payload) != nil || payload.BaseUpdatedAt != "v1" || payload.AfterBody != tc.want || jsonText(map[string]string{"body": tc.want}) != string(p.Items[0].After) {
			t.Fatal(payload)
		}
	}
	for _, tc := range []struct{ body, heading, content, want string }{
		{"# Top\r\n## Target\r\nx\r\n## Next\r\nrest", "## Target", "new", "# Top\r\n## Target\r\n\r\nnew\r\n\r\n## Next\r\nrest"},
		{"Title\n=====\nbody\n\nNext\n====\nkeep", "Title", "new", "Title\n=====\n\nnew\n\nNext\n====\nkeep"},
		{"~~~\n# Selected\n~~~\n# Selected\nold", "Selected", "new", "~~~\n# Selected\n~~~\n# Selected\n\nnew"},
	} {
		newline := "\n"
		if strings.Contains(tc.body, "\r\n") {
			newline = "\r\n"
		}
		got, err := replaceNoteSection(tc.body, tc.heading, tc.content, newline)
		if err != nil || got != tc.want {
			t.Fatalf("%q want %q (%v)", got, tc.want, err)
		}
	}
	full := strings.Repeat("字", maxPaperNoteRunes)
	p := previewProposal(t, r, "propose_note_update", jsonText(map[string]string{"mode": "replace_all", "content": full}))
	savePreview(t, s, p)
	got := confirmPreview(t, s, p, "apply", "{}", 200)
	if len(got.UpdatedNotes) != 1 || got.UpdatedNotes[0].Body != full || got.UpdatedNotes[0].UpdatedAt == "" {
		t.Fatal("maximum valid note did not round-trip")
	}
	if userDataResult(t, r, "propose_note_update", `{"content":"字"}`)["error"] != "note_too_long" {
		t.Fatal("oversize note accepted")
	}
}

func TestProposalNoteVersionConflictAndForce(t *testing.T) {
	s, r := userDataFixture(t)
	p := previewProposal(t, r, "propose_note_update", `{"content":"reviewed"}`)
	savePreview(t, s, p)
	userDataExec(t, s, "INSERT INTO document_notes VALUES('doc','manual','later')")
	got := confirmPreview(t, s, p, "apply", "{}", 200)
	note, err := readDocumentNote(t.Context(), s.Store.DB, "doc")
	if err != nil || note.Body != "manual" || len(got.UpdatedNotes) != 0 || got.Proposal.Status != proposalPending || got.Proposal.AppliedAt != "" || got.Proposal.Items[0].Error != "note_conflict" || got.Proposal.Items[0].Status != proposalItemFailed {
		t.Fatal(got, note, err)
	}
	got = confirmPreview(t, s, p, "apply", `{"forceNoteOverwrite":true}`, 200)
	if got.Proposal.Status != proposalApplied || got.Proposal.Items[0].Error != "" || len(got.UpdatedNotes) != 1 || got.UpdatedNotes[0].Body != "reviewed" || got.UpdatedNotes[0].DocumentID != "doc" {
		t.Fatal(got)
	}
}

func TestProposalAnnotationEvidenceAndQuestionOwner(t *testing.T) {
	s, a := originalDocumentFixture(t)
	r := agentToolContext{chat: &chatInput{server: s, DocumentID: "doc"}, document: a}
	block := a.corpus.Passages[1]
	create := func(key, value string) string {
		return jsonText(map[string]any{key: value, "kind": "question", "note": "Why?", "tags": []string{"reading"}, "color": "#00aAFF"})
	}
	if got := userDataResult(t, r, "propose_annotation", create("blockId", block.ID)); got["error"] != "unverified_anchor" {
		t.Fatal("unread corpus block accepted", got)
	}
	if _, err := a.call(t.Context(), "read_passage", json.RawMessage(jsonText(map[string]string{"blockId": block.ID}))); err != nil {
		t.Fatal(err)
	}
	ev := a.Evidence[0]
	p := previewProposal(t, r, "propose_annotation", create("sourceId", ev.SourceID))
	blockProposal := previewProposal(t, r, "propose_annotation", create("blockId", block.ID))
	var before annotationProposalPayload
	if json.Unmarshal(blockProposal.Items[0].Payload, &before) != nil || before.Annotation.Quote != block.Text || string(before.Annotation.Location) != string(block.Location) {
		t.Fatal(before)
	}
	savePreview(t, s, p)
	revision := s.annotationRevision("doc")
	result := confirmPreview(t, s, p, "apply", "{}", 200)
	if len(result.UpdatedAnnotations) != 1 || s.annotationRevision("doc") == revision {
		t.Fatal(result)
	}
	q := result.UpdatedAnnotations[0]
	if q.Quote != block.Text || q.DocumentID != "doc" || q.Color != "#00aaff" || !slices.Equal(q.Tags, []string{"reading"}) || q.CreatedAt == "" || string(q.Location) != string(block.Location) {
		t.Fatal(q)
	}
	answer := previewProposal(t, r, "propose_annotation", jsonText(map[string]any{"action": "answer_question", "annotationId": q.ID, "note": "Answer", "resolved": true}))
	owner := savePreview(t, s, answer)
	result = confirmPreview(t, s, answer, "apply", "", 200)
	if len(result.UpdatedAnnotations) != 1 || result.UpdatedAnnotations[0].AnswerID != owner || !result.UpdatedAnnotations[0].Resolved || result.UpdatedAnnotations[0].Note != "Answer" || result.UpdatedDocuments[0].OpenQuestionCount != 0 {
		t.Fatal(result)
	}
	a.Evidence = nil
	a.restoreHistoricalEvidence([]Message{{Role: "assistant", DocumentID: "doc", References: json.RawMessage(jsonText([]documentEvidence{ev}))}})
	historical := previewProposal(t, r, "propose_annotation", create("sourceId", ev.SourceID))
	savePreview(t, s, historical)
	userDataExec(t, s, "UPDATE document_corpora SET revision='changed' WHERE document_id='doc'")
	result = confirmPreview(t, s, historical, "apply", "{}", 200)
	if len(result.UpdatedAnnotations) != 0 || result.Proposal.Items[0].Error != "unverified_anchor" {
		t.Fatal(result)
	}
}

func TestProposalQuestionChecksOnlyPreviewedChanges(t *testing.T) {
	const initial = `{"id":"q","documentId":"doc","kind":"question","note":"question"}`
	for _, tc := range []struct {
		name, fields, manual string
		current              map[string]any
	}{
		{"note changed", `"note":"answer","bindAnswer":false`, `'$.note','my note'`, map[string]any{"note": "my note"}},
		{"resolution changed", `"resolved":true,"bindAnswer":false`, `'$.resolved',json('true')`, map[string]any{"resolved": true}},
		{"answer rebound", `"note":"answer"`, `'$.answerId','my answer'`, map[string]any{"answerId": "my answer"}},
		{"note and binding", `"note":"answer"`, `'$.note','mine','$.answerId','my answer','$.color','red'`, map[string]any{"note": "mine", "answerId": "my answer"}},
		{"unrelated note and binding", `"resolved":true,"bindAnswer":false`, `'$.note','my note','$.answerId','my answer'`, nil},
		{"unchanged fields in old preview", `"note":"question","resolved":false`, `'$.note','my note','$.resolved',json('true')`, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, r := userDataFixture(t)
			userDataExec(t, s, "INSERT INTO annotations VALUES('q','doc',?)", initial)
			p := previewProposal(t, r, "propose_annotation", `{"action":"answer_question","annotationId":"q",`+tc.fields+`}`)
			owner := savePreview(t, s, p)
			userDataExec(t, s, "UPDATE annotations SET body=json_set(body,"+tc.manual+") WHERE id='q'")
			before, err := readQuestion(t.Context(), s.Store.DB, "doc", "q")
			if err != nil {
				t.Fatal(err)
			}
			revision := s.annotationRevision("doc")
			result := confirmPreview(t, s, p, "apply", `{"forceNoteOverwrite":true}`, 200)
			after, err := readQuestion(t.Context(), s.Store.DB, "doc", "q")
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(result.Proposal.Items[0].Current, tc.current) {
				t.Fatal(result.Proposal.Items[0].Current)
			}
			if tc.current != nil {
				if result.Proposal.Items[0].Error != "question_conflict" || result.Proposal.Status != proposalPending ||
					len(result.UpdatedAnnotations) != 0 || s.annotationRevision("doc") != revision || !reflect.DeepEqual(after, before) {
					t.Fatal(result, after)
				}
				return
			}
			wantBinding := before.AnswerID
			if wantBinding == "" {
				wantBinding = owner
			}
			if result.Proposal.Status != proposalApplied || len(result.UpdatedAnnotations) != 1 ||
				after.Note != "my note" || !after.Resolved || after.AnswerID != wantBinding {
				t.Fatal(result, after)
			}
		})
	}
}

func TestProposalValidationAndDocumentIsolation(t *testing.T) {
	s, r := userDataFixture(t)
	userDataExec(t, s, "UPDATE documents SET deleted_at='x' WHERE id='deleted'")
	userDataExec(t, s, `INSERT INTO annotations VALUES('h','doc','{"kind":"highlight"}'),('q','other','{"kind":"question"}')`)
	for _, tc := range []struct{ name, args, code string }{
		{"propose_paper_edits", `{"edits":[]}`, "invalid_arguments"},
		{"propose_paper_edits", `{"edits":[{"reason":"why"}]}`, "no_changes"},
		{"propose_paper_edits", `{"edits":[{"setFavorite":false}]}`, "no_changes"},
		{"propose_paper_edits", `{"edits":[{"addTags":[""]}]}`, "invalid_arguments"},
		{"propose_paper_edits", `{"edits":[{"addFolders":["a//b"]}]}`, "invalid_arguments"},
		{"propose_paper_edits", `{"edits":[{"documentId":"other","setRating":3}]}`, "invalid_document"},
		{"propose_paper_edits", `{"edits":[{"setRating":6}]}`, "invalid_arguments"},
		{"propose_paper_edits", `{"edits":[{"setReadingStatus":"x"}]}`, "invalid_arguments"},
		{"propose_paper_edits", `{"edits":[{"addRelatedIds":["doc"]}]}`, "invalid_arguments"},
		{"propose_paper_edits", `{"edits":[{"addRelatedIds":["deleted"]}]}`, "invalid_relation"},
		{"propose_paper_edits", `{"edits":[{"setFavorite":true},{"deleteDocument":true}]}`, "invalid_arguments"},
		{"propose_note_update", `{"content":"x","documentId":"other"}`, "invalid_document"},
		{"propose_note_update", `{"mode":"replace_section","content":"x","heading":"Missing"}`, "heading_not_found"},
		{"propose_note_update", `{"mode":"replace_section","content":"x"}`, "invalid_arguments"},
		{"propose_note_update", `{"mode":"replace_all","content":null}`, "invalid_arguments"},
		{"propose_annotation", `{"kind":"note","sourceId":"S1","documentId":"other"}`, "invalid_document"},
		{"propose_annotation", `{"kind":"note","sourceId":"S123"}`, "unverified_anchor"},
		{"propose_annotation", `{"kind":"note","blockId":"x","quote":"forged"}`, "invalid_arguments"},
		{"propose_annotation", `{"action":"answer_question","annotationId":"h"}`, "invalid_question"},
		{"propose_annotation", `{"action":"answer_question","annotationId":"q"}`, "invalid_question"},
		{"propose_annotation", `{"action":"delete","annotationId":"h"}`, "invalid_arguments"},
	} {
		result := userDataResult(t, r, tc.name, tc.args)
		if result["error"] != tc.code || len(r.chat.proposalSnapshot()) != 0 {
			t.Fatal(tc, result)
		}
	}
}

func TestProposalDismissAuthenticationAndCascade(t *testing.T) {
	s, r := userDataFixture(t)
	p := previewProposal(t, r, "propose_note_update", `{"content":"discard"}`)
	owner := savePreview(t, s, p)
	for _, action := range []string{"apply", "dismiss"} {
		req := httptest.NewRequest("POST", "http://127.0.0.1:17840/api/chat/proposals/"+p.ID+"/"+action, nil)
		out := httptest.NewRecorder()
		s.Handler().ServeHTTP(out, req)
		if out.Code != http.StatusUnauthorized && out.Code != http.StatusForbidden {
			t.Fatalf("unauthenticated %s: %d", action, out.Code)
		}
	}
	if got := confirmPreview(t, s, p, "dismiss", "", 200); got.Proposal.Status != proposalDismissed {
		t.Fatal(got)
	}
	confirmPreview(t, s, p, "apply", "{}", 409)
	confirmPreview(t, s, p, "dismiss", "", 409)
	userDataExec(t, s, "DELETE FROM messages WHERE id=?", owner)
	confirmPreview(t, s, p, "apply", "{}", 404)
	var n int
	if err := s.Store.DB.QueryRow("SELECT (SELECT count(*) FROM chat_proposals)+(SELECT count(*) FROM document_notes)").Scan(&n); err != nil || n != 0 {
		t.Fatal(n, err)
	}
}

func TestDocumentNoteExpectedUpdatedAt(t *testing.T) {
	s, _ := userDataFixture(t)
	save := func(args string, code int) documentNote {
		t.Helper()
		out := request(t, s, "PUT", "/api/documents/doc/note", strings.NewReader(args))
		if out.Code != code {
			t.Fatalf("%d %s", out.Code, out.Body.String())
		}
		var note documentNote
		if code == 409 {
			var conflict struct {
				Error, Code string
				Note        map[string]string
			}
			if json.Unmarshal(out.Body.Bytes(), &conflict) != nil || conflict.Error == "" || conflict.Code != "note_conflict" || len(conflict.Note) != 2 {
				t.Fatal(out.Body.String())
			}
			return documentNote{Body: conflict.Note["body"], UpdatedAt: conflict.Note["updatedAt"]}
		}
		if json.Unmarshal(out.Body.Bytes(), &note) != nil || note.UpdatedAt == "" {
			t.Fatal(out.Body.String())
		}
		return note
	}
	if got := save(`{"body":"bad","expectedUpdatedAt":"stale"}`, 409); got.Body != "" || got.UpdatedAt != "" {
		t.Fatal(got)
	}
	one := save(`{"body":"first","expectedUpdatedAt":""}`, 200)
	two := save(jsonText(map[string]string{"body": "next", "expectedUpdatedAt": one.UpdatedAt}), 200)
	if got := save(jsonText(map[string]string{"body": "stale", "expectedUpdatedAt": one.UpdatedAt}), 409); got != two {
		t.Fatal(got, two)
	}
	if got := save(`{"body":"unconditional"}`, 200); got.Body != "unconditional" {
		t.Fatal(got)
	}
}

func TestProposalConcurrentConfirmOnce(t *testing.T) {
	s, r := userDataFixture(t)
	p := previewProposal(t, r, "propose_note_update", `{"content":"once"}`)
	savePreview(t, s, p)
	var wg sync.WaitGroup
	codes := make([]int, 2)
	for i := range codes {
		wg.Go(func() {
			codes[i] = request(t, s, "POST", "/api/chat/proposals/"+p.ID+"/apply", strings.NewReader("{}")).Code
		})
	}
	wg.Wait()
	slices.Sort(codes)
	if !slices.Equal(codes, []int{200, 409}) {
		t.Fatal(codes)
	}
}

func TestProposalIndexBackfillAndOwningMessageAtomicity(t *testing.T) {
	s, r := userDataFixture(t)
	p := previewProposal(t, r, "propose_note_update", `{"content":"reviewed"}`)
	savePreview(t, s, p)
	userDataExec(t, s, "DROP TRIGGER index_assistant_proposals")
	userDataExec(t, s, "DROP TABLE chat_proposals")
	duplicate := p
	duplicate.ID = "ambiguous"
	for range 2 {
		if err := s.Store.saveMessage(Message{ID: id(), Role: "assistant", DocumentID: "doc", Proposals: []ActionProposal{duplicate}}); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Store.installChatProposalIndex(); err != nil {
		t.Fatal(err)
	}
	confirmPreview(t, s, duplicate, "apply", "{}", 404)
	// Failure to save the owning message must also undo the domain mutation.
	userDataExec(t, s, "CREATE TRIGGER reject_proposal_change BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT,'test'); END")
	confirmPreview(t, s, p, "apply", "{}", 500)
	note, err := readDocumentNote(t.Context(), s.Store.DB, "doc")
	if err != nil || note.UpdatedAt != "" {
		t.Fatal(note, err)
	}
	userDataExec(t, s, "DROP TRIGGER reject_proposal_change")
	if got := confirmPreview(t, s, p, "apply", "{}", 200); got.Proposal.Status != proposalApplied || len(got.UpdatedNotes) != 1 {
		t.Fatal(got)
	}
}

func TestProposalDiagnosticsExcludeUserProse(t *testing.T) {
	s, r := userDataFixture(t)
	logs, err := diagnostics.New(t.TempDir(), "proposal-test")
	if err != nil {
		t.Fatal(err)
	}
	s.SetDiagnostics(logs)
	for _, action := range []string{"apply", "dismiss"} {
		p := previewProposal(t, r, "propose_note_update", `{"content":"Private note fixture","reason":"Private reason fixture"}`)
		savePreview(t, s, p)
		confirmPreview(t, s, p, action, "{}", 200)
	}
	files, err := filepath.Glob(filepath.Join(logs.Dir, "*.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	var data strings.Builder
	for _, file := range files {
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		data.Write(raw)
	}
	if strings.Contains(data.String(), "Private") || !strings.Contains(data.String(), "chat.proposal.apply") || !strings.Contains(data.String(), "chat.proposal.dismiss") {
		t.Fatal("confirmation diagnostics missing or include user prose")
	}
}
