package neoread

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"
)

func discoveryContext(t *testing.T, s *Server, scope LibraryChatScope, mentions ...ChatMention) agentToolContext {
	t.Helper()
	l, err := s.newLibraryCorpus(t.Context(), scope, mentions)
	if err != nil {
		t.Fatal(err)
	}
	return agentToolContext{chat: &chatInput{server: s, Library: l}, allowDocument: l.containsDocument}
}

func TestLibraryDiscoveryTaxonomyAndFilters(t *testing.T) {
	s, _, pdf := libraryFixture(t)
	userDataExec(t, s, `UPDATE documents SET title='A',tags='["RAG","rag","ML"]',folders='["Lab","Lab/CV","Lab/NLP"]',
	reading_status='reading', favorite=1,author='Zoë Wang',metadata=? WHERE id='doc'`, jsonText(map[string]string{
		"date": "2023-01", "translatedTitle": "检索", "venue": "NeurIPS", "remark": "Priority", "abstract": strings.Repeat("界", 450) + "Needle at end",
	}))
	userDataExec(t, s, `UPDATE documents SET title='B',tags='["rag"]',folders='["Lab/NLP"]',reading_status='done' WHERE id='pdf-one'`)
	userDataExec(t, s, `INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library,tags,folders,deleted_at) VALUES
	('third','pdf','C','Z',1,'','','papers','["ML"]','["Laboratory"]',''),
	('trash','pdf','D','Z',1,'','','papers','["Removed"]','["Hidden"]','trashed')`)
	userDataExec(t, s, `INSERT OR REPLACE INTO settings VALUES('preferences:library','{"papers":{"categories":["Lab","Empty/Nested"],"smartCategories":[{"id":"both","name":"RAG in ML","tags":["ml","RAG"]},{"id":"missing","name":"Empty","tags":["absent"]}]}}')`)
	userDataExec(t, s, "INSERT INTO document_overviews VALUES(?,?)", pdf.DocumentID, jsonText(documentOverview{DocumentID: pdf.DocumentID, Revision: pdf.Revision, Version: overviewVersion, Status: "complete", Content: &overviewContent{}}))
	r := discoveryContext(t, s, LibraryChatScope{Mode: "all"})
	userDataExec(t, s, "PRAGMA query_only=ON")
	tax := userDataResult(t, r, "list_library_taxonomy", "{}")
	var want map[string]any
	err := json.Unmarshal([]byte(`{"folders":[{"path":"Empty","count":0},{"path":"Empty/Nested","count":0},{"path":"Lab","count":2},{"path":"Lab/CV","count":1},{"path":"Lab/NLP","count":2},{"path":"Laboratory","count":1}],
	"smartCategories":[{"id":"both","name":"RAG in ML","tags":["ml","RAG"],"count":1},{"id":"missing","name":"Empty","tags":["absent"],"count":0}],
	"tags":[{"name":"ML","count":2},{"name":"RAG","count":2}],"totalPapers":3,"readingStatusCounts":{"unread":1,"reading":1,"done":1},"untrusted":true}`), &want)
	if err != nil || !reflect.DeepEqual(tax, want) {
		t.Fatalf("taxonomy: %s", jsonText(tax))
	}
	for _, tc := range []struct {
		args  string
		ids   []string
		total int
	}{
		{"{}", []string{"doc", "pdf-one", "third"}, 3},
		{`{"tags":["rag","mL"]}`, []string{"doc"}, 1},
		{`{"tags":[" rAg ","ML"],"tagMatch":"any"}`, []string{"doc", "pdf-one", "third"}, 3},
		{`{"folders":["lab"]}`, []string{"doc", "pdf-one"}, 2},
		{`{"folders":["Lab"],"includeSubfolders":false}`, []string{"doc"}, 1},
		{`{"folders":["LAB/nlp","Laboratory"]}`, []string{"doc", "pdf-one", "third"}, 3},
		{`{"smartCategory":"both"}`, []string{"doc"}, 1},
		{`{"smartCategory":"rag IN ml"}`, []string{"doc"}, 1},
		{`{"smartCategory":"unknown"}`, nil, 0},
		{`{"readingStatus":"unread"}`, []string{"third"}, 1},
		{`{"readingStatus":"done","favorite":false}`, []string{"pdf-one"}, 1},
		{`{"favorite":true,"yearFrom":2023,"yearTo":2023,"venue":"URIP","author":"OË","readingStatus":"reading"}`, []string{"doc"}, 1},
		{`{"yearFrom":2024}`, []string{"pdf-one"}, 1},
		{`{"yearTo":2022}`, nil, 0},
		{`{"query":"PRIORITY"}`, []string{"doc"}, 1},
		{`{"query":"检索"}`, []string{"doc"}, 1},
		{`{"query":"NEEDLE AT END"}`, []string{"doc"}, 1},
		{`{"query":"OË w"}`, []string{"doc"}, 1},
		{`{"query":"urips"}`, []string{"doc"}, 1},
		{`{"query":"b","tags":["RAG"]}`, []string{"pdf-one"}, 1},
		{`{"limit":1}`, []string{"doc"}, 3},
	} {
		got := userDataResult(t, r, "filter_papers", tc.args)
		items, ok := got["items"].([]any)
		if !ok || got["untrusted"] != true || got["total"] != float64(tc.total) || got["truncated"] != (len(tc.ids) < tc.total) {
			t.Fatalf("%s: %v", tc.args, got)
		}
		var ids []string
		for _, item := range items {
			p := item.(map[string]any)
			id := p["documentId"].(string)
			ids = append(ids, id)
			for _, field := range strings.Fields("title translatedTitle author year venue tags folders readingStatus favorite remark abstract overviewAvailable") {
				if _, ok := p[field]; !ok {
					t.Fatal("missing", field, p)
				}
			}
			if p["overviewAvailable"] != (id == "pdf-one") {
				t.Fatal(id, "overview", p)
			}
			if id == "doc" {
				a := p["abstract"].(string)
				if !utf8.ValidString(a) || strings.Contains(a, "\ufffd") || !strings.HasSuffix(a, "…") || !strings.HasPrefix(a, "界") || strings.Contains(a, "Needle") {
					t.Fatal("abstract", a)
				}
			}
		}
		if !slices.Equal(ids, tc.ids) {
			t.Fatalf("%s: %v, want %v", tc.args, ids, tc.ids)
		}
	}
	for _, args := range []string{`{"query":"x"}`, "null", "[]", "{} {}"} {
		if got := userDataResult(t, r, "list_library_taxonomy", args); got["error"] != "invalid_arguments" {
			t.Fatal(args, got)
		}
	}
	for _, args := range []string{`{"limit":0}`, `{"limit":201}`, `{"limit":2.5}`, `{"favorite":null}`, `{"extra":0}`, `{"tags":"rag"}`, `{"tags":[null]}`, `{"tagMatch":"other"}`, `{"readingStatus":"unknown"}`, `{"yearFrom":2025,"yearTo":2023}`} {
		if got := userDataResult(t, r, "filter_papers", args); got["error"] != "invalid_arguments" {
			t.Fatal(args, got)
		}
	}
	if len(r.chat.Library.cache) != 0 {
		t.Fatal("discovery loaded passage corpora")
	}
}

