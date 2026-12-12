package neoread

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"neoread.local/server/internal/diagnostics"
)

// Run the actual subprocess boundary without a platform-specific shell or DLL.
func init() {
	if os.Getenv("NEOREAD_LAYOUT_TEST_CHILD") == "telemetry" {
		if os.Getenv("ORT_DISABLE_TELEMETRY") != "1" {
			os.Exit(24)
		}
		os.Exit(0)
	}
	if os.Getenv("NEOREAD_LAYOUT_TEST_CHILD") == "1" {
		fmt.Println(`{"event":"diagnostic","stage":"onnx_load","status":"start"}`)
		fmt.Println(`{"event":"diagnostic","stage":"onnx_load","status":"failed","errorCode":"ERR_DLOPEN_FAILED","errorType":"Error","errorFingerprint":"0123456789abcdef"}`)
		fmt.Println(`{"event":"diagnostic","stage":"PRIVATE_PDF_TEXT","status":"failed"}`)
		fmt.Fprintln(os.Stderr, "[crashpad_client_win.cc:868] not connected")
		fmt.Fprintln(os.Stderr, "C:\\Users\\PRIVATE\\secret.pdf PRIVATE_PDF_TEXT")
		os.Exit(23)
	}
	if os.Getenv("NEOREAD_LAYOUT_TEST_CHILD") == "killed" {
		fmt.Println(`{"event":"diagnostic","stage":"page_inference","status":"start","page":2}`)
		if process, err := os.FindProcess(os.Getpid()); err == nil {
			_ = process.Kill()
		}
		select {}
	}
	// The parser dies drawing the first of these pages it was not told to skip.
	if bad := os.Getenv("NEOREAD_LAYOUT_TEST_RENDER_CRASH"); bad != "" {
		skipped := ""
		if i := slices.Index(os.Args, "--skip-render"); i >= 0 && i+1 < len(os.Args) {
			skipped = os.Args[i+1]
		}
		for _, page := range strings.Split(bad, ",") {
			if slices.Contains(strings.Split(skipped, ","), page) {
				continue
			}
			fmt.Printf(`{"event":"diagnostic","stage":"page_render","status":"start","page":%s}`+"\n", page)
			if process, err := os.FindProcess(os.Getpid()); err == nil {
				_ = process.Kill()
			}
			select {}
		}
		os.Exit(0)
	}
	if stage := os.Getenv("NEOREAD_LAYOUT_TEST_GPU_FAIL_STAGE"); stage != "" {
		if calls := os.Getenv("NEOREAD_LAYOUT_TEST_GPU_CALLS"); calls != "" {
			f, err := os.OpenFile(calls, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
			if err == nil {
				fmt.Fprintln(f, os.Getenv("NEOREAD_ORT_EP"))
				_ = f.Close()
			}
		}
		fmt.Printf(`{"event":"diagnostic","stage":%q,"status":"start","page":1}`+"\n", stage)
		if os.Getenv("NEOREAD_ORT_EP") != "cpu" {
			os.Exit(139)
		}
		os.Exit(0)
	}
}

func TestLayoutDisablesTelemetry(t *testing.T) {
	s := testServer(t)
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_NODE", executable)
	t.Setenv("NEOREAD_PROCESSOR", "unused-worker")
	t.Setenv("NEOREAD_LAYOUT_TEST_CHILD", "telemetry")
	// Override even an inherited setting that enables telemetry.
	t.Setenv("ORT_DISABLE_TELEMETRY", "0")
	if err := s.runLayout(context.Background(), Document{ID: "test-document"}, filepath.Join(s.Store.Root, "work"), 0, 0, &Processing{}); err != nil {
		t.Fatalf("PDF child did not receive disabled telemetry: %v", err)
	}
}

func TestLayoutFailureDiagnostics(t *testing.T) {
	s := testServer(t)
	directory := filepath.Join(s.Store.Root, "logs")
	logs, err := diagnostics.New(directory, "layout-test")
	if err != nil {
		t.Fatal(err)
	}
	s.SetDiagnostics(logs)
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_NODE", executable)
	t.Setenv("NEOREAD_PROCESSOR", "unused-worker")
	t.Setenv("NEOREAD_LAYOUT_TEST_CHILD", "1")
	err = s.runLayout(context.Background(), Document{ID: "test-document"}, filepath.Join(s.Store.Root, "work"), 0, 0, &Processing{})
	if err == nil {
		t.Fatal("child failure was lost")
	}
	if kind := errorKind(err); kind != ErrorLocalParse {
		t.Fatalf("a parser failure was classified as %q", kind)
	}
	files, _ := filepath.Glob(filepath.Join(directory, "*.jsonl"))
	var all strings.Builder
	for _, file := range files {
		b, _ := os.ReadFile(file)
		all.Write(b)
	}
	output := all.String()
	for _, want := range []string{"pdf.parse.start", "pdf.parse.spawned", "pdf.parse.stage", "pdf.parse.finish", "onnx_load", "ERR_DLOPEN_FAILED", `"exitCode":23`, "stderrFingerprint", "nativeDiagnostics", "crashpad_not_connected", `"exitCodeHex":"0x00000017"`, "runId", "test-document"} {
		if !strings.Contains(output, want) {
			t.Errorf("missing %s in %s", want, output)
		}
	}
	if strings.Contains(output, "PRIVATE") || strings.Contains(output, "secret.pdf") {
		t.Fatal("private child output leaked")
	}
}

func TestLayoutRecordsTheSignalThatEndedTheParser(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows reports a crash as an exit code")
	}
	s := testServer(t)
	directory := filepath.Join(s.Store.Root, "logs")
	logs, err := diagnostics.New(directory, "layout-test")
	if err != nil {
		t.Fatal(err)
	}
	s.SetDiagnostics(logs)
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_NODE", executable)
	t.Setenv("NEOREAD_PROCESSOR", "unused-worker")
	t.Setenv("NEOREAD_LAYOUT_TEST_CHILD", "killed")
	err = s.runLayout(context.Background(), Document{ID: "test-document"}, filepath.Join(s.Store.Root, "work"), 0, 0, &Processing{})
	if kind := errorKind(err); kind != ErrorLocalParse {
		t.Fatalf("a killed parser was classified as %q (%v)", kind, err)
	}
	files, _ := filepath.Glob(filepath.Join(directory, "*.jsonl"))
	var all strings.Builder
	for _, file := range files {
		b, _ := os.ReadFile(file)
		all.Write(b)
	}
	for _, want := range []string{`"signal":"killed"`, `"exitCode":-1`, `"stage":"page_inference"`} {
		if !strings.Contains(all.String(), want) {
			t.Errorf("missing %s in %s", want, all.String())
		}
	}
}

