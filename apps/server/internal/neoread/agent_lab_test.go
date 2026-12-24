package neoread

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type labTurn struct {
	Name    string  `json:"name"`
	First   float64 `json:"firstTextMs"`
	Elapsed float64 `json:"elapsedMs"`
}
type labSample struct {
	Approvals   int               `json:"approvals,omitempty"`
	Scenario    string            `json:"scenario"`
	Ready       float64           `json:"readyMs"`
	Turns       []labTurn         `json:"turns"`
	Peak        int               `json:"peakKiB"`
	Workers     int               `json:"peakWorkers"`
	Idle        int               `json:"idleKiB"`
	IdleWorkers int               `json:"idleWorkers"`
	Cancel      float64           `json:"cancelMs,omitempty"`
	Recovery    float64           `json:"recoveryReadyMs,omitempty"`
	Batch       float64           `json:"batchMs,omitempty"`
	Throughput  float64           `json:"batchTurnsPerSec,omitempty"`
	Wire        []json.RawMessage `json:"frames"`
}

func labMS(start time.Time) float64 { return float64(time.Since(start).Microseconds()) / 1000 }

// Sample only this isolated Go host and its descendants (not other NeoRead instances).
func labMemory() (int, int, error) {
	cmd := exec.Command("ps", "-axo", "pid=,ppid=,rss=")
	b, err := cmd.Output()
	if err != nil {
		return 0, 0, err
	}
	children := map[int][]int{}
	rss := map[int]int{}
	for _, line := range bytes.Split(b, []byte{'\n'}) {
		var pid, parent, kb int
		if _, err := fmt.Sscan(string(line), &pid, &parent, &kb); err == nil {
			children[parent] = append(children[parent], pid)
			rss[pid] = kb
		}
	}
	queue := []int{os.Getpid()}
	total := 0
	for i := 0; i < len(queue); i++ {
		pid := queue[i]
		total += rss[pid]
		for _, child := range children[pid] {
			if child != cmd.Process.Pid {
				queue = append(queue, child)
			}
		}
	}
	return total, len(queue) - 1, nil
}

type agentLab struct {
	t       *testing.T
	s       *Server
	host    *httptest.Server
	model   *httptest.Server
	sample  labSample
	gate    chan struct{}
	entered chan struct{}
	calls   atomic.Int32
	work    string
}