func TestLibraryDiscoveryLimitsAndEmptyLibrary(t *testing.T) {
	s := testServer(t)
	scope := LibraryChatScope{Mode: "all"}
	r := discoveryContext(t, s, scope)
	for _, field := range []string{"folders", "tags", "smartCategories"} {
		if got := userDataResult(t, r, "list_library_taxonomy", "{}"); !reflect.DeepEqual(got[field], []any{}) || got["totalPapers"] != float64(0) {
			t.Fatal(got)
		}
	}
	userDataExec(t, s, `WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<203)
	INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library) SELECT printf('p%03d',n),'pdf','P','',0,'','','papers' FROM seq`)
	if got := userDataResult(t, r, "filter_papers", "{}"); got["total"] != float64(0) {
		t.Fatal("filter returned an ID unavailable to this turn's reading tools", got["total"])
	}
	r = discoveryContext(t, s, scope)
	for _, tc := range []struct {
		args string
		n    int
	}{{"{}", 50}, {`{"limit":200}`, 200}} {
		got := userDataResult(t, r, "filter_papers", tc.args)
		items := got["items"].([]any)
		if got["total"] != float64(203) || got["truncated"] != true || len(items) != tc.n || items[0].(map[string]any)["documentId"] != "p001" {
			t.Fatal(tc.args, got["total"], len(items))
		}
	}
}