func TestLayoutSkipsPagesWhoseRenderingKillsTheParser(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the test child dies by signal")
	}
	for _, c := range []struct {
		name, bad string
		runs      int
		finishes  bool
	}{
		{"one page", "2", 2, true},
		{"as many pages as allowed", "2,5,9", 4, true},
		{"too many pages", "2,5,9,11", 4, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			s := testServer(t)
			directory := filepath.Join(s.Store.Root, "logs")
			logs, err := diagnostics.New(directory, "layout-test")
			if err != nil {
				t.Fatal(err)
			}
			s.SetDiagnostics(logs)
			executable, err := os.Executable()
			if err != nil {
				t.Fatal(err)
			}
			t.Setenv("NEOREAD_NODE", executable)
			t.Setenv("NEOREAD_PROCESSOR", "unused-worker")
			t.Setenv("NEOREAD_LAYOUT_TEST_RENDER_CRASH", c.bad)
			err = s.runLayout(context.Background(), Document{ID: "test-document"}, filepath.Join(s.Store.Root, "work"), 0, 0, &Processing{})
			if c.finishes && err != nil {
				t.Fatalf("the parse did not recover: %v", err)
			}
			if !c.finishes && errorKind(err) != ErrorLocalParse {
				t.Fatalf("an unrecoverable parse returned %v", err)
			}
			files, _ := filepath.Glob(filepath.Join(directory, "*.jsonl"))
			var all strings.Builder
			for _, file := range files {
				b, _ := os.ReadFile(file)
				all.Write(b)
			}
			if runs := strings.Count(all.String(), `"event":"pdf.parse.start"`); runs != c.runs {
				t.Fatalf("parser ran %d times, want %d: %s", runs, c.runs, all.String())
			}
			if c.finishes && !strings.Contains(all.String(), `"skipRenderPages":[`+c.bad+`]`) {
				t.Fatalf("the final run did not skip pages %s: %s", c.bad, all.String())
			}
		})
	}
}

func TestLayoutStderrBounded(t *testing.T) {
	w := &layoutStderr{}
	for i := 0; i < 100; i++ {
		_, _ = w.Write([]byte(strings.Repeat("private", 1000)))
	}
	if len(w.tail) > 16<<10 || w.total != 700000 || len(w.fingerprint()) != 16 {
		t.Fatal("stderr capture is unbounded or incomplete")
	}
}

