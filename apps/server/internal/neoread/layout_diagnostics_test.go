package neoread

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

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
		fmt.Println(`{"event":"diagnostic","stage":"onnx_load","status":"failed","errorCode":"ERR_DLOPEN_FAILED","errorType":"Error","errorFingerprint":"0123456789abcdef","component":"onnxruntime_binding.node","windowsError":126,"windowsErrorSource":"message"}`)
		fmt.Println(`{"event":"diagnostic","stage":"onnx_load","status":"failed","component":"PRIVATE.dll"}`)
		fmt.Println(`{"event":"diagnostic","stage":"onnx_load","status":"failed","component":"canvas","windowsErrorSource":"PRIVATE"}`)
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
			if os.Getenv("NEOREAD_LAYOUT_TEST_GPU_HANG") == "1" {
				time.Sleep(time.Hour)
			}
			os.Exit(139)
		}
		if os.Getenv("NEOREAD_LAYOUT_TEST_CPU_FAIL") == "1" {
			os.Exit(1)
		}
		os.Exit(0)
	}
	if os.Getenv("NEOREAD_LAYOUT_TEST_SESSION_FALLBACK") == "1" {
		if f, err := os.OpenFile(os.Getenv("NEOREAD_LAYOUT_TEST_GPU_CALLS"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600); err == nil {
			fmt.Fprintln(f, os.Getenv("NEOREAD_ORT_EP"))
			_ = f.Close()
		}
		fmt.Println(`{"event":"diagnostic","stage":"session_create","status":"start"}`)
		if os.Getenv("NEOREAD_ORT_EP") != "cpu" {
			fmt.Println(`{"event":"gpu_fallback"}`)
			// CPU inference slower than the GPU limit must not be cut off.
			fmt.Println(`{"event":"diagnostic","stage":"page_inference","status":"start","page":1}`)
			time.Sleep(300 * time.Millisecond)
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
	if runtime.GOOS == "windows" {
		dir := filepath.Join(t.TempDir(), "PRIVATE-install")
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		custom := filepath.Join(dir, "NeoRead.exe")
		// Windows locks all hard links to the running test binary until exit.
		src, err := os.Open(executable)
		if err != nil {
			t.Fatal(err)
		}
		defer src.Close()
		dst, err := os.Create(custom)
		if err != nil {
			t.Fatal(err)
		}
		_, err = io.Copy(dst, src)
		if closeErr := dst.Close(); closeErr != nil {
			t.Fatal(closeErr)
		}
		if err != nil {
			t.Fatal(err)
		}
		t.Setenv("NEOREAD_NODE", custom)
	}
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
	if strings.Contains(err.Error(), "重新安装到默认位置") != (runtime.GOOS == "windows") {
		t.Fatalf("unexpected repair advice: %v", err)
	}
	if runtime.GOOS == "windows" {
		for _, want := range []string{`"installLocation":"custom"`, `"driveType":`, `"installPathLength":`, `"windowsError":126`, `"windowsErrorSource":"message"`} {
			if !strings.Contains(output, want) {
				t.Errorf("missing %s in %s", want, output)
			}
		}
	}
	for _, want := range []string{"pdf.parse.start", "pdf.parse.spawned", "pdf.parse.stage", "pdf.parse.finish", "onnx_load", "ERR_DLOPEN_FAILED", `"component":"onnxruntime_binding.node"`, `"exitCode":23`, "stderrFingerprint", "nativeDiagnostics", "crashpad_not_connected", `"exitCodeHex":"0x00000017"`, "runId", "test-document"} {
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

func TestLayoutInstallAdvice(t *testing.T) {
	root := t.TempDir()
	user, machine := filepath.Join(root, "PRIVATE", "Programs"), filepath.Join(root, "Program Files")
	for _, tc := range []struct{ exe, location string }{
		{filepath.Join(user, "neoread", "NeoRead.exe"), "default"},
		{filepath.Join(machine, "NeoRead", "NeoRead.exe"), "default"},
		{filepath.Join(root, "PRIVATE", "自定义", "NeoRead.exe"), "custom"},
		{filepath.Join(root, "electron.exe"), "unknown"},
	} {
		location := layoutInstallLocation(tc.exe, user, machine)
		if location != tc.location {
			t.Fatalf("got %s, want %s", location, tc.location)
		}
		install := layoutInstall{location: location, drive: "fixed", length: 42}
		e := layoutDiagnostic{Status: "failed", Component: "koffi.node", ErrorCode: "ERR_DLOPEN_FAILED", WindowsError: 5, WindowsErrorSource: "native"}
		message, fields := e.loaderFailure(install, nil)
		if strings.Contains(message, "重新安装到默认位置") != (location == "custom") {
			t.Errorf("%s: %q", location, message)
		}
		log := fmt.Sprint(fields)
		for _, want := range []string{"component koffi.node", "windowsError 5", "windowsErrorSource native", "installLocation " + location, "driveType fixed", "installPathLength 42"} {
			if !strings.Contains(log, want) {
				t.Errorf("missing %s in %s", want, log)
			}
		}
		e.ErrorCode = "ENOENT"
		if msg, _ := e.loaderFailure(install, nil); msg != "" {
			t.Errorf("unrelated error: %s", msg)
		}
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
			if stage == "page_ocr" {
				paddleOCR(t, s)
			}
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
			// GPU acceleration is now off, so later parses go straight to CPU.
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
			if status, err := s.readGPUStatus(); err != nil || status.Enabled || !status.Notice {
				t.Fatalf("GPU status after CPU recovery = %+v, %v; want disabled with notice", status, err)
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

// paddleOCR makes the parser run PaddleOCR (ONNX) for scanned pages.
func paddleOCR(t *testing.T, s *Server) {
	dir := s.ocrModelDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, artifact := range ocrArtifacts {
		if err := os.WriteFile(filepath.Join(dir, artifact.name), nil, 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Truncate(filepath.Join(dir, artifact.name), artifact.bytes); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Store.DB.Exec("INSERT INTO settings(key,value) VALUES('ocr.engine','paddle') ON CONFLICT(key) DO UPDATE SET value=excluded.value"); err != nil {
		t.Fatal(err)
	}
	if engine, _ := s.workerOCREnv(); engine != "paddle" {
		t.Fatalf("OCR engine %q, want paddle", engine)
	}
}

func TestSystemOCRIsNotAGPUStage(t *testing.T) {
	previous := gpuStageLimits
	gpuStageLimits.ocr = 20 * time.Millisecond
	t.Cleanup(func() { gpuStageLimits = previous })
	for _, engine := range []string{"system", "none"} {
		expired := make(chan struct{}, 1)
		w := newGPUWatchdog("auto", engine, func() { expired <- struct{}{} })
		w.stage("page_ocr")
		select {
		case <-expired:
			t.Fatalf("%s OCR was bounded by the GPU limit", engine)
		case <-time.After(100 * time.Millisecond):
		}
		w.stop()
		if layoutONNXStage("page_ocr", engine) {
			t.Fatalf("a crash in %s OCR must not count as a GPU failure", engine)
		}
	}
	if !layoutONNXStage("page_ocr", "paddle") {
		t.Fatal("PaddleOCR runs on ONNX")
	}
}

func TestLayoutRetriesHungGPUStageOnCPU(t *testing.T) {
	previous := gpuStageLimits
	gpuStageLimits.session, gpuStageLimits.firstInference, gpuStageLimits.inference, gpuStageLimits.ocr =
		50*time.Millisecond, 50*time.Millisecond, 50*time.Millisecond, 50*time.Millisecond
	t.Cleanup(func() { gpuStageLimits = previous })
	for _, stage := range []string{"session_create", "page_inference", "page_ocr"} {
		t.Run(stage, func(t *testing.T) {
			s := testServer(t)
			hardwareGPU(t)
			if stage == "page_ocr" {
				paddleOCR(t, s)
			}
			directory := filepath.Join(s.Store.Root, "logs")
			logs, err := diagnostics.New(directory, "gpu-timeout-test")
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
			t.Setenv("NEOREAD_LAYOUT_TEST_GPU_HANG", "1")
			t.Setenv("NEOREAD_LAYOUT_TEST_GPU_CALLS", calls)
			started := time.Now()
			if err := s.runLayout(context.Background(), Document{ID: "doc-1"}, filepath.Join(s.Store.Root, "work"), 0, 0, &Processing{}); err != nil {
				t.Fatalf("hung GPU stage did not recover on CPU: %v", err)
			}
			if elapsed := time.Since(started); elapsed > 20*time.Second {
				t.Fatalf("recovery took %v", elapsed)
			}
			recorded, _ := os.ReadFile(calls)
			if got := strings.Fields(string(recorded)); !slices.Equal(got, []string{"auto", "cpu"}) {
				t.Fatalf("provider sequence %v, want [auto cpu]", got)
			}
			if status, err := s.readGPUStatus(); err != nil || status.Enabled || !status.Notice {
				t.Fatalf("GPU status = %+v, %v; want disabled with notice", status, err)
			}
			files, _ := filepath.Glob(filepath.Join(directory, "*.jsonl"))
			var all strings.Builder
			for _, file := range files {
				b, _ := os.ReadFile(file)
				all.Write(b)
			}
			for _, want := range []string{`"event":"pdf.parse.gpu_fallback"`, `"reason":"timeout"`, `"event":"pdf.parse.gpu_disabled"`} {
				if !strings.Contains(all.String(), want) {
					t.Fatalf("missing %s in %s", want, all.String())
				}
			}
		})
	}
}

func TestLayoutKeepsGPUWhenCPUAlsoFails(t *testing.T) {
	s := testServer(t)
	hardwareGPU(t)
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	calls := filepath.Join(t.TempDir(), "calls.txt")
	t.Setenv("NEOREAD_NODE", executable)
	t.Setenv("NEOREAD_PROCESSOR", "unused-worker")
	t.Setenv("NEOREAD_ORT_EP", "")
	t.Setenv("NEOREAD_LAYOUT_TEST_GPU_FAIL_STAGE", "page_inference")
	t.Setenv("NEOREAD_LAYOUT_TEST_CPU_FAIL", "1")
	t.Setenv("NEOREAD_LAYOUT_TEST_GPU_CALLS", calls)
	work := filepath.Join(s.Store.Root, "work")
	for _, id := range []string{"doc-1", "doc-2"} {
		if err := s.runLayout(context.Background(), Document{ID: id}, work, 0, 0, &Processing{}); err == nil {
			t.Fatalf("%s: parse failing on CPU too reported success", id)
		}
	}
	recorded, _ := os.ReadFile(calls)
	if got := strings.Fields(string(recorded)); !slices.Equal(got, []string{"auto", "cpu", "auto", "cpu"}) {
		t.Fatalf("provider sequence %v, want [auto cpu auto cpu]", got)
	}
	if status, err := s.readGPUStatus(); err != nil || !status.Enabled || status.Notice {
		t.Fatalf("GPU status = %+v, %v; want still enabled without notice", status, err)
	}
}

func TestGPUWatchdogGivesTheFirstInferenceLonger(t *testing.T) {
	previous := gpuStageLimits
	gpuStageLimits.firstInference, gpuStageLimits.inference = time.Hour, 20*time.Millisecond
	t.Cleanup(func() { gpuStageLimits = previous })
	expired := make(chan struct{}, 1)
	w := newGPUWatchdog("auto", "none", func() { expired <- struct{}{} })
	defer w.stop()
	w.stage("page_inference")
	select {
	case <-expired:
		t.Fatal("first inference used the later-page limit")
	case <-time.After(100 * time.Millisecond):
	}
	w.stage("page_text")
	w.stage("page_inference")
	select {
	case <-expired:
	case <-time.After(5 * time.Second):
		t.Fatal("later inference never timed out")
	}
	if newGPUWatchdog("cpu", "paddle", func() {}) != nil {
		t.Fatal("CPU runs must not be bounded")
	}
}

func TestGPUAccelerationSetting(t *testing.T) {
	s := testServer(t)
	hardwareGPU(t)
	t.Setenv("NEOREAD_ORT_EP", "")
	get := func() string {
		w := request(t, s, "GET", "/api/gpu", nil)
		if w.Code != 200 {
			t.Fatalf("GET /api/gpu = %d %s", w.Code, w.Body)
		}
		return strings.TrimSpace(w.Body.String())
	}
	if got := get(); got != `{"supported":true,"enabled":true,"notice":false}` {
		t.Fatalf("default status %s", got)
	}
	if w := request(t, s, "POST", "/api/gpu", strings.NewReader(`{"action":"disable"}`)); w.Code != 200 || s.layoutORTProvider() != "cpu" {
		t.Fatalf("disable = %d %s, provider %s", w.Code, w.Body, s.layoutORTProvider())
	}
	s.disableGPUAfterFallback("run", "doc")
	if got := get(); got != `{"supported":true,"enabled":false,"notice":true}` {
		t.Fatalf("after fallback %s", got)
	}
	if w := request(t, s, "POST", "/api/gpu", strings.NewReader(`{"action":"dismiss"}`)); w.Code != 200 {
		t.Fatalf("dismiss = %d", w.Code)
	}
	if w := request(t, s, "POST", "/api/gpu", strings.NewReader(`{"action":"enable"}`)); w.Code != 200 || s.layoutORTProvider() != "auto" {
		t.Fatalf("enable = %d %s, provider %s", w.Code, w.Body, s.layoutORTProvider())
	}
	if got := get(); got != `{"supported":true,"enabled":true,"notice":false}` {
		t.Fatalf("after enable %s", got)
	}
	previous := detectDiscreteGPU
	detectDiscreteGPU = func() (bool, []string) { return false, nil }
	t.Cleanup(func() { detectDiscreteGPU = previous })
	if got := get(); got != `{"supported":false,"reason":"no_discrete_gpu","enabled":false,"notice":false}` {
		t.Fatalf("without discrete GPU %s", got)
	}
	if w := request(t, s, "POST", "/api/gpu", strings.NewReader(`{"action":"enable"}`)); w.Code != 409 {
		t.Fatalf("enable without discrete GPU = %d", w.Code)
	}
	gpuPlatform = false
	if got := get(); got != `{"supported":false,"reason":"platform","enabled":false,"notice":false}` || s.layoutORTProvider() != "cpu" {
		t.Fatalf("on Linux %s, provider %s", got, s.layoutORTProvider())
	}
}

func TestLayoutRemembersInProcessGPUFallback(t *testing.T) {
	previous := gpuStageLimits
	gpuStageLimits.firstInference, gpuStageLimits.inference = 50*time.Millisecond, 50*time.Millisecond
	t.Cleanup(func() { gpuStageLimits = previous })
	for _, probe := range []bool{false, true} {
		t.Run(fmt.Sprint("probe=", probe), func(t *testing.T) {
			s := testServer(t)
			hardwareGPU(t)
			executable, err := os.Executable()
			if err != nil {
				t.Fatal(err)
			}
			calls := filepath.Join(t.TempDir(), "calls.txt")
			t.Setenv("NEOREAD_NODE", executable)
			t.Setenv("NEOREAD_PROCESSOR", "unused-worker")
			t.Setenv("NEOREAD_ORT_EP", "")
			t.Setenv("NEOREAD_LAYOUT_TEST_SESSION_FALLBACK", "1")
			t.Setenv("NEOREAD_LAYOUT_TEST_GPU_CALLS", calls)
			if probe {
				s.runCachedScanProbe(context.Background(), Document{ID: "doc-1", Type: "pdf"}, executable, "unused-worker", 1)
			} else if err := s.runLayout(context.Background(), Document{ID: "doc-1"}, filepath.Join(s.Store.Root, "work"), 0, 0, &Processing{}); err != nil {
				t.Fatal(err)
			}
			if status, err := s.readGPUStatus(); err != nil || status.Enabled || !status.Notice {
				t.Fatalf("GPU status = %+v, %v; want disabled with notice", status, err)
			}
			if s.layoutORTProvider() != "cpu" {
				t.Fatal("the next parse must skip WebGPU")
			}
			// The slow CPU inference after the fallback ran to completion.
			if recorded, _ := os.ReadFile(calls); !slices.Equal(strings.Fields(string(recorded)), []string{"auto"}) {
				t.Fatalf("provider sequence %q, want one run", recorded)
			}
		})
	}
}

func TestScanProbeRetriesHungGPUStageOnCPU(t *testing.T) {
	previous := gpuStageLimits
	gpuStageLimits.firstInference = 50 * time.Millisecond
	t.Cleanup(func() { gpuStageLimits = previous })
	s := testServer(t)
	hardwareGPU(t)
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	calls := filepath.Join(t.TempDir(), "calls.txt")
	t.Setenv("NEOREAD_ORT_EP", "")
	t.Setenv("NEOREAD_LAYOUT_TEST_GPU_FAIL_STAGE", "page_inference")
	t.Setenv("NEOREAD_LAYOUT_TEST_GPU_HANG", "1")
	t.Setenv("NEOREAD_LAYOUT_TEST_GPU_CALLS", calls)
	s.runCachedScanProbe(context.Background(), Document{ID: "doc-1", Type: "pdf"}, executable, "unused-worker", 1)
	recorded, _ := os.ReadFile(calls)
	if got := strings.Fields(string(recorded)); !slices.Equal(got, []string{"auto", "cpu"}) {
		t.Fatalf("provider sequence %v, want [auto cpu]", got)
	}
	if status, err := s.readGPUStatus(); err != nil || status.Enabled || !status.Notice {
		t.Fatalf("GPU status = %+v, %v; want disabled with notice", status, err)
	}
}

// hardwareGPU simulates macOS or Windows with a discrete GPU.
func hardwareGPU(t *testing.T) {
	gpuMachine(t, true, nil)
}

func gpuMachine(t *testing.T, discrete bool, adapters []string) {
	previous, platform := detectDiscreteGPU, gpuPlatform
	detectDiscreteGPU = func() (bool, []string) { return discrete, adapters }
	gpuPlatform = true
	t.Cleanup(func() { detectDiscreteGPU, gpuPlatform = previous, platform })
}

func TestLayoutUsesCPUWithoutDiscreteGPU(t *testing.T) {
	gpuMachine(t, false, []string{"Intel(R) UHD Graphics"})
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

// A driver fault during Windows adapter detection must leave layout on CPU,
// not crash processing or every later /api/gpu request.
func TestGPUDetectionPanicFallsBackToCPU(t *testing.T) {
	found, adapters := recoverGPUDetection(func() (bool, []string) { panic("invalid memory address or nil pointer dereference") })
	if found || adapters != nil {
		t.Fatalf("panicking detection = %v %v, want no discrete GPU", found, adapters)
	}
	found, adapters = recoverGPUDetection(func() (bool, []string) { return true, []string{"NVIDIA"} })
	if !found || len(adapters) != 1 {
		t.Fatalf("working detection = %v %v", found, adapters)
	}
}