func TestLibraryDiscoveryScopeAndLiveData(t *testing.T) {
	s, _, _ := libraryFixture(t)
	filtered := discoveryContext(t, s, LibraryChatScope{Mode: "filtered", Tags: []string{"English"}})
	custom := discoveryContext(t, s, LibraryChatScope{Mode: "custom", DocumentIDs: []string{"pdf-one"}})
	mentioned := discoveryContext(t, s, LibraryChatScope{Mode: "custom", DocumentIDs: []string{"doc"}}, ChatMention{Kind: "document", ID: "pdf-one"})
	userDataExec(t, s, "INSERT INTO document_relations VALUES('doc','pdf-one','')")
	for _, tc := range []struct {
		r   agentToolContext
		ids []string
	}{
		{filtered, []string{"doc"}}, {custom, []string{"pdf-one"}}, {mentioned, []string{"doc", "pdf-one"}},
	} {
		got := userDataResult(t, tc.r, "filter_papers", "{}")
		var ids []string
		for _, item := range got["items"].([]any) {
			ids = append(ids, item.(map[string]any)["documentId"].(string))
		}
		slices.Sort(ids)
		if !slices.Equal(ids, tc.ids) {
			t.Fatal(got, tc.ids)
		}
	}
	if got := userDataResult(t, filtered, "list_library_taxonomy", "{}"); got["totalPapers"] != float64(2) {
		t.Fatal(got)
	}
	for _, name := range []string{"get_paper_metadata", "list_related_papers"} {
		if got := userDataResult(t, custom, name, `{"documentId":"pdf-one"}`); strings.Contains(jsonText(got), `"doc"`) {
			t.Fatal("out-of-scope relation", got)
		}
	}
	for _, tc := range []struct{ name, args string }{
		{"get_paper_note", `{"documentId":"doc"}`},
		{"propose_note_update", `{"documentId":"doc","content":"x"}`},
		{"propose_paper_edits", `{"edits":[{"documentId":"pdf-one","setRemark":"ok"},{"documentId":"doc","setRemark":"outside"}]}`},
		{"propose_paper_edits", `{"edits":[{"documentId":"pdf-one","removeRelatedIds":["doc"]}]}`},
	} {
		if got := userDataResult(t, custom, tc.name, tc.args); got["error"] != "invalid_document" {
			t.Fatal(tc, got)
		}
	}
	userDataExec(t, s, "UPDATE documents SET favorite=1 WHERE id='pdf-one'")
	if got := userDataResult(t, custom, "filter_papers", `{"favorite":true}`); got["total"] != float64(1) {
		t.Fatal(got)
	}
	userDataExec(t, s, "UPDATE documents SET deleted_at='trashed' WHERE id='pdf-one'")
	for _, tc := range []struct{ name, args string }{
		{"get_paper_note", `{"documentId":"pdf-one"}`},
		{"propose_annotation", `{"documentId":"pdf-one","kind":"highlight","blockId":"bad"}`},
		{"propose_paper_edits", `{"edits":[{"documentId":"pdf-one","setFavorite":true}]}`},
	} {
		if got := userDataResult(t, custom, tc.name, tc.args); got["error"] != "invalid_document" {
			t.Fatal(tc, got)
		}
	}
	if got := userDataResult(t, custom, "filter_papers", "{}"); got["total"] != float64(0) {
		t.Fatal(got)
	}
	if len(custom.chat.proposalSnapshot()) != 0 {
		t.Fatal("rejected proposal was published")
	}
}

