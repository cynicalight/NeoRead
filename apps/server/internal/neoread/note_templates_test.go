package neoread

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestNoteTemplates(t *testing.T) {
	s := testServer(t)
	const path = "/api/preferences/note-templates"
	const body = `{"templates":[{"name":"研读","body":"## 研究  \n"},{"name":"摘要","body":"{{literal}}"}],"defaultName":"摘要"}`
	put := func(data string, status int) {
		t.Helper()
		if w := request(t, s, "PUT", path, strings.NewReader(data)); w.Code != status {
			t.Fatalf("%d: %s", w.Code, w.Body.String())
		}
	}
	put(body, 200)
	for _, invalid := range []string{
		`{}`, `{"templates":null}`, `{"templates":[],"defaultName":"missing"}`,
		strings.Replace(body, "研读", "摘要", 1), strings.Replace(body, "{{literal}}", " ", 1),
		strings.Replace(body, "研读", "", 1), strings.Replace(body, "{{literal}}", strings.Repeat("x", 100001), 1),
	} {
		put(invalid, 400)
	}
	read := func(server *Server) string { return request(t, server, "GET", path, nil).Body.String() }
	if got := read(s); !strings.Contains(got, `"defaultName":"摘要"`) || !strings.Contains(got, `## 研究  \n`) {
		t.Fatal(got)
	}
	if got := read(testServer(t)); strings.TrimSpace(got) != "{}" {
		t.Fatal(got)
	}
	put(`{"templates":[],"defaultName":""}`, 200)
}

func TestPaperNoteConditionalSave(t *testing.T) {
	s := testServer(t)
	path := "/api/documents/" + organizationDoc(t, s).ID + "/note"
	save := func(body string, status int) documentNote {
		t.Helper()
		w := request(t, s, "PUT", path, strings.NewReader(body))
		if w.Code != status {
			t.Fatalf("%d: %s", w.Code, w.Body.String())
		}
		var note documentNote
		if status == 200 && json.Unmarshal(w.Body.Bytes(), &note) != nil {
			t.Fatal(w.Body.String())
		}
		return note
	}
	const create = `{"body":"template","expectedUpdatedAt":""}`
	first := save(create, 200)
	save(create, 409)
	save(`{"body":"","expectedUpdatedAt":"`+first.UpdatedAt+`"}`, 200)
	save(create, 409)
	if got := request(t, s, "GET", path, nil).Body.String(); !strings.Contains(got, `"body":""`) || !strings.Contains(got, "updatedAt") {
		t.Fatal(got)
	}
	save(`{"body":"Agent"}`, 200)
	save(create, 409)
	save(`{"body":"stale","expectedUpdatedAt":"`+first.UpdatedAt+`"}`, 409)
	if got := request(t, s, "GET", path, nil).Body.String(); !strings.Contains(got, `"body":"Agent"`) {
		t.Fatal(got)
	}
}