func TestAgentLab(t *testing.T) {
	mode := os.Getenv("NEOREAD_AGENT_LAB")
	if mode == "" {
		t.Skip("pnpm agent:test or agent:bench")
	}
	selected := os.Getenv("NEOREAD_AGENT_CASE")
	cases := []string{"history", "parallel", "native", "recovery"}
	if mode == "test" {
		cases = append(cases, "import", "deny", "cancel", "timeout", "pressure", "evict", "steer", "crash")
	}
	if selected == "custom" && os.Getenv("NEOREAD_AGENT_MODEL") != "" {
		cases = []string{"custom"}
	}
	if selected != "all" && !slices.Contains(cases, selected) {
		t.Fatal("unknown scenario", selected)
	}
	for _, name := range cases {
		if selected != "all" && name != selected {
			continue
		}
		if !t.Run(name, func(t *testing.T) {
			home := t.TempDir()
			t.Setenv("HOME", home)
			t.Setenv("USERPROFILE", home)
			t.Setenv("NEOREAD_DOCUMENTS_DIRECTORY", home)
			t.Setenv("NEOREAD_PI_IDLE_MS", "800")
			l := &agentLab{t: t, s: testServer(t), gate: make(chan struct{}), entered: make(chan struct{}, 4), sample: labSample{Scenario: name, Turns: []labTurn{}}}
			l.host = httptest.NewServer(l.s.Handler())
			defer l.host.Close()
			l.model = httptest.NewServer(http.HandlerFunc(l.reply))
			defer l.model.Close()
			l.configure()
			trace := filepath.Join(home, "frames")
			meter, err := filepath.Abs("../../../../scripts/agent-meter.mjs")
			if err != nil {
				t.Fatal(err)
			}
			t.Setenv("NEOREAD_AGENT_TRACE", trace)
			t.Setenv("NEOREAD_AGENT", meter)
			if slices.Contains([]string{"import", "deny", "cancel", "timeout"}, name) {
				l.exerciseApproval()
			} else if name != "custom" {
				l.measure()
			} else {
				l.turn(l.session(workReadOnly), "custom", "Reply with one short sentence. Do not use tools.")
			}
			raw, err := os.ReadFile(trace)
			if err != nil {
				t.Fatal(err)
			}
			for _, line := range bytes.Split(bytes.TrimSpace(raw), []byte{'\n'}) {
				l.sample.Wire = append(l.sample.Wire, json.RawMessage(line))
			}
			fmt.Println("AGENT_LAB " + jsonText(l.sample))
		}) {
			return
		}
	}
}
func (l *agentLab) configure() {
	c := APIConnection{URL: l.model.URL}
	model := "test"
	if path := os.Getenv("NEOREAD_AGENT_MODEL"); path != "" {
		var v struct {
			Model string
			API   APIConnection
		}
		data, err := os.ReadFile(path)
		if err != nil || json.Unmarshal(data, &v) != nil || v.Model == "" || v.API.URL == "" {
			l.t.Fatal("invalid model file")
		}
		c, model = v.API, v.Model
	}
	workspaceRequest(l.t, l.s, "PUT", "/api/ai/config", jsonText(map[string]any{"primary": "api", "api": c, "models": map[string]string{"api": model}, "apiModels": []string{model}}), 200)
	for _, kind := range []string{"text", "tools"} {
		workspaceRequest(l.t, l.s, "POST", "/api/ai/test/api?model="+url.QueryEscape(model)+"&capability="+kind, "", 200)
	}
}
func (l *agentLab) session(permission string) string {
	ws := registerWorkspaceTest(l.t, l.s, l.t.TempDir())
	l.work = ws.Directory
	session := createWorkspaceSessionTest(l.t, l.s, workspaceGlobalChatsPath, ws.ID)
	path := workspaceGlobalChatsPath + "/" + session.ID
	body := map[string]string{"workPermission": permission}
	if permission != workReadOnly {
		body["trustedDirectory"] = ws.Directory
	}
	saved := decodeBody[ChatSession](l.t, workspaceRequest(l.t, l.s, "PATCH", path, jsonText(body), 200))
	if saved.WorkPermission != permission || saved.WorkDirectory != ws.Directory {
		l.t.Fatal("wrong session policy")
	}
	return path
}
func (l *agentLab) reply(w http.ResponseWriter, r *http.Request) {
	if r.Method == "GET" {
		if r.URL.Path == "/missing" {
			http.NotFound(w, r)
			return
		}
		if r.URL.Path == "/paper.pdf" {
			http.ServeFile(w, r, "../../../web/public/samples/reading-notes.pdf")
			return
		}
		respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
		return
	}
	var body struct {
		Messages []toolCompletionMessage
		Tools    []struct{ Function struct{ Name string } }
		Model    string
	}
	if json.NewDecoder(r.Body).Decode(&body) != nil || len(body.Messages) == 0 || body.Model != "test" {
		l.t.Error("unexpected model request")
		w.WriteHeader(400)
		return
	}
	all := jsonText(body.Messages)
	last := body.Messages[len(body.Messages)-1]
	if strings.Contains(all, "NEOREAD_OK") {
		writeAPIReply(w, "NEOREAD_OK")
		return
	}
	if strings.Contains(all, "Call neoread_probe once") {
		if last.Role == "tool" {
			writeAPIReply(w, fmt.Sprint(last.Content))
		} else {
			writeToolReply(w, "neoread_probe", "{}")
		}
		return
	}
	var tools []string
	for _, v := range body.Tools {
		tools = append(tools, v.Function.Name)
	}
	if slices.Contains([]string{"import", "deny", "cancel", "timeout"}, l.sample.Scenario) {
		l.toolReply(w, tools, all, last)
		return
	}
	native := l.sample.Scenario == "native" || l.sample.Scenario == "pressure"
	if slices.Contains(tools, "bash") != native || slices.Contains(tools, "library_import") != native || !native && slices.Contains(tools, "write") {
		l.t.Errorf("unexpected catalog %v", tools)
	}
	answer := "answer"
	n := l.calls.Add(1)
	switch l.sample.Scenario {
	case "evict":
		if n == 3 && !strings.Contains(all, "keep-marker") {
			l.t.Error("cache eviction lost durable entries")
		}
	case "crash":
		if n == 2 {
			l.entered <- struct{}{}
			select {
			case <-r.Context().Done():
			case <-time.After(6 * time.Second):
			}
			return
		}
		if n == 3 && !strings.Contains(all, "safe-marker") {
			l.t.Error("crash lost accepted entries")
		}
	case "steer":
		if n == 1 {
			answer = "completed-before-steer"
			l.entered <- struct{}{}
			select {
			case <-l.gate:
			case <-r.Context().Done():
				return
			case <-time.After(6 * time.Second):
				l.t.Error("no steering")
				return
			}
			time.Sleep(100 * time.Millisecond)
		} else if n != 2 || !strings.Contains(all, "correction-marker") {
			l.t.Error("misrouted steering")
		}
	case "parallel":
		for i := range 4 {
			tag := fmt.Sprintf("lab-thread-%d", i)
			if strings.Contains(all, tag) {
				answer = tag
			}
		}
		if strings.Count(all, "lab-thread-") != 1 {
			l.t.Error("mixed threads")
		}
		l.entered <- struct{}{}
		select {
		case <-l.gate:
		case <-r.Context().Done():
			return
		case <-time.After(12 * time.Second):
			l.t.Error("parallel barrier timeout")
			return
		}
	case "recovery":
		if n == 2 {
			l.entered <- struct{}{}
			select {
			case <-r.Context().Done():
			case <-time.After(8 * time.Second):
			}
			return
		}
		if n == 3 && !strings.Contains(all, "remember-marker") {
			l.t.Error("lost saved history")
		}
	case "history":
		if n > 3 && !strings.Contains(all, "long-marker") {
			l.t.Error("lost long history")
		}
	}
	time.Sleep(30 * time.Millisecond)
	writeAPIReply(w, answer)
}
func (l *agentLab) start(path, prompt string, status int) ChatRun {
	body := map[string]any{"provider": "api", "prompt": prompt, "context": "", "libraries": []string{"papers"}}
	if slices.Contains([]string{"import", "deny", "cancel", "timeout"}, l.sample.Scenario) {
		body["approvalPolicy"] = "each"
	}
	raw := workspaceRequest(l.t, l.s, "POST", path+"/chat", jsonText(body), status)
	if status != 202 {
		return ChatRun{}
	}
	return decodeBody[ChatRun](l.t, raw)
}
func (l *agentLab) finish(path string, run ChatRun, name string, start time.Time) labTurn {
	turn := labTurn{Name: name}
	endpoint := path + "/runs/" + run.ID + "/events"
	req, _ := http.NewRequestWithContext(l.t.Context(), "GET", l.host.URL+endpoint, nil)
	req.Header.Set("Authorization", "Bearer test-secret")
	res, err := l.host.Client().Do(req)
	if err != nil {
		l.t.Fatal(err)
	}
	defer res.Body.Close()
	reader := bufio.NewReader(res.Body)
	var events strings.Builder
	kind := ""
	for {
		line, err := reader.ReadString('\n')
		if err == io.EOF {
			break
		}
		if err != nil {
			l.t.Fatal(err)
		}
		events.WriteString(line)
		if strings.HasPrefix(line, "event: ") {
			kind = strings.TrimSpace(line[7:])
		}
		if turn.First == 0 && (kind == "draft" || kind == "delta") && strings.HasPrefix(line, "data: ") {
			var text struct{ Text string }
			if json.Unmarshal([]byte(line[6:]), &text) == nil && text.Text != "" {
				turn.First = labMS(start)
			}
		}
	}
	turn.Elapsed = labMS(start)
	output := events.String()
	if turn.First == 0 || strings.Count(output, "event: done") != 1 || strings.Contains(output, "event: error") {
		l.t.Fatal(output)
	}
	replay := workspaceRequest(l.t, l.s, "GET", endpoint, "", 200)
	if string(replay) != output {
		l.t.Fatal("replay mismatch")
	}
	history, err := l.s.Store.chatHistory("", run.SessionID)
	if err != nil || len(history) < 2 || history[len(history)-1].Role != "assistant" || strings.HasPrefix(name, "lab-thread-") && history[len(history)-1].Content != name {
		l.t.Fatal("wrong persisted answer", name)
	}
	return turn
}
func (l *agentLab) turn(path, name, prompt string) {
	start := time.Now()
	run := l.start(path, prompt, 202)
	l.sample.Turns = append(l.sample.Turns, l.finish(path, run, name, start))
}
func (l *agentLab) barrier() {
	select {
	case <-l.entered:
	case <-time.After(10 * time.Second):
		l.t.Fatal("model did not start")
	}
}
func (l *agentLab) measure() {
	t := l.t
	s := l.s
	sample := &l.sample
	ctx, cancel := context.WithCancel(t.Context())
	stopped := make(chan struct{})
	defer func() { cancel(); <-stopped }()
	go func() {
		defer close(stopped)
		ticker := time.NewTicker(50 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				mem, count, err := labMemory()
				if err != nil {
					t.Error(err)
					return
				}
				sample.Peak = max(sample.Peak, mem)
				sample.Workers = max(sample.Workers, count)
			}
		}
	}()
	start := time.Now()
	if sample.Scenario == "evict" {
		t.Setenv("NEOREAD_PI_CACHE_THREADS", "1")
	}
	s.StartPiWorker(t.Context())
	awaitResidentPi(t, &s.piWorker, nil)
	sample.Ready = labMS(start)
	switch sample.Scenario {
	case "evict":
		a := l.session(workReadOnly)
		b := l.session(workReadOnly)
		l.turn(a, "seed-a", "keep-marker")
		l.turn(b, "seed-b", "unrelated")
		l.turn(a, "rebuild", "next")
		if l.calls.Load() != 3 {
			t.Fatal("cache miss replayed execution")
		}
	case "crash":
		path := l.session(workReadOnly)
		l.turn(path, "seed", "safe-marker")
		run := l.start(path, "crash", 202)
		l.barrier()
		p := awaitResidentPi(t, &s.piWorker, nil)
		if err := p.cmd.Process.Kill(); err != nil {
			t.Fatal(err)
		}
		interrupted := awaitRunTest(t, s, run)
		if interrupted.Status == "completed" {
			t.Fatal("lost attempt marked successful")
		}
		awaitResidentPi(t, &s.piWorker, p)
		l.turn(path, "rebuild", "after crash")
		if l.calls.Load() != 3 {
			t.Fatal("automatic replay")
		}
	case "steer":
		path := l.session(workReadOnly)
		start = time.Now()
		run := l.start(path, "initial", 202)
		l.barrier()
		workspaceRequest(t, s, "POST", path+"/runs/"+run.ID+"/steer", jsonText(map[string]string{"id": id(), "text": "correction-marker"}), 202)
		close(l.gate)
		sample.Turns = append(sample.Turns, l.finish(path, run, "steer", start))
		record := awaitRunTest(t, s, run)
		if l.calls.Load() != 2 || len(record.Instructions) != 1 || record.Instructions[0].Status != instructionApplied {
			t.Fatal("steering was not persisted")
		}
		messages, err := s.Store.chatHistory("", run.SessionID)
		if err != nil || len(messages) != 2 || messages[1].Content != "answer" ||
			!slices.Equal(messages[1].WorkTimeline, []WorkTimelinePart{{Kind: "commentary", Text: "completed-before-steer"}}) {
			t.Fatal("steering lost the completed reply or duplicated the final answer", err)
		}
	case "history":
		path := l.session(workReadOnly)
		l.turn(path, "cold", "first")
		l.turn(path, "warm", "second")
		l.turn(path, "seed", "long-marker"+strings.Repeat(" abc", 3500))
		for range 3 {
			l.turn(path, "long", "continue")
		}
	case "parallel":
		var paths []string
		for range 5 {
			paths = append(paths, l.session(workReadOnly))
		}
		var runs []ChatRun
		start = time.Now()
		for i := range 4 {
			runs = append(runs, l.start(paths[i], fmt.Sprintf("lab-thread-%d", i), 202))
		}
		for range 4 {
			l.barrier()
		}
		l.start(paths[0], "conflict", 409)
		l.start(paths[4], "excess", 429)
		close(l.gate)
		results := make(chan labTurn, 4)
		for i, r := range runs {
			go func() {
				var turn labTurn
				defer func() { results <- turn }()
				turn = l.finish(paths[i], r, fmt.Sprintf("lab-thread-%d", i), start)
			}()
		}
		for range 4 {
			turn := <-results
			sample.Turns = append(sample.Turns, turn)
			sample.Batch = max(turn.Elapsed, sample.Batch)
		}
		sample.Throughput = 4000 / sample.Batch
	case "native", "pressure":
		if sample.Scenario == "pressure" {
			t.Setenv("NEOREAD_PI_WORK_BYTES", "1")
		}
		for _, permission := range []string{workDefault, workFullAccess} {
			path := l.session(permission)
			l.turn(path, "native-cold", "native")
			l.turn(path, "native-warm", "again")
		}
	case "recovery":
		path := l.session(workReadOnly)
		l.turn(path, "saved", "remember-marker")
		run := l.start(path, "cancel", 202)
		l.barrier()
		start = time.Now()
		workspaceRequest(t, s, "POST", path+"/runs/"+run.ID+"/cancel", "", 200)
		if awaitRunTest(t, s, run).Status != "cancelled" {
			t.Fatal("cancel failed")
		}
		sample.Cancel = labMS(start)
		p := awaitResidentPi(t, &s.piWorker, nil)
		start = time.Now()
		if err := p.cmd.Process.Kill(); err != nil {
			t.Fatal(err)
		}
		awaitResidentPi(t, &s.piWorker, p)
		sample.Recovery = labMS(start)
		l.turn(path, "recovered", "resume")
	}
	cancel()
	<-stopped
	time.Sleep(1200 * time.Millisecond)
	var err error
	sample.Idle, sample.IdleWorkers, err = labMemory()
	if sample.Scenario == "parallel" && sample.Workers != 1 {
		t.Fatal("shared worker count", sample.Workers)
	}
	if sample.IdleWorkers != 1 {
		t.Fatal("idle workers", sample.IdleWorkers)
	}
	if err != nil {
		t.Fatal(err)
	}
}