func TestLayoutNativeDiagnosticsAcrossWrites(t *testing.T) {
	w := &layoutStderr{}
	// Deliberately split the Crashpad message across pipe reads.
	for _, part := range []string{"C:\\Users\\PRIVATE\\secret.pdf\n[crashpad_client_win.cc:868] not con", "nected\n", "Initializing session PRIVATE\n", "WebGPU EP preferred layout: 1\n", "Node(s) placed on [WebGpuExecutionProvider]. Number of nodes: 1107\n", "Session successfully initialized\n", strings.Repeat("PRIVATE", 20000), "\nFATAL ERROR: JavaScript heap out of memory"} {
		_, _ = w.Write([]byte(part))
	}
	codes := w.nativeCodes()
	for _, code := range []string{"crashpad_not_connected", "ort_session_initialize", "ort_webgpu_provider", "ort_webgpu_partition", "ort_session_ready", "node_fatal_error", "javascript_heap_oom"} {
		if !slices.Contains(codes, code) {
			t.Errorf("missing %s: %v", code, codes)
		}
	}
	if strings.Contains(strings.Join(codes, " "), "PRIVATE") || len(w.pending) > 4096 || len(w.tail) > 16<<10 {
		t.Fatal("unbounded or private diagnostic")
	}
	if !slices.Equal(codes, w.nativeCodes()) {
		t.Fatal("duplicate classification")
	}
	if layoutExitHex(4294930435) != "0xFFFF7003" || layoutExitHex(-1) != "" {
		t.Fatal("incorrect Windows exit code")
	}
}

func TestLayoutStderrSkipsONNXTraceAfterSessionReady(t *testing.T) {
	w := &layoutStderr{}
	_, _ = w.Write([]byte("[I:onnxruntime:, inference_session.cc:3094 Initialize] Session successfully initialized\n"))
	for range 1000 {
		_, _ = w.Write([]byte("[I:onnxruntime:, webgpu_context.cc:512 Run] Starting program; WebGPU EP \n"))
	}
	_, _ = w.Write([]byte("[E:onnxruntime:, bfc_arena.cc:359 AllocateRawInternal] bad_alloc\n"))
	codes, trace := w.nativeCodes(), w.nativeTrace()
	if slices.Contains(codes, "ort_webgpu_provider") || slices.Contains(trace, "webgpu_context.cc:512") {
		t.Fatalf("per-kernel trace classified after init: %v %v", codes, trace)
	}
	if !slices.Contains(codes, "native_bad_alloc") || trace[len(trace)-1] != "bfc_arena.cc:359" {
		t.Fatalf("failure after init lost: %v %v", codes, trace)
	}
}

func TestLayoutRuntimeFieldsRejectPrivateText(t *testing.T) {
	e := layoutDiagnostic{Stage: "session_create", Status: "start", NodeVersion: "24.21.0", ElectronVersion: "44.5.1", OnnxVersion: "1.30.0", RSSBytes: 123}
	if !e.valid() {
		t.Fatal("valid runtime fields rejected")
	}
	e.OnnxVersion = "PRIVATE_PATH"
	if e.valid() {
		t.Fatal("arbitrary runtime text accepted")
	}
	e.OnnxVersion = "1.30.0"
	e.RSSBytes = -1
	if e.valid() {
		t.Fatal("invalid memory accepted")
	}
}

func TestLayoutNativeSourceTrace(t *testing.T) {
	w := &layoutStderr{}
	for i := 0; i < 50; i++ {
		fmt.Fprintf(w, "[I:onnxruntime:, inference_session.cc:%d Initialize] PRIVATE C:\\Users\\private.pdf\n", i)
	}
	fmt.Fprintln(w, "[I:onnxruntime:, PRIVATE.cc:123 secret] PRIVATE")
	w.nativeCodes()
	trace := w.nativeTrace()
	if len(trace) != 32 || trace[31] != "inference_session.cc:49" || strings.Contains(strings.Join(trace, " "), "PRIVATE") {
		t.Fatalf("unsafe/unbounded trace: %v", trace)
	}
}

