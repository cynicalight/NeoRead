package neoread

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

func (l *agentLab) toolReply(w http.ResponseWriter, tools []string, all string, last toolCompletionMessage) {
	if strings.Contains(all, "independent-probe") {
		if slices.Contains(tools, "bash") || slices.Contains(tools, "library_import") {
			l.t.Error("read-only thread inherited native tools")
		}
		writeAPIReply(w, "independent")
		return
	}
	if !slices.Contains(tools, "bash") || !slices.Contains(tools, "library_import") {
		l.t.Error("native tools missing")
	}
	n := l.calls.Add(1)
	if l.sample.Scenario != "import" {
		if n == 1 {
			writeToolReply(w, "bash", `{"command":"printf wrong > denied.txt"}`)
		} else {
			writeAPIReply(w, "blocked")
		}
		return
	}
	switch n {
	case 1:
		writeToolReply(w, "bash", jsonText(map[string]string{"command": "curl --noproxy '*' -fsS " + l.model.URL + "/missing -o paper.pdf"}))
	case 2:
		if !strings.Contains(jsonText(last.Content), "404") {
			l.t.Error("first source did not fail with 404")
		}
		writeToolReply(w, "bash", jsonText(map[string]string{"command": "curl --noproxy '*' -fsS " + l.model.URL + "/paper.pdf -o paper.pdf && printf downloaded"}))
	case 3, 4:
		if n == 3 && !strings.Contains(jsonText(last.Content), "downloaded") {
			l.t.Error("download failed")
		}
		if n == 4 && !strings.Contains(jsonText(last.Content), "imported") {
			l.t.Error("import did not create document", last.Content)
		}
		writeToolReply(w, "library_import", jsonText(libraryImportRequest{Paths: []string{filepath.Join(l.work, "paper.pdf")}, Library: "papers"}))
	case 5:
		if !strings.Contains(jsonText(last.Content), "existing") {
			l.t.Error("import not deduplicated", last.Content)
		}
		writeAPIReply(w, "imported once")
	default:
		l.t.Error("unexpected retry")
		w.WriteHeader(400)
	}
}
func (l *agentLab) exerciseApproval() {
	t := l.t
	if l.sample.Scenario == "timeout" {
		t.Setenv("NEOREAD_PI_APPROVAL_MS", "250")
	}
	l.s.StartPiWorker(t.Context())
	awaitResidentPi(t, &l.s.piWorker, nil)
	other := l.session(workReadOnly)
	path := l.session(workFullAccess)
	start := time.Now()
	run := l.start(path, "fetch the sample and import it", 202)
	base := path + "/runs/" + run.ID
	ctx, cancel := context.WithTimeout(t.Context(), 18*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", l.host.URL+base+"/events?items=1", nil)
	req.Header.Set("Authorization", "Bearer test-secret")
	response, err := l.host.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	reader := bufio.NewScanner(response.Body)
	reader.Buffer(nil, 4<<20)
	seq := 0
	kind := ""
	count := 0
	terminal := 0
	for reader.Scan() {
		line := reader.Text()
		if v, ok := strings.CutPrefix(line, "id: "); ok {
			seq++
			if strconv.Itoa(seq) != v {
				t.Fatal("non-monotonic cursor")
			}
		}
		if v, ok := strings.CutPrefix(line, "event: "); ok {
			kind = v
			if kind == "done" || kind == "error" {
				terminal++
			}
		}
		data, ok := strings.CutPrefix(line, "data: ")
		if !ok || kind != "approval" {
			continue
		}
		var a struct{ ID, ThreadID, TurnID, Name string }
		if json.Unmarshal([]byte(data), &a) != nil || a.ThreadID != run.SessionID || a.TurnID != run.ID || a.ID == "" {
			t.Fatal("misrouted approval")
		}
		count++
		endpoint := base + "/approvals/" + a.ID
		decision := `{"decision":"deny"}`
		switch l.sample.Scenario {
		case "cancel":
			workspaceRequest(t, l.s, "POST", base+"/cancel", "", 200)
		case "timeout":
			continue
		case "import":
			decision = `{"decision":"approve"}`
		case "deny":
			l.turn(other, "concurrent", "independent-probe")
		}
		workspaceRequest(t, l.s, "POST", other+"/runs/"+run.ID+"/approvals/"+a.ID, decision, 409)
		if l.sample.Scenario != "cancel" {
			workspaceRequest(t, l.s, "POST", endpoint, decision, 200)
		}
		workspaceRequest(t, l.s, "POST", endpoint, decision, 409)
	}
	if reader.Err() != nil || terminal != 1 || seq == 0 {
		t.Fatal("stream failed", reader.Err(), terminal)
	}
	tail := workspaceRequest(t, l.s, "GET", base+"/events?items=1&after="+fmt.Sprint(seq-1), "", 200)
	if bytes.Count(tail, []byte("event: ")) != 1 || !bytes.Contains(tail, []byte("event: "+kind)) {
		t.Fatal("cursor replay mismatch")
	}
	if l.sample.Scenario == "cancel" {
		if awaitRunTest(t, l.s, run).Status != "cancelled" {
			t.Fatal("approval cancel failed")
		}
	} else if kind != "done" {
		t.Fatal("unexpected terminal", kind)
	}
	if l.sample.Scenario == "import" {
		docs, err := l.s.Store.Documents()
		if err != nil || len(docs) != 1 || count != 4 || l.calls.Load() != 5 {
			t.Fatal("unexpected import", len(docs), err, count)
		}
		source, err := os.ReadFile("../../../web/public/samples/reading-notes.pdf")
		actual, readErr := os.ReadFile(l.s.Store.File(docs[0]))
		if err != nil || readErr != nil || !bytes.Equal(source, actual) {
			t.Fatal("wrong stored original")
		}
	} else if _, err := os.Stat(filepath.Join(l.work, "denied.txt")); !os.IsNotExist(err) || count != 1 {
		t.Fatal("unapproved side effect", count, err)
	}
	l.sample.Approvals = count
	l.sample.Batch = labMS(start)
}
