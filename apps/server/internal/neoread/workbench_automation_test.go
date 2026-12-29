package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func automationTestTime(t *testing.T, stamp string) time.Time {
	t.Helper()
	v, err := time.Parse(time.RFC3339, stamp)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func TestWorkbenchAutomationCalendar(t *testing.T) {
	for _, tt := range []struct {
		name  string
		rule  workbenchAutomationRule
		after string
		want  string
	}{
		{"daily UTC strictly after equality", workbenchAutomationRule{Kind: "daily", TimeZone: "UTC", Time: "09:30"}, "2026-01-01T09:30:00Z", "2026-01-02T09:30:00Z"},
		{"zero offset", workbenchAutomationRule{Kind: "once", TimeZone: "+00:00", At: "2026-01-02T09:30"}, "2026-01-01T09:30:00Z", "2026-01-02T09:30:00Z"},
		{"positive offset", workbenchAutomationRule{Kind: "daily", TimeZone: "+05:45", Time: "01:00"}, "2026-01-01T09:30:00Z", "2026-01-01T19:15:00Z"},
		{"negative offset", workbenchAutomationRule{Kind: "daily", TimeZone: "-03:30", Time: "23:30"}, "2026-01-01T09:30:00Z", "2026-01-02T03:00:00Z"},
		{"weekly uses the local ISO weekday", workbenchAutomationRule{Kind: "weekly", TimeZone: "Asia/Shanghai", Time: "07:45", Weekdays: []int{1, 7}}, "2026-01-04T23:44:59Z", "2026-01-04T23:45:00Z"},
		{"month end clamps and restores day", workbenchAutomationRule{Kind: "monthly", TimeZone: "UTC", Time: "09:30", DayOfMonth: 31}, "2026-02-01T00:00:00Z", "2026-02-28T09:30:00Z"},
		{"month end leap day", workbenchAutomationRule{Kind: "monthly", TimeZone: "UTC", Time: "09:30", DayOfMonth: 31}, "2024-02-01T00:00:00Z", "2024-02-29T09:30:00Z"},
		{"DST gap skipped", workbenchAutomationRule{Kind: "daily", TimeZone: "America/New_York", Time: "02:30"}, "2026-03-08T00:00:00Z", "2026-03-09T06:30:00Z"},
		{"DST fold earliest instant", workbenchAutomationRule{Kind: "daily", TimeZone: "America/New_York", Time: "01:30"}, "2026-11-01T00:00:00Z", "2026-11-01T05:30:00Z"},
		{"DST fold does not repeat", workbenchAutomationRule{Kind: "daily", TimeZone: "America/New_York", Time: "01:30"}, "2026-11-01T05:30:01Z", "2026-11-02T06:30:00Z"},
		{"once picks first fold instant", workbenchAutomationRule{Kind: "once", TimeZone: "America/New_York", At: "2026-11-01T01:30"}, "2026-11-01T00:00:00Z", "2026-11-01T05:30:00Z"},
		{"expired once does not execute", workbenchAutomationRule{Kind: "once", TimeZone: "UTC", At: "2026-01-01T09:30"}, "2026-01-01T09:30:00Z", ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			calendar, err := parseAutomationCalendar(tt.rule)
			if err != nil {
				t.Fatal(err)
			}
			got := calendar.next(automationTestTime(t, tt.after))
			if (tt.want == "" && !got.IsZero()) || (tt.want != "" && !got.Equal(automationTestTime(t, tt.want))) {
				t.Errorf("next occurrence was %s, want %s", got, tt.want)
			}
		})
	}
	for _, zone := range []string{"+24:00", "-01:60", "+5:30", "+AA:BB"} {
		if _, err := parseAutomationCalendar(workbenchAutomationRule{Kind: "daily", TimeZone: zone, Time: "09:30"}); err == nil {
			t.Errorf("accepted invalid offset %q", zone)
		}
	}
	if _, err := parseAutomationCalendar(workbenchAutomationRule{Kind: "once", TimeZone: "America/New_York", At: "2026-03-08T02:30"}); err == nil {
		t.Fatal("a nonexistent wall-clock minute was accepted for one-time execution")
	}
}