func TestLayoutFallsBackToCPUWhenGPUStageFails(t *testing.T) {
	for _, stage := range []string{"session_create", "page_inference", "page_ocr"} {
		t.Run(stage, func(t *testing.T) {
			s := testServer(t)
			hardwareGPU(t)
			directory := filepath.Join(s.Store.Root, "logs")
			logs, err := diagnostics.New(directory, "gpu-fallback-test")
			if err != nil {
				t.Fatal(err)
			}
			s.SetDiagnostics(logs)
			executable, err := os.Executable()
			if err != nil {
				t.Fatal(err)
			}
			calls := filepath.Join(t.TempDir(), "calls.txt")
			t.Setenv("NEOREAD_NODE", executable)
			t.Setenv("NEOREAD_PROCESSOR", "unused-worker")
			t.Setenv("NEOREAD_ORT_EP", "")
			t.Setenv("NEOREAD_LAYOUT_TEST_GPU_FAIL_STAGE", stage)
			t.Setenv("NEOREAD_LAYOUT_TEST_GPU_CALLS", calls)

			work := filepath.Join(s.Store.Root, "work")
			if err := s.runLayout(context.Background(), Document{ID: "doc-1"}, work, 0, 0, &Processing{}); err != nil {
				t.Fatalf("parse did not recover via CPU fallback on %s: %v", stage, err)
			}
			// Subsequent parses in the same server session go straight to CPU.
			if err := s.runLayout(context.Background(), Document{ID: "doc-2"}, work, 0, 0, &Processing{}); err != nil {
				t.Fatalf("subsequent CPU parse failed: %v", err)
			}
			recorded, err := os.ReadFile(calls)
			if err != nil {
				t.Fatal(err)
			}
			if got := strings.Fields(string(recorded)); !slices.Equal(got, []string{"auto", "cpu", "cpu"}) {
				t.Fatalf("unexpected provider sequence %v, want [auto cpu cpu]", got)
			}
			files, _ := filepath.Glob(filepath.Join(directory, "*.jsonl"))
			var all strings.Builder
			for _, file := range files {
				b, _ := os.ReadFile(file)
				all.Write(b)
			}
			if !strings.Contains(all.String(), `"event":"pdf.parse.gpu_fallback"`) {
				t.Fatalf("missing gpu_fallback diagnostic event in %s", all.String())
			}
		})
	}
}

func hardwareGPU(t *testing.T) {
	previous := detectDiscreteGPU
	detectDiscreteGPU = func() (bool, []string) { return true, nil }
	t.Cleanup(func() { detectDiscreteGPU = previous })
}

func TestLayoutUsesCPUWithoutDiscreteGPU(t *testing.T) {
	previous := detectDiscreteGPU
	detectDiscreteGPU = func() (bool, []string) { return false, []string{"Intel(R) UHD Graphics"} }
	t.Cleanup(func() { detectDiscreteGPU = previous })
	s := testServer(t)
	directory := filepath.Join(s.Store.Root, "logs")
	logs, err := diagnostics.New(directory, "no-discrete-gpu-test")
	if err != nil {
		t.Fatal(err)
	}
	s.SetDiagnostics(logs)
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	calls := filepath.Join(t.TempDir(), "calls.txt")
	t.Setenv("NEOREAD_NODE", executable)
	t.Setenv("NEOREAD_PROCESSOR", "unused-worker")
	t.Setenv("NEOREAD_ORT_EP", "")
	// The stub crashes unless it runs on CPU.
	t.Setenv("NEOREAD_LAYOUT_TEST_GPU_FAIL_STAGE", "page_inference")
	t.Setenv("NEOREAD_LAYOUT_TEST_GPU_CALLS", calls)
	work := filepath.Join(s.Store.Root, "work")
	for _, id := range []string{"doc-1", "doc-2"} {
		if err := s.runLayout(context.Background(), Document{ID: id}, work, 0, 0, &Processing{}); err != nil {
			t.Fatalf("%s: %v", id, err)
		}
	}
	recorded, err := os.ReadFile(calls)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Fields(string(recorded)); !slices.Equal(got, []string{"cpu", "cpu"}) {
		t.Fatalf("provider sequence %v, want [cpu cpu]", got)
	}
	files, _ := filepath.Glob(filepath.Join(directory, "*.jsonl"))
	var all strings.Builder
	for _, file := range files {
		b, _ := os.ReadFile(file)
		all.Write(b)
	}
	if n := strings.Count(all.String(), `"event":"pdf.parse.no_discrete_gpu"`); n != 1 {
		t.Fatalf("no_discrete_gpu events = %d, want 1", n)
	}
	if !strings.Contains(all.String(), "Intel(R) UHD Graphics") {
		t.Fatal("no_discrete_gpu must record the adapter names")
	}
	if strings.Contains(all.String(), "pdf.parse.gpu_fallback") {
		t.Fatal("missing discrete GPU must not go through the crash fallback")
	}
}
