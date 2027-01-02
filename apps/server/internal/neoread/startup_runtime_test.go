package neoread

import (
	"context"
	"neoread.local/server/internal/diagnostics"
	"neoread.local/server/internal/runtimeenv"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestThemeAvailableBeforeRecovery(t *testing.T) {
	s := testServer(t)
	_, err := s.Store.DB.Exec(`INSERT OR REPLACE INTO settings(key,value) VALUES('neoread','{"appearance":"dark"}')`)
	if err != nil {
		t.Fatal(err)
	}
	ready := make(chan struct{})
	s.processingInitialized = ready
	if err := s.PrepareStartupSettings(); err != nil {
		t.Fatal(err)
	}
	// Hold the only DB connection as recovery would; startup theme uses snapshot.
	connection, err := s.Store.DB.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	result := request(t, s, "GET", "/api/settings?startup=1", nil)
	connection.Close()
	if result.Code != 200 || !strings.Contains(result.Body.String(), "dark") {
		t.Fatal(result.Body.String())
	}
	if result := request(t, s, "GET", "/api/documents", nil); result.Code != 200 {
		t.Fatal(result.Code)
	}
	done := make(chan int, 1)
	go func() { done <- request(t, s, "PUT", "/api/preferences/library", strings.NewReader(`{}`)).Code }()
	select {
	case <-done:
		t.Fatal("library API raced recovery")
	case <-time.After(20 * time.Millisecond):
	}
	close(ready)
	select {
	case code := <-done:
		if code != 200 {
			t.Fatal(code)
		}
	case <-time.After(time.Second):
		t.Fatal("library remained blocked")
	}
}
func TestDesktopRuntimeRequiresAuthenticationAndValidStage(t *testing.T) {
	for _, key := range []string{"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy"} {
		t.Setenv(key, os.Getenv(key))
	}
	previous := runtimeenv.Default
	runtimeenv.Default = runtimeenv.New(true)
	t.Cleanup(func() { runtimeenv.Default.Stop(); runtimeenv.Default = previous })
	s := testServer(t)
	r := httptest.NewRequest("POST", "http://127.0.0.1:17840/api/desktop-runtime/network", strings.NewReader(`{"HTTPS_PROXY":"http://127.0.0.1:7890"}`))
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	if w.Code != 401 {
		t.Fatal(w.Code)
	}
	if result := request(t, s, "POST", "/api/desktop-runtime/network", strings.NewReader(`{"HOME":"injected"}`)); result.Code != 400 {
		t.Fatal(result.Code)
	}
	if result := request(t, s, "POST", "/api/desktop-runtime/network", strings.NewReader(`{"HTTPS_PROXY":"http://127.0.0.1:7890"}`)); result.Code != 200 {
		t.Fatal(result.Code)
	}
	if os.Getenv("HTTPS_PROXY") != "http://127.0.0.1:7890" {
		t.Fatal("proxy not applied")
	}
	if result := request(t, s, "POST", "/api/desktop-runtime/network", strings.NewReader(`{"HTTPS_PROXY":"http://127.0.0.1:7891"}`)); result.Code != 400 {
		t.Fatal("accepted duplicate", result.Code)
	}
}
func startWithEPUBHistory(t *testing.T, s *Server) func() {
	t.Helper()
	logs, err := diagnostics.New(t.TempDir(), "startup")
	if err != nil {
		t.Fatal(err)
	}
	s.SetDiagnostics(logs)
	stop := s.StartProcessingAsync(t.Context())
	t.Cleanup(stop)
	select {
	case <-s.processingInitialized:
	case <-time.After(5 * time.Second):
		t.Fatal("processing initialization did not finish")
	}
	return stop
}

func TestAsyncProcessingIsolatesBadEPUBQueueHead(t *testing.T) {
	s := testServer(t)
	const bad = `{"enabled":true,"pagesDone":"invalid"}`
	_, err := s.Store.DB.Exec(`
		INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library)
		VALUES ('bad','epub','Bad','',1,'','','books'),('good','epub','Good','',1,'','','books');
		INSERT INTO document_processing(document_id,phase,status,body) VALUES
		('bad','translating','queued',?),
		('good','translating','queued','{"documentId":"good","enabled":true,"status":"queued"}')`, bad)
	if err != nil {
		t.Fatal(err)
	}
	stop := startWithEPUBHistory(t, s)
	var status, body string
	if err := s.Store.DB.QueryRow("SELECT status,body FROM document_processing WHERE document_id='bad'").Scan(&status, &body); err != nil || status != "failed" || body != bad {
		t.Fatalf("bad row: %s %s %v", status, body, err)
	}
	p, err := s.Store.processing("good")
	if err != nil || !p.EPUBManual || p.Status != "paused" {
		t.Fatalf("healthy migration: %+v %v", p, err)
	}
	// No chapter files exist: the real translation worker must pick up and fail this job.
	p.Enabled, p.Status, p.Translating.Status = true, "queued", "queued"
	if err := s.Store.saveProcessing(p); err != nil {
		t.Fatal(err)
	}
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		p, err = s.Store.processing("good")
		if err != nil || time.Now().After(deadline) {
			t.Fatalf("worker did not process the next job: %+v %v", p, err)
		}
		if p.Status == "failed" {
			break
		}
	}
	stop()
	events := exportedDiagnosticEvents(t, s.Diagnostics, s.Store.Root)
	if len(events["startup.processing_ready"]) != 1 || len(events["startup.processing_failed"]) != 0 {
		t.Fatal("expected successful startup after isolation")
	}
}

func TestAsyncProcessingMigrationFailureRejectsWrites(t *testing.T) {
	s := testServer(t)
	_, err := s.Store.DB.Exec(`
		INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library)
		VALUES ('doc','epub','Book','',1,'','','books');
		INSERT INTO document_processing(document_id,phase,status,body)
		VALUES ('doc','translating','running','{"enabled":true,"pagesDone":"invalid"}');
		CREATE TRIGGER reject_quarantine AFTER UPDATE OF status ON document_processing
		BEGIN SELECT RAISE(ABORT,'write failed'); END`)
	if err != nil {
		t.Fatal(err)
	}
	secret := sessionTestConnector(t, s)
	stop := startWithEPUBHistory(t, s)
	stop()
	var status string
	if err := s.Store.DB.QueryRow("SELECT status FROM document_processing WHERE document_id='doc'").Scan(&status); err != nil || status != "running" {
		t.Fatalf("migration did not roll back: %s %v", status, err)
	}
	if w := request(t, s, "PUT", "/api/preferences/library", strings.NewReader(`{}`)); w.Code != 503 {
		t.Fatalf("API returned %d", w.Code)
	}
	if w := bridgeRequest(s, "POST", "/v1/import", secret, nil, ""); w.Code != 503 {
		t.Fatalf("connector returned %d", w.Code)
	}
	events := exportedDiagnosticEvents(t, s.Diagnostics, s.Store.Root)
	if len(events["startup.processing_failed"]) != 1 || len(events["startup.processing_ready"]) != 0 {
		t.Fatal("expected startup failure without a ready event")
	}
}

func TestAsyncProcessingStopsBeforeStoreClosure(t *testing.T) {
	s := testServer(t)
	ctx, cancel := context.WithCancel(context.Background())
	stop := s.StartProcessingAsync(ctx)
	cancel()
	done := make(chan struct{})
	go func() { stop(); close(done) }()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("workers did not stop")
	}
	// idempotent stop is safe for error and shutdown paths.
	stop()
}