func TestLibraryProposalVerifiedAnchors(t *testing.T) {
	s, ep, pdf := libraryFixture(t)
	r := discoveryContext(t, s, LibraryChatScope{Mode: "all"})
	for _, corpus := range []*documentCorpus{ep, pdf} {
		p := corpus.Passages[0]
		key := corpus.DocumentID + "-" + p.ID
		args := map[string]string{"documentId": corpus.DocumentID, "sourceId": key, "kind": "highlight"}
		if got := userDataResult(t, r, "propose_annotation", jsonText(args)); got["error"] != "unverified_anchor" {
			t.Fatal("unseen passage", got)
		}
		libraryToolTest(t, r.chat.Library, "read_passage", map[string]string{"blockId": key})
		for _, locator := range []map[string]string{
			{"documentId": corpus.DocumentID, "blockId": p.ID}, {"blockId": key}, {"sourceId": key},
		} {
			locator["kind"] = "highlight"
			proposal := previewProposal(t, r, "propose_annotation", jsonText(locator))
			var payload annotationProposalPayload
			if json.Unmarshal(proposal.Items[0].Payload, &payload) != nil || payload.Annotation == nil || payload.Annotation.Quote != p.Text ||
				payload.SourceID != key || payload.BlockID != p.ID || string(payload.Annotation.Location) != string(p.Location) || payload.Annotation.DocumentID != corpus.DocumentID {
				t.Fatal(proposal)
			}
		}
		args["blockId"] = "wrong"
		if got := userDataResult(t, r, "propose_annotation", jsonText(args)); got["error"] != "unverified_anchor" {
			t.Fatal("mismatched locator", got)
		}
	}
	pdfKey := pdf.DocumentID + "-" + pdf.Passages[0].ID
	if got := userDataResult(t, r, "propose_annotation", jsonText(map[string]string{"documentId": ep.DocumentID, "sourceId": pdfKey, "kind": "note"})); got["error"] != "unverified_anchor" {
		t.Fatal("mismatched document", got)
	}
	userDataExec(t, s, "UPDATE document_corpora SET fingerprint='stale' WHERE document_id=?", pdf.DocumentID)
	if got := userDataResult(t, r, "propose_annotation", jsonText(map[string]string{"sourceId": pdfKey, "kind": "note"})); got["error"] != "unverified_anchor" {
		t.Fatal("stale evidence", got)
	}
}