func insertWorkbenchAutomationFixture(t *testing.T, s *Server, taskID string, rule workbenchAutomationRule, initial time.Time, docs []string) {
	t.Helper()
	calendar, err := parseAutomationCalendar(rule)
	if err != nil {
		t.Fatal(err)
	}
	task := workbenchAutomation{ID: taskID, Status: "enabled", CreatedAt: initial.Format(time.RFC3339), UpdatedAt: initial.Format(time.RFC3339), workbenchAutomationInput: workbenchAutomationInput{
		Name: taskID, Target: "reuse", Prompt: "总结资料", Libraries: []string{"papers"}, DocumentIDs: docs, Rule: rule,
	}}
	task.setNext(calendar, initial)
	if _, err := s.Store.DB.Exec(`INSERT INTO workbench_automations(id,body,status,created_at,updated_at,next_at) VALUES(?,?,?,?,?,?)`, task.ID, task.body(), task.Status, task.CreatedAt, task.UpdatedAt, task.nextMillis()); err != nil {
		t.Fatal(err)
	}
}

func TestWorkbenchAutomationClockDuringBusyDispatch(t *testing.T) {
	s := testServer(t)
	rule := workbenchAutomationRule{Kind: "daily", TimeZone: "UTC", Time: "09:30"}
	insertWorkbenchAutomationFixture(t, s, "daily", rule, time.Now(), nil)
	ctx, cancel := context.WithCancel(t.Context())
	wake := make(chan struct{})
	done := make(chan struct{})
	s.chatMu.Lock()
	go func() {
		defer close(done)
		s.runWorkbenchAutomationScheduler(ctx, wake, time.Now())
	}()
	defer func() {
		cancel()
		s.chatMu.Unlock()
		<-done
	}()
	wake <- struct{}{}
	if _, err := s.Store.DB.Exec(`UPDATE workbench_automations SET next_at=? WHERE id='daily'`, time.Now().Add(100*time.Millisecond).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	deadline := time.After(4 * time.Second)
	for {
		var queued bool
		if err := s.Store.DB.QueryRow(`SELECT EXISTS(SELECT 1 FROM workbench_automation_runs WHERE automation_id='daily' AND trigger='schedule' AND status='queued')`).Scan(&queued); err != nil {
			t.Fatal(err)
		}
		if queued {
			return
		}
		select {
		case <-deadline:
			t.Fatal("busy dispatch blocked the scheduled occurrence")
		case <-time.After(50 * time.Millisecond):
		}
	}
}

func TestWorkbenchAutomationRestartSkipsAndInterrupts(t *testing.T) {
	s := testServer(t)
	ctx := t.Context()
	before := automationTestTime(t, "2026-01-01T08:00:00Z")
	insertWorkbenchAutomationFixture(t, s, "once", workbenchAutomationRule{Kind: "once", TimeZone: "UTC", At: "2026-01-01T09:30"}, before, nil)
	insertWorkbenchAutomationFixture(t, s, "daily", workbenchAutomationRule{Kind: "daily", TimeZone: "UTC", Time: "09:30"}, before, nil)
	if _, err := s.Store.DB.Exec(`INSERT INTO workbench_automation_runs(id,automation_id,status,trigger,scheduled_at) VALUES
		('stale-queued','daily','queued','paper-import',?),('stale-running','daily','running','manual',?)`, before.Format(time.RFC3339), before.Format(time.RFC3339)); err != nil {
		t.Fatal(err)
	}
	current := automationTestTime(t, "2026-01-04T09:30:00Z")
	if err := s.Store.tickWorkbenchAutomations(ctx, time.Time{}, current, true); err != nil {
		t.Fatal(err)
	}
	once, err := readWorkbenchAutomation(ctx, s.Store.DB, "once")
	if err != nil || once.Status != "ended" || once.NextAt != nil {
		t.Fatalf("expired once rule should end without a run: %+v, %v", once, err)
	}
	daily, err := readWorkbenchAutomation(ctx, s.Store.DB, "daily")
	if err != nil || daily.NextAt == nil || !daily.NextAt.Equal(automationTestTime(t, "2026-01-05T09:30:00Z")) {
		t.Fatalf("restart failed to fast-forward daily rule: %+v, %v", daily, err)
	}
	runs, err := queryWorkbenchAutomationRuns(ctx, s.Store.DB, "ORDER BY r.rowid")
	if err != nil || len(runs) != 2 || runs[0].ID != "stale-queued" || runs[1].ID != "stale-running" || runs[0].Status != "interrupted" || runs[1].Status != "interrupted" {
		t.Fatalf("prior work was retried or backfilled: %+v, %v", runs, err)
	}
}

func TestWorkbenchAutomationSchedulerJitterAndOccurrenceDedup(t *testing.T) {
	s := testServer(t)
	ctx := t.Context()
	due := automationTestTime(t, "2026-01-01T09:30:00Z")
	insertWorkbenchAutomationFixture(t, s, "daily", workbenchAutomationRule{Kind: "daily", TimeZone: "UTC", Time: "09:30"}, due.Add(-time.Hour), nil)
	if err := s.Store.tickWorkbenchAutomations(ctx, due.Add(-time.Second), due.Add(150*time.Millisecond), false); err != nil {
		t.Fatal(err)
	}
	// Simulate the same occurrence being presented again after a clock change.
	if _, err := s.Store.DB.Exec("UPDATE workbench_automations SET next_at=? WHERE id='daily'", due.UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if err := s.Store.tickWorkbenchAutomations(ctx, due.Add(-time.Second), due.Add(200*time.Millisecond), false); err != nil {
		t.Fatal(err)
	}
	// Waking after a scheduled wall time is not an on-time timer delivery.
	nextDue := due.AddDate(0, 0, 1)
	if err := s.Store.tickWorkbenchAutomations(ctx, nextDue.Add(-time.Hour), nextDue.Add(100*time.Millisecond), false); err != nil {
		t.Fatal(err)
	}
	runs, err := queryWorkbenchAutomationRuns(ctx, s.Store.DB, "ORDER BY r.rowid")
	if err != nil || len(runs) != 1 || runs[0].Trigger != "schedule" || runs[0].ScheduledAt != due.Format(time.RFC3339) {
		t.Fatalf("normal jitter, suspend, or dedup handled incorrectly: %+v, %v", runs, err)
	}
	task, err := readWorkbenchAutomation(ctx, s.Store.DB, "daily")
	if err != nil || task.NextAt == nil || !task.NextAt.Equal(nextDue.AddDate(0, 0, 1)) {
		t.Fatalf("suspended occurrence wasn't skipped to next future date: %+v, %v", task, err)
	}
}

func TestWorkbenchAutomationImportCaptureAndScope(t *testing.T) {
	s := testServer(t)
	at := automationTestTime(t, "2026-01-01T08:00:00Z")
	rule := workbenchAutomationRule{Kind: "paper-import", TimeZone: "UTC"}
	insertWorkbenchAutomationFixture(t, s, "selected", rule, at, []string{"incoming"})
	insertWorkbenchAutomationFixture(t, s, "other", rule, at, []string{"other-paper"})
	if _, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library) VALUES ('incoming','pdf','论文','',0,?,?,'papers'),('book','epub','书','',0,?,?,'books')`, at.Format(time.RFC3339), at.Format(time.RFC3339), at.Format(time.RFC3339), at.Format(time.RFC3339)); err != nil {
		t.Fatal(err)
	}
	s.onWorkbenchPaperImported("incoming") // The scheduler is still stopped.
	if err := s.Store.tickWorkbenchAutomations(t.Context(), time.Time{}, at, true); err != nil {
		t.Fatal(err)
	}
	runs, err := queryWorkbenchAutomationRuns(t.Context(), s.Store.DB, "")
	if err != nil || len(runs) != 0 {
		t.Fatalf("startup replayed an import observed while stopped: %+v, %v", runs, err)
	}
	for _, doc := range []string{"book", "incoming", "incoming"} {
		if err := s.recordWorkbenchPaperImport(t.Context(), doc); err != nil {
			t.Fatal(err)
		}
	}
	runs, err = queryWorkbenchAutomationRuns(t.Context(), s.Store.DB, "")
	if err != nil || len(runs) != 1 || runs[0].AutomationID != "selected" || runs[0].documentID != "incoming" {
		t.Fatalf("import idempotence or selected library/document filters broken: %+v, %v", runs, err)
	}
}

func TestWorkbenchAutomationNeverUsesBackup(t *testing.T) {
	failure := errors.New("provider unavailable")
	primary := adapterFunc(func(context.Context, GenerateRequest, func(ProviderEvent) error) (GenerateResult, error) {
		return GenerateResult{}, failure
	})
	backup := adapterFunc(func(_ context.Context, _ GenerateRequest, send func(ProviderEvent) error) (GenerateResult, error) {
		t.Error("read-only automation silently called an alternate provider")
		if err := send(ProviderEvent{Text: "unwanted"}); err != nil {
			return GenerateResult{}, err
		}
		return GenerateResult{Text: "unwanted", FinishReason: "stop"}, nil
	})
	generation := GenerationService{primary: "api", connections: map[string]generationConnection{
		"api": {Adapter: primary, VerifiedText: true}, "text-api": {Adapter: backup, VerifiedText: true},
	}}
	if _, err := generation.Generate(t.Context(), AIInput{Chat: &chatInput{AutomationID: "task"}}, true, nil); !errors.Is(err, failure) {
		t.Fatalf("expected task's actual provider failure, got %v", err)
	}
}

func TestWorkbenchAutomationSearchSettingsDoNotRebindModel(t *testing.T) {
	config := AIConfig{
		Primary: "api",
		API:     APIConnection{URL: "https://model.example.test/v1", Key: "old-model-key"},
		Models:  map[string]string{"api": "test"},
	}
	task := workbenchAutomation{binding: automationConnectionBinding(config)}
	config.WebSearch = &WebSearchConfig{Provider: "keenable"}
	if !task.matchesConnection(config) {
		t.Fatal("changing search settings should not invalidate the scheduled model")
	}
	config.WebSearch = nil
	if !task.matchesConnection(config) {
		t.Fatal("removing search settings should not invalidate the scheduled model")
	}
	config.WebSearch = &WebSearchConfig{Provider: "keenable"}
	config.API.Key = "new-model-key"
	if task.matchesConnection(config) {
		t.Fatal("a configured search service must not authorize switching the model connection")
	}
}

func TestWorkbenchAutomationDispatchSkipsBusyReuseSession(t *testing.T) {
	piTestRuntime(t)
	s, _ := originalDocumentFixture(t)
	const tasks = "/api/workbench/automations"
	const sessions = "/api/chat-sessions"
	calls := make(chan chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		release := make(chan struct{})
		select {
		case calls <- release:
		case <-r.Context().Done():
			return
		}
		select {
		case <-release:
			writeAPIReply(w, "模型已完成回答")
		case <-r.Context().Done():
		}
	}))
	defer upstream.Close()
	ctx, cancel := context.WithCancel(t.Context())
	defer func() {
		cancel()
		s.workbenchAutomation.active.Wait()
	}()
	configureDocumentAPI(t, s, upstream.URL)

	awaitCall := func() chan struct{} {
		t.Helper()
		select {
		case release := <-calls:
			return release
		case <-time.After(5 * time.Second):
			t.Fatal("chat did not reach its provider")
			return nil
		}
	}
	create := func(path, body string) []byte {
		t.Helper()
		out := request(t, s, http.MethodPost, path, strings.NewReader(body))
		if out.Code != 201 {
			t.Fatalf("creating %s: got %d: %s", path, out.Code, out.Body)
		}
		return out.Body.Bytes()
	}
	createTask := func(name string) workbenchAutomation {
		t.Helper()
		return decodeBody[workbenchAutomation](t, create(tasks, jsonText(workbenchAutomationInput{
			Name: name, Prompt: "总结资料", Provider: "api", Model: "test", Libraries: []string{"papers"}, Target: "reuse",
			Rule: workbenchAutomationRule{Kind: "once", TimeZone: "UTC", At: "2099-01-01T12:00"},
		})))
	}
	scheduled := automationTestTime(t, "2099-01-01T12:00:00Z")
	enqueue := func(task workbenchAutomation) string {
		t.Helper()
		run := newWorkbenchAutomationRun(task.ID, "schedule", scheduled)
		scheduled = scheduled.Add(time.Minute)
		tx, err := s.Store.DB.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		if queued, err := enqueueWorkbenchAutomation(ctx, tx, run, run.ScheduledAt); !queued || err != nil {
			t.Fatalf("queueing %s: queued=%v, err=%v", task.Name, queued, err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
		return run.ID
	}
	expect := func(runID, status string) workbenchAutomationRun {
		t.Helper()
		runs, err := queryWorkbenchAutomationRuns(ctx, s.Store.DB, "WHERE r.id=?", runID)
		if err != nil || len(runs) != 1 || runs[0].Status != status {
			t.Fatalf("run %s: want %s, got %+v (%v)", runID, status, runs, err)
		}
		return runs[0]
	}
	finish := func(sessionID, runID string, release chan struct{}) {
		t.Helper()
		close(release)
		if run := awaitRunTest(t, s, ChatRun{ID: runID, SessionID: sessionID}); run.Status != "completed" {
			t.Fatalf("chat did not complete: %+v", run.ChatRun)
		}
		waitFor(t, func() bool {
			s.chatMu.Lock()
			defer s.chatMu.Unlock()
			return s.chatRuns[sessionID] == nil
		})
	}
	startManual := func(sessionID string) ChatRun {
		t.Helper()
		user := Message{Role: "user", Content: "手动聊天", Libraries: []string{"papers"}}
		run, status, err := s.startManagedSessionChat(ctx, ctx, sessionID, Document{}, s.aiConfig(), user, nil, "", nil, nil)
		if err != nil || status != 202 {
			t.Fatalf("starting manual chat: got %d: %v", status, err)
		}
		return run
	}

	oldestTask := createTask("复用已有会话")
	warmup := enqueue(oldestTask)
	s.dispatchWorkbenchAutomations(ctx)
	dedicated := expect(warmup, "running")
	finish(dedicated.SessionID, dedicated.ChatRunID, awaitCall())

	manual := startManual(dedicated.SessionID)
	releaseManual := awaitCall()
	for range maxConcurrentChats - 2 {
		session := decodeBody[ChatSession](t, create(sessions, `{"provider":"api"}`))
		startManual(session.ID)
		defer close(awaitCall())
	}

	oldest := enqueue(oldestTask)
	nextOccurrence := enqueue(oldestTask)
	second := enqueue(createTask("可立即运行"))
	third := enqueue(createTask("等待空闲名额"))
	s.dispatchWorkbenchAutomations(ctx)
	active := expect(second, "running")
	releaseSecond := awaitCall()
	expect(oldest, "queued")
	expect(nextOccurrence, "queued")
	s.dispatchWorkbenchAutomations(ctx)
	expect(third, "queued")

	finish(manual.SessionID, manual.ID, releaseManual)
	s.dispatchWorkbenchAutomations(ctx)
	resumed := expect(oldest, "running")
	if resumed.SessionID != manual.SessionID {
		t.Fatalf("oldest occurrence ran in %q instead of its dedicated session %q", resumed.SessionID, manual.SessionID)
	}
	expect(nextOccurrence, "queued")
	expect(third, "queued")
	finish(resumed.SessionID, resumed.ChatRunID, awaitCall())
	finish(active.SessionID, active.ChatRunID, releaseSecond)
}

func TestWorkbenchAutomationManagedTerminal(t *testing.T) {
	piTestRuntime(t)
	s, _ := originalDocumentFixture(t)
	const manualPrompt = "独立的手动轮次"
	type modelCall struct {
		webSearch bool
		reply     chan string
	}
	call := make(chan modelCall)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		body, _ := io.ReadAll(r.Body)
		prompt := string(body)
		for _, tool := range []string{"bash", "powershell", "write", "edit", "library_import"} {
			if strings.Contains(prompt, `"name":"`+tool+`"`) {
				t.Errorf("automation session exposed %s", tool)
			}
		}
		if strings.Contains(prompt, manualPrompt) {
			if !strings.Contains(prompt, "FIRST_ANSWER") {
				t.Error("manual follow-up did not receive the scheduled answer")
			}
		} else if strings.Contains(prompt, "FIRST_ANSWER") || strings.Contains(prompt, "MANUAL_ANSWER") {
			t.Error("automation reused old prompt evidence from a previous turn")
		}
		reply := make(chan string, 1)
		select {
		case call <- modelCall{webSearch: strings.Contains(string(body), `"name":"web_search"`), reply: reply}:
		case <-r.Context().Done():
			return
		}
		select {
		case text := <-reply:
			writeAPIReply(w, text)
		case <-r.Context().Done():
		}
	}))
	defer upstream.Close()
	configureDocumentAPI(t, s, upstream.URL)
	stop := s.StartWorkbenchAutomations(t.Context())
	defer stop()
	const path = "/api/workbench/automations"
	send := func(method, url, body string, status int, out any) string {
		t.Helper()
		res := request(t, s, method, url, strings.NewReader(body))
		if res.Code != status {
			t.Fatalf("%s %s: got %d, want %d: %s", method, url, res.Code, status, res.Body.String())
		}
		if out != nil {
			if err := json.Unmarshal(res.Body.Bytes(), out); err != nil {
				t.Fatal(err)
			}
		}
		return res.Body.String()
	}
	var task workbenchAutomation
	send("POST", path, `{"name":"自动总结","prompt":"总结论文库","provider":"api","model":"test","libraries":["papers"],"target":"reuse","rule":{"kind":"once","timeZone":"UTC","at":"2099-01-01T12:00"}}`, 201, &task)
	// Existing tasks may still have both switches turned off in the saved JSON.
	if _, err := s.Store.DB.Exec(`UPDATE workbench_automations
		SET body=json_set(body,'$.webSearch',json('false'),'$.saveOutput',json('false')) WHERE id=?`, task.ID); err != nil {
		t.Fatal(err)
	}
	url := path + "/" + task.ID
	start := func(wantWebSearch bool) (workbenchAutomationRun, chan string) {
		t.Helper()
		var queued workbenchAutomationRun
		send("POST", url+"/run", "", 202, &queued)
		var invocation modelCall
		select {
		case invocation = <-call:
		case <-time.After(5 * time.Second):
			t.Fatal("managed run did not reach the selected provider")
		}
		if invocation.webSearch != wantWebSearch {
			t.Fatalf("web search offered = %v, want %v", invocation.webSearch, wantWebSearch)
		}
		var runs []workbenchAutomationRun
		send("GET", url+"/runs", "", 200, &runs)
		run := runs[0]
		if run.ID != queued.ID || run.Status != "running" || run.SessionID == "" || run.ChatRunID == "" || run.UserMessageID == "" {
			t.Fatalf("run missing durable chat links or finished before provider: %+v", run)
		}
		assertAgentRunHasNoDeadline(t, s, run.SessionID, run.ChatRunID)
		return run, invocation.reply
	}
	finish := func(run workbenchAutomationRun, want string) {
		t.Helper()
		wire := send("GET", "/api/chat-sessions/"+run.SessionID+"/runs/"+run.ChatRunID+"/events", "", 200, nil)
		if !strings.Contains(wire, "event: "+want) {
			t.Fatalf("wanted terminal frame %s, got %s", want, wire)
		}
	}
	first, reply := start(false)
	send("POST", url+"/run", "", 409, nil)
	reply <- "FIRST_ANSWER"
	finish(first, "done")
	sessionPath := "/api/chat-sessions/" + first.SessionID
	var manual ChatRun
	send("POST", sessionPath+"/chat", jsonText(map[string]string{"provider": "api", "prompt": manualPrompt, "context": ""}), 202, &manual)
	if manual.SessionID != first.SessionID {
		t.Fatalf("manual follow-up opened a different session: %+v", manual)
	}
	select {
	case invocation := <-call:
		assertAgentRunHasNoDeadline(t, s, manual.SessionID, manual.ID)
		invocation.reply <- "MANUAL_ANSWER"
	case <-time.After(5 * time.Second):
		t.Fatal("manual follow-up did not reach the configured model")
	}
	finish(workbenchAutomationRun{SessionID: manual.SessionID, ChatRunID: manual.ID}, "done")
	var sessions []ChatSession
	send("GET", "/api/chat-sessions", "", 200, &sessions)
	if len(sessions) != 1 || !sessions[0].Automation || sessions[0].WorkDirectory != "" || sessions[0].WorkPermission != workReadOnly || sessions[0].WorkExtensions {
		t.Fatalf("manual follow-up changed task session identity or workspace access: %+v", sessions)
	}
	send("PATCH", sessionPath, `{"workPermission":"full-access"}`, 409, nil)
	send("PATCH", sessionPath, `{"workPermission":"default"}`, 409, nil)
	send("PATCH", sessionPath, `{"pinned":true,"workExtensions":true,"trustedDirectory":"/"}`, 409, nil)
	send("PATCH", sessionPath, `{"workDirectory":"/"}`, 409, nil)
	send("PATCH", sessionPath, `{"provider":"claude"}`, 409, nil)
	send("PATCH", sessionPath, `{"title":"自动总结记录"}`, 200, nil)
	var tasks []workbenchAutomation
	send("GET", path, "", 200, &tasks)
	if len(tasks) != 1 || tasks[0].NextAt == nil || task.NextAt == nil || !tasks[0].NextAt.Equal(*task.NextAt) {
		t.Fatalf("manual execution changed the next scheduled occurrence: %+v", tasks)
	}
	var paused workbenchAutomation
	send("PATCH", url, `{"enabled":false}`, 200, &paused)
	if paused.Status != "paused" || paused.NextAt != nil {
		t.Fatalf("pause kept an active schedule: %+v", paused)
	}
	var artifacts []workbenchArtifact
	send("GET", "/api/workbench/artifacts", "", 200, &artifacts)
	if len(artifacts) != 1 || artifacts[0].AutomationRunID != first.ID || artifacts[0].ChatRunID != first.ChatRunID {
		t.Fatalf("run reported success without saving the artifact and its links: %+v", artifacts)
	}
	if _, err := s.Store.DB.Exec(`CREATE TRIGGER reject_automation_artifact BEFORE INSERT ON workbench_artifacts BEGIN SELECT RAISE(ABORT,'storage error'); END`); err != nil {
		t.Fatal(err)
	}
	config := s.aiConfig()
	config.WebSearch = &WebSearchConfig{Provider: "keenable"}
	if err := s.writeAIConfig(config); err != nil {
		t.Fatal(err)
	}
	second, reply := start(true)
	if second.SessionID != first.SessionID || second.UserMessageID == first.UserMessageID {
		t.Fatalf("reuse did not keep the dedicated session with a distinct question: %+v", second)
	}
	reply <- "SECOND_ANSWER"
	finish(second, "error")
	send("POST", sessionPath+"/runs/"+second.ChatRunID+"/continue", "", 409, nil)
	var runs []workbenchAutomationRun
	send("GET", url+"/runs", "", 200, &runs)
	if len(runs) != 2 || runs[0].Status != "failed" || runs[1].Status != "completed" {
		t.Fatalf("provider return and persistence were conflated: %+v", runs)
	}
	var messages []Message
	send("GET", "/api/chat-sessions/"+first.SessionID+"/messages", "", 200, &messages)
	hasFollowUp := false
	for _, message := range messages {
		if message.Content == "SECOND_ANSWER" {
			t.Fatal("answer was committed despite artifact persistence failure")
		}
		hasFollowUp = hasFollowUp || message.Content == "MANUAL_ANSWER"
	}
	if !hasFollowUp {
		t.Fatal("the manual answer was not saved beside the automation run")
	}
	send("DELETE", url, "", 204, nil)
	send("POST", url+"/run", "", 404, nil)
	send("GET", "/api/chat-sessions", "", 200, &sessions)
	if len(sessions) != 1 || !sessions[0].Automation {
		t.Fatalf("deleting the task removed the session origin label: %+v", sessions)
	}
	send("GET", path+"/runs?sessionId="+first.SessionID, "", 200, &runs)
	if len(runs) != 2 || runs[0].ID != second.ID || runs[1].ID != first.ID {
		t.Fatalf("deleted automation lost history navigation: %+v", runs)
	}
	send("GET", "/api/workbench/artifacts", "", 200, &artifacts)
	if len(artifacts) != 1 || artifacts[0].AutomationRunID != first.ID {
		t.Fatalf("deleting automation discarded committed artifact: %+v", artifacts)
	}
}

func TestWorkbenchAutomationQueuedStartAfterSessionDelete(t *testing.T) {
	s := testServer(t)
	insertWorkbenchAutomationFixture(t, s, "reuse", workbenchAutomationRule{Kind: "daily", TimeZone: "UTC", Time: "09:30"}, time.Now(), nil)
	start := func() (bool, error) {
		job := &automationChatStart{task: workbenchAutomation{ID: "reuse", workbenchAutomationInput: workbenchAutomationInput{Target: "reuse"}}}
		job.task.SessionID = "gone"
		_, created, err := job.session(s.Store)
		return created, err
	}
	// The binding still names the missing session: no silent replacement.
	if _, err := s.Store.DB.Exec(`UPDATE workbench_automations SET session_id='gone' WHERE id='reuse'`); err != nil {
		t.Fatal(err)
	}
	if created, err := start(); err == nil || created {
		t.Fatal("a missing bound session was replaced:", created, err)
	}
	// Deleting the session cleared the binding after this start was queued.
	if _, err := s.Store.DB.Exec(`UPDATE workbench_automations SET session_id='' WHERE id='reuse'`); err != nil {
		t.Fatal(err)
	}
	if created, err := start(); err != nil || !created {
		t.Fatal("a start queued before the delete did not get a new session:", created, err)
	}
}
