package neoread

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

func TestExplicitInvalidDocumentTargetNeverUsesFocus(t *testing.T) {
	s, a := originalDocumentFixture(t)
	chat := &chatInput{server: s, SessionID: "session", DocumentID: "doc", Agent: a}
	for args, want := range map[string]string{
		`{"documentId":null,"full":true}`:      "invalid_arguments",
		`{"documentId":"","full":true}`:        "invalid_arguments",
		`{"documentId":"missing","full":true}`: "document_not_found",
	} {
		target, _, finish, reason := chat.documentToolTarget(t.Context(), json.RawMessage(args), false)
		if finish != nil {
			finish()
		}
		if target != nil || reason != want {
			t.Fatalf("invalid explicit document %s resolved to an agent or returned %q, want %q", args, reason, want)
		}
	}
}

func TestUnifiedChatFocusChangesAndSharedArtifacts(t *testing.T) {
	piTestRuntime(t)
	s, _ := prepareConversationFixture(t)
	t.Cleanup(s.Close)
	const sample = "the-art-of-reading.epub"
	other, _, err := s.importFile(t.Context(), agentSample(t, s.Store.Root, sample), sample, "books", false)
	if err != nil {
		t.Fatal(err)
	}
	ws := registerWorkspaceTest(t, s, t.TempDir())
	session := decodeBody[ChatSession](t, workspaceRequest(t, s, "POST", workspaceGlobalChatsPath,
		jsonText(map[string]string{"provider": "api", "workspaceId": ws.ID, "documentId": "doc"}), 201))
	path := workspaceGlobalChatsPath + "/" + session.ID
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" {
			respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		var body struct {
			Messages []toolCompletionMessage
			Tools    []struct{ Function struct{ Name string } }
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil || len(body.Messages) == 0 {
			t.Error("invalid model request")
			w.WriteHeader(400)
			return
		}
		tools := map[string]bool{}
		for _, tool := range body.Tools {
			tools[tool.Function.Name] = true
		}
		for _, name := range []string{"read_passage", "library_folders", "present_artifact", "library_plan_folder_changes"} {
			if !tools[name] {
				t.Errorf("missing shared tool %s", name)
			}
		}
		all := jsonText(body.Messages)
		last := jsonText(body.Messages[len(body.Messages)-1])
		call := calls.Add(1)
		// Verify the final provider payload, including the turn that clears focus.
		system, _ := body.Messages[0].Content.(string)
		identity, _, _ := strings.Cut(chatInstructions, "\n")
		if body.Messages[0].Role != "system" || !strings.Contains(system, chatInstructions) || strings.Count(all, identity) != 1 {
			t.Errorf("turn %d: assistant rules missing or duplicated in the message history", call)
		}
		unfocused := call == 4 || call == 5 || call == 10 || call == 11
		if strings.Contains(system, "本轮没有聚焦文档") != unfocused || strings.Contains(system, "本轮当前文档 ID：") == unfocused ||
			strings.Contains(system, "[S1]") == unfocused || !strings.Contains(system, "present_artifact") || !strings.Contains(system, "read_passage") {
			t.Errorf("turn %d: focus displaced common tools or leaked reading instructions", call)
		}
		switch call {
		case 1:
			writeToolReply(w, "read_passage", `{"full":true}`)
		case 2:
			if !strings.Contains(last, "COBALT-19") {
				t.Error("lost the initial focus")
			}
			writeToolReply(w, "present_artifact", `{"title":"First report","markdown":"# First report\n\nSee [S1], [S1] and unknown [S999].","publish":true}`)
		case 3:
			writeAPIReply(w, "first-turn-proof")
		case 4:
			if !strings.Contains(all, "first-turn-proof") {
				t.Error("removing focus lost the earlier answer")
			}
			writeToolReply(w, "search_document", `{"documentId":"doc","query":"COBALT-19"}`)
		case 5:
			if !strings.Contains(last, "COBALT-19") || !strings.Contains(last, "R1") {
				t.Errorf("missing verifiable cross-document source: %s", last)
			}
			writeAPIReply(w, "unfocused-turn-proof [R1]")
		case 6:
			if !strings.Contains(all, "unfocused-turn-proof") || !strings.Contains(all, "first-turn-proof") {
				t.Error("changing focus lost history")
			}
			writeToolReply(w, "read_passage", `{"sectionId":"EPUB/chapter2.xhtml"}`)
		case 7:
			if !strings.Contains(last, "实验中的相关性不自动意味着因果关系") || strings.Contains(last, "COBALT-19") {
				t.Error("the second focus read the wrong document")
			}
			writeAPIReply(w, "second-focus-proof")
		case 8:
			if tools["library_import"] || tools["library_import_paper"] || strings.Contains(all, "COBALT-19") {
				t.Error("strict turn leaked tools or evidence")
			}
			writeToolReply(w, "read_passage", `{"documentId":"doc","full":true}`)
		case 9:
			if !strings.Contains(last, "document_not_found") || strings.Contains(last, "COBALT-19") {
				t.Errorf("out-of-scope read: %s", last)
			}
			writeAPIReply(w, "scope-respected")
		case 10:
			if !strings.Contains(all, "First report") {
				t.Error("missing prior report when revising from the workbench")
			}
			writeToolReply(w, "present_artifact", `{"title":"Edited report","markdown":"Revised [S1] with [R1], not [S999]."}`)
		case 11:
			writeAPIReply(w, "Edited report ready")
		default:
			t.Error("extra model request")
			w.WriteHeader(400)
		}
	}))
	defer upstream.Close()
	configureDocumentAPI(t, s, upstream.URL)
	send := func(focus string, docs []string, status int) {
		t.Helper()
		input := map[string]any{"provider": "api", "focusedDocumentId": focus, "prompt": "read current focus", "context": "", "webSearch": false, "documentIds": docs}
		raw := workspaceRequest(t, s, "POST", path+"/chat", jsonText(input), status)
		if status != 202 {
			return
		}
		run := decodeBody[ChatRun](t, raw)
		if run.DocumentID != focus || run.SessionID != session.ID {
			t.Fatal("turn lost its focus or session", run)
		}
		if out := workspaceRequest(t, s, "GET", path+"/runs/"+run.ID+"/events", "", 200); !strings.Contains(string(out), "event: done") {
			t.Fatalf("turn failed: %s", out)
		}
	}
	send("doc", nil, 202)
	send("", nil, 202)
	send(other.ID, nil, 202)
	send("doc", []string{other.ID}, 400)
	send(other.ID, []string{other.ID}, 202)
	messages := decodeBody[[]Message](t, workspaceRequest(t, s, "GET", path+"/messages", "", 200))
	if len(messages) != 8 || messages[1].WorkbenchReportDraft == nil || !messages[1].WorkbenchReportDraft.Published || messages[7].Content != "scope-respected" {
		t.Fatal("wrong history or missing report", len(messages), calls.Load())
	}
	for i, focus := range []string{"doc", "", other.ID, other.ID} {
		for _, message := range messages[i*2 : i*2+2] {
			if message.DocumentID != focus || message.SessionID != session.ID {
				t.Fatal("wrong historical focus", message.ID)
			}
		}
	}
	outputs := decodeBody[[]workbenchArtifact](t, workspaceRequest(t, s, "GET", workbenchArtifactTestPath, "", 200))
	if len(outputs) != 1 || outputs[0].MessageID != messages[1].ID {
		t.Fatal("report not published with the focused answer", outputs)
	}
	draft := messages[1].WorkbenchReportDraft
	detail := decodeBody[workbenchArtifactDetail](t, workspaceRequest(t, s, "GET", workbenchArtifactTestPath+"/"+outputs[0].ID, "", 200))
	if len(draft.Resources) != 1 || !slices.Equal(detail.Resources, draft.Resources) || strings.Contains(string(messages[1].References), "S1") {
		t.Fatalf("report evidence missing, duplicated or mixed with answer: %+v, %+v", draft.Resources, detail.Resources)
	}
	source := detail.Resources[0]
	if source.ID != "S1" || source.DocumentID != "doc" || source.Href != "a.xhtml" {
		t.Fatalf("report changed focus: %+v", source)
	}
	workspaceRequest(t, s, "POST", "/api/documents/doc/library-passage", jsonText(map[string]any{
		"blockId": source.BlockID, "href": source.Href, "contentHash": source.ContentHash,
	}), 200)
	saved := decodeBody[ChatSession](t, workspaceRequest(t, s, "GET", path, "", 200))
	if len(saved.RelatedDocumentIDs) != 2 || !slices.Contains(saved.RelatedDocumentIDs, other.ID) || !slices.Contains(saved.RelatedDocumentIDs, "doc") {
		t.Fatal("missing cross-document association", saved)
	}
	if len(messages[3].Tools) != 1 || len(messages[3].Tools[0].Resources) == 0 {
		t.Fatal("no navigation resource for the secondary document")
	}
	ref := messages[3].Tools[0].Resources[0]
	link := map[string]any{"blockId": ref.BlockID, "href": ref.Href, "contentHash": ref.ContentHash}
	workspaceRequest(t, s, "POST", "/api/documents/doc/library-passage", jsonText(link), 200)
	send("", nil, 202)
	updated := decodeBody[[]Message](t, workspaceRequest(t, s, "GET", path+"/messages", "", 200))
	revision := updated[len(updated)-1]
	manual := decodeBody[workbenchArtifactDetail](t, workspaceRequest(t, s, "POST", workbenchArtifactTestPath,
		jsonText(map[string]string{"sessionId": session.ID, "messageId": revision.ID}), 200))
	if len(manual.Resources) != 2 || !slices.Contains(manual.Resources, source) || !slices.Contains(manual.Resources, ref) {
		t.Fatalf("workbench revision lost the original report or library source: %+v", manual.Resources)
	}
	link["contentHash"] = strings.Repeat("0", 64)
	workspaceRequest(t, s, "POST", "/api/documents/doc/library-passage", jsonText(link), 409)
}