func TestLibraryDiscoveryChatAndProposalApply(t *testing.T) {
	piTestRuntime(t)
	s, _, pdf := libraryFixture(t)
	userDataExec(t, s, `INSERT INTO document_notes VALUES('doc','original note','base')`)
	p := pdf.Passages[0]
	key := pdf.DocumentID + "-" + p.ID
	steps := []struct{ tool, args, contains string }{
		{"list_library_taxonomy", "{}", "totalPapers"},
		{"filter_papers", `{"tags":["SCIENCE"]}`, "pdf-one"},
		{"get_paper_metadata", `{"documentId":"pdf-one"}`, "overviewStatus"},
		{"get_paper_note", `{"documentId":"doc"}`, "original note"},
		{"list_annotations", `{"documentId":"pdf-one"}`, "truncated"},
		{"list_related_papers", `{"documentId":"pdf-one"}`, "items"},
		{"search_document", `{"documentId":"pdf-one","query":"spectral"}`, key},
		{"propose_annotation", jsonText(map[string]string{"documentId": "pdf-one", "sourceId": key, "kind": "highlight"}), "pending"},
		{"propose_paper_edits", `{"edits":[{"documentId":"doc","addTags":["Review"],"addRelatedIds":["pdf-one"]},{"documentId":"pdf-one","removeFolders":["Research/Methods"],"addFolders":["Reviewed"],"setRemark":"checked","addTags":["Review"]}]}`, "pending"},
		{"propose_note_update", `{"documentId":"doc","content":"confirmed note"}`, "pending"},
	}
	calls := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if continueTestModels(w, r) {
			return
		}
		var req struct {
			Messages []toolCompletionMessage
			Tools    []struct{ Function struct{ Name string } }
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			return
		}
		if calls > len(steps) {
			t.Error("unexpected extra model call")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if calls == 0 {
			var system string
			for _, m := range req.Messages {
				if m.Role == "system" || m.Role == "developer" {
					system = jsonText(m.Content)
				}
			}
			if !strings.Contains(system, "list_library_taxonomy") || !strings.Contains(system, "filter_papers") || !strings.Contains(system, "10") || strings.Contains(system, "pdf-one") {
				t.Error("library instructions", system)
			}
			names := map[string]bool{}
			for _, tool := range req.Tools {
				names[tool.Function.Name] = true
			}
			for _, step := range steps {
				if !names[step.tool] {
					t.Errorf("missing %s", step.tool)
				}
			}
		} else if prev := steps[calls-1]; !strings.Contains(jsonText(req.Messages[len(req.Messages)-1].Content), prev.contains) {
			t.Errorf("%s tool result: %s", prev.tool, jsonText(req.Messages[len(req.Messages)-1]))
		}
		if calls == len(steps) {
			writeAPIReply(w, "请确认提案")
		} else {
			writeToolReply(w, steps[calls].tool, steps[calls].args)
		}
		calls++
	}))
	defer upstream.Close()
	configureContinueTestAPI(t, s, upstream.URL)
	session := createLibraryTest(t, s, `{"scope":{"mode":"custom","documentIds":["doc","pdf-one"]}}`)
	stream := request(t, s, "POST", librarySessionsPath+"/"+session.ID+"/chat", strings.NewReader(`{"question":"Review the Science tag"}`))
	if calls != len(steps)+1 || strings.Count(stream.Body.String(), "event: proposal\n") != 3 || !strings.Contains(stream.Body.String(), "event: done\n") {
		t.Fatal(stream.Body.String())
	}
	history, err := s.Store.libraryHistory(t.Context(), session.ID)
	if err != nil || len(history) != 2 || len(history[1].Proposals) != 3 {
		t.Fatal(history, err)
	}
	for i, title := range []string{"查看书库分类与标签", "按条件筛选论文"} {
		if got := history[1].Tools[i]; got.Title != title || got.Status != "completed" {
			t.Fatal(got)
		}
	}
	doc, err := s.Store.Document("doc")
	note, ne := readDocumentNote(t.Context(), s.Store.DB, "doc")
	var annotations int
	if err != nil || ne != nil || note.Body != "original note" || slices.Contains(doc.Tags, "Review") ||
		s.Store.DB.QueryRow("SELECT count(*) FROM annotations WHERE document_id='pdf-one'").Scan(&annotations) != nil || annotations != 0 {
		t.Fatal("preview changed user data", doc, note, annotations)
	}
	for _, proposal := range history[1].Proposals {
		out := request(t, s, "POST", "/api/chat/proposals/"+proposal.ID+"/apply", strings.NewReader("{}"))
		var result applyProposalResult
		if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &result) != nil || result.Proposal.Status != proposalApplied {
			t.Fatal(out.Code, out.Body.String())
		}
		switch proposal.Kind {
		case proposalPaperEdits:
			if len(proposal.Items) != 2 || len(result.UpdatedDocuments) != 2 {
				t.Fatal(result)
			}
			for _, d := range result.UpdatedDocuments {
				if !slices.Contains(d.Tags, "Review") || len(d.Related) != 1 || (d.ID == "pdf-one" && (d.Metadata.Remark != "checked" || !slices.Equal(d.Folders, []string{"Reviewed"}))) {
					t.Fatal(d)
				}
			}
		case proposalAnnotation:
			if len(result.UpdatedAnnotations) != 1 {
				t.Fatal(result)
			}
			a := result.UpdatedAnnotations[0]
			if a.DocumentID != pdf.DocumentID || a.Quote != p.Text || string(a.Location) != string(p.Location) {
				t.Fatal(a)
			}
		case proposalNoteUpdate:
			n, err := readDocumentNote(t.Context(), s.Store.DB, "doc")
			if err != nil || n.Body != "original note\n\nconfirmed note" {
				t.Fatal(n, err)
			}
		}
	}
	history, err = s.Store.libraryHistory(t.Context(), session.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range history[1].Proposals {
		if p.Status != proposalApplied {
			t.Fatal(p)
		}
	}
}
