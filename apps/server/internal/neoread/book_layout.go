package neoread

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"neoread.local/server/internal/runtimeenv"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The adapter list does not change while the server runs.
var detectDiscreteGPU = sync.OnceValues(func() (bool, []string) { return recoverGPUDetection(discreteGPU) })

// recoverGPUDetection treats a panic in adapter detection as no discrete GPU:
// detection talks to graphics drivers through raw COM calls, and a failure
// there must fall back to CPU instead of taking the server down. Without this,
// OnceValues would also replay the panic on every later call.
func recoverGPUDetection(detect func() (bool, []string)) (found bool, adapters []string) {
	defer func() {
		if recover() != nil {
			found, adapters = false, nil
		}
	}()
	return detect()
}

// Parse long chapters in bounded worker runs, continuing automatically.
const bookLayoutPages = 30

const layoutIdleTimeout = 30 * time.Minute

var errLayoutIdle = generationError(ErrorTimeout, "PDF 解析长时间无进展")

type PageRange struct {
	From int `json:"fromPage"`
	To   int `json:"toPage"`
}

// runLayout parses the PDF into work. from and to bound a book chapter; zero
// parses the whole document. A nil p runs without reporting page progress.
func (s *Server) runLayout(ctx context.Context, d Document, work string, from, to int, p *Processing) error {
	return s.runLayoutWithIdleTimeout(ctx, d, work, from, to, p, layoutIdleTimeout)
}

// A native crash while drawing one page must not cost the whole document:
// the parse runs again without rendering that page, which then keeps only
// its text. A document gets at most this many such pages.
const maxLayoutSkippedPages = 3

// layoutORTProvider picks the provider for a new parse: CPU when forced, on
// Linux, on Windows without a discrete GPU, or when the user turned GPU
// acceleration off.
func (s *Server) layoutORTProvider() string {
	if os.Getenv("NEOREAD_ORT_EP") == "cpu" {
		return "cpu"
	}
	if supported, reason, adapters := gpuSupport(); !supported {
		if reason == "no_discrete_gpu" && s.gpuAbsenceLogged.CompareAndSwap(false, true) {
			s.diagnosticEvent(slog.LevelInfo, "pdf.parse.no_discrete_gpu", "adapters", adapters)
		}
		return "cpu"
	}
	if !s.gpuAccelerationEnabled() {
		return "cpu"
	}
	return "auto"
}

// layoutONNXStage reports a stage that runs ONNX, and so WebGPU when enabled.
// OCR counts only for PaddleOCR; Apple's system OCR does not use ONNX.
func layoutONNXStage(stage, ocrEngine string) bool {
	return stage == "session_create" || stage == "page_inference" || (stage == "page_ocr" && ocrEngine == "paddle")
}

// runLayoutWithIdleTimeout retries a run that failed or hung on the GPU once
// on CPU; when CPU succeeds, GPU acceleration is turned off for later parses.
// The worker may also fall back on its own when WebGPU session creation
// throws; a successful parse after that turns GPU acceleration off too.
func (s *Server) runLayoutWithIdleTimeout(ctx context.Context, d Document, work string, from, to int, p *Processing, idleTimeout time.Duration) error {
	skip := []int{}
	ortProvider := s.layoutORTProvider()
	fellBack := ""
	recovered := false
	for {
		runID := id()
		crashed, fallbackCPU, err := s.runLayoutOnce(ctx, runID, d, work, from, to, p, idleTimeout, skip, ortProvider, &recovered)
		if fallbackCPU {
			ortProvider, fellBack = "cpu", runID
			continue
		}
		if crashed == 0 || len(skip) == maxLayoutSkippedPages {
			if err == nil && (fellBack != "" || recovered) {
				if fellBack == "" {
					fellBack = runID
				}
				s.disableGPUAfterFallback(fellBack, d.ID)
			}
			return err
		}
		skip = append(skip, crashed)
	}
}

// runLayoutOnce runs the parser process once. crashed is the page whose
// rendering killed it, or zero for any other outcome; fallbackCPU reports a
// GPU session/inference failure or timeout that should be retried on CPU.
// recovered is set when the worker itself switched from WebGPU to CPU.
func (s *Server) runLayoutOnce(ctx context.Context, runID string, d Document, work string, from, to int, p *Processing, idleTimeout time.Duration, skip []int, ortProvider string, recovered *bool) (crashed int, fallbackCPU bool, result error) {
	started := time.Now()
	lastStage := "prepare"
	lastPage := 0
	exitCode := -1
	signal := ""
	stderr := &layoutStderr{}
	engine, modelDir := s.workerOCREnv()
	s.diagnosticEvent(slog.LevelInfo, "pdf.parse.start", "runId", runID, "documentId", d.ID, "fromPage", from, "toPage", to, "ocrEngine", engine, "ortProvider", ortProvider, "skipRenderPages", skip)
	defer func() {
		level := slog.LevelInfo
		outcome := "complete"
		if result != nil {
			level = slog.LevelError
			outcome = "failed"
		}
		s.diagnosticEvent(level, "pdf.parse.finish", "runId", runID, "documentId", d.ID,
			"stage", lastStage, "page", lastPage, "outcome", outcome, "ortProvider", ortProvider, "exitCode", exitCode, "signal", signal,
			"fromPage", from, "toPage", to,
			"exitCodeHex", layoutExitHex(exitCode), "nativeDiagnostics", stderr.nativeCodes(), "nativeTrace", stderr.nativeTrace(),
			"durationMs", time.Since(started).Milliseconds(), "stderrBytes", stderr.total,
			"stderrFingerprint", stderr.fingerprint(), "stderrTruncated", stderr.total > int64(len(stderr.tail)),
			"canceled", ctx.Err() != nil)
	}()
	worker := os.Getenv("NEOREAD_PROCESSOR")
	node := os.Getenv("NEOREAD_NODE")
	if worker == "" || node == "" {
		return 0, false, generationError(ErrorLocalParse, "本地解析程序未启动，请重新构建并打开 NeoRead")
	}
	if err := os.RemoveAll(work); err != nil {
		return 0, false, generationError(ErrorSave, "无法清理未完成的解析")
	}
	// A long scan can take hours while making steady page progress. Bound
	// inactivity instead of total runtime, while retaining caller cancellation.
	child, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	idle := time.AfterFunc(idleTimeout, func() { cancel(errLayoutIdle) })
	defer idle.Stop()
	gpu := newGPUWatchdog(ortProvider, engine, func() { cancel(errGPUStageTimeout) })
	defer gpu.stop()
	args := []string{worker, "--input", s.Store.File(d), "--output", work}
	if from > 0 {
		args = append(args, "--from-page", strconv.Itoa(from), "--to-page", strconv.Itoa(to))
	}
	if len(skip) > 0 {
		pages := make([]string, len(skip))
		for i, page := range skip {
			pages[i] = strconv.Itoa(page)
		}
		args = append(args, "--skip-render", strings.Join(pages, ","))
	}
	cmd := runtimeenv.CommandContext(child, node, args...)
	// Disable ONNX telemetry before loading native modules to avoid its exit-time teardown crash.
	cmd.Env = append(os.Environ(), "ELECTRON_RUN_AS_NODE=1", "NODE_USE_ENV_PROXY=1", "ORT_DISABLE_TELEMETRY=1",
		"NEOREAD_ORT_EP="+ortProvider, "NEOREAD_OCR_ENGINE="+engine, "NEOREAD_OCR_MODEL_DIR="+modelDir)
	cmd.WaitDelay = 3 * time.Second
	cmd.Dir = s.Store.Root
	cmd.Stderr = stderr
	out, err := cmd.StdoutPipe()
	if err != nil {
		return 0, false, generationError(ErrorLocalParse, "无法启动本地 PDF 解析程序")
	}
	lastStage = "process_start"
	if err = cmd.Start(); err != nil {
		return 0, false, generationError(ErrorLocalParse, "无法启动本地 PDF 解析程序")
	}
	lastStage = "bootstrap"
	s.diagnosticEvent(slog.LevelInfo, "pdf.parse.spawned", "runId", runID, "documentId", d.ID, "pid", cmd.Process.Pid)
	scan := bufio.NewScanner(out)
	scan.Buffer(make([]byte, 4096), 1<<20)
	var saveErr error
	var loaderMessage string
	for scan.Scan() {
		var event layoutDiagnostic
		if json.Unmarshal(scan.Bytes(), &event) != nil {
			continue
		}
		switch event.Event {
		case "diagnostic":
			if !event.valid() {
				continue
			}
			idle.Reset(idleTimeout)
			if event.Status == "start" {
				gpu.stage(event.Stage)
			}
			lastStage, lastPage = event.Stage, event.Page
			level := slog.LevelInfo
			fields := []any{"runId", runID, "documentId", d.ID,
				"stage", event.Stage, "status", event.Status, "page", event.Page,
				"durationMs", event.DurationMs, "errorType", event.ErrorType,
				"errorCode", event.ErrorCode, "errorFingerprint", event.ErrorFingerprint,
				"onnxVersion", event.OnnxVersion, "nodeVersion", event.NodeVersion, "electronVersion", event.ElectronVersion,
				"rssBytes", event.RSSBytes, "heapUsedBytes", event.HeapUsedBytes,
				"externalBytes", event.ExternalBytes, "freeMemoryBytes", event.FreeMemoryBytes,
				"totalMemoryBytes", event.TotalMemoryBytes}
			if event.Status == "failed" {
				level = slog.LevelError
				if event.Component != "" || event.ErrorCode == "ERR_DLOPEN_FAILED" {
					loaderMessage, fields = event.loaderFailure(layoutInstallInfo(node), fields)
				}
			}
			s.diagnosticEvent(level, "pdf.parse.stage", fields...)
			continue
		case "gpu_fallback":
			if ortProvider != "cpu" && !*recovered {
				*recovered = true
				s.diagnosticEvent(slog.LevelWarn, "pdf.parse.gpu_fallback", "runId", runID, "documentId", d.ID,
					"reason", "session_error", "stage", lastStage, "page", lastPage)
			}
			// The worker now runs on CPU; GPU stage limits no longer apply.
			gpu.stop()
			gpu = nil
			continue
		case "scan":
			if event.validScan() {
				idle.Reset(idleTimeout)
				s.recordScan(runID, d.ID, event)
			}
			continue
		case "page":
			if event.Page < 1 || event.Total < event.Page {
				continue
			}
			idle.Reset(idleTimeout)
			if p == nil {
				continue
			}
			p.PagesDone, p.PagesTotal = event.Page, event.Total
			p.Detail = fmt.Sprintf("已解析 %d / %d 页", event.Page, event.Total)
			if from > 0 {
				p.PagesDone, p.PagesTotal = event.Page-from+1, min(to, event.Total)-from+1
				p.Detail = fmt.Sprintf("正在解析本章 · %d / %d 页", p.PagesDone, p.PagesTotal)
			}
		default:
			continue
		}
		if saveErr = s.Store.saveProcessing(*p); saveErr != nil {
			cancel(nil)
			break
		}
	}
	if scan.Err() != nil {
		cancel(nil)
	}
	err = cmd.Wait()
	if cmd.ProcessState != nil {
		exitCode = cmd.ProcessState.ExitCode()
		signal = layoutSignal(cmd.ProcessState)
	}
	if errors.Is(context.Cause(child), errLayoutIdle) {
		lastStage = "timeout"
		return 0, false, errLayoutIdle
	}
	if errors.Is(context.Cause(child), errGPUStageTimeout) {
		s.diagnosticEvent(slog.LevelWarn, "pdf.parse.gpu_fallback", "runId", runID, "documentId", d.ID,
			"reason", "timeout", "stage", lastStage, "page", lastPage)
		lastStage = "gpu_timeout"
		return 0, true, generationError(ErrorLocalParse, "PDF 解析未完成。请检查文件，或重新构建或安装 NeoRead 后重试")
	}
	if ctx.Err() != nil {
		return 0, false, ctx.Err()
	}
	if saveErr != nil {
		return 0, false, generationError(ErrorSave, "无法保存解析进度")
	}
	if err != nil || scan.Err() != nil {
		if loaderMessage != "" {
			return 0, false, generationError(ErrorLocalParse, loaderMessage)
		}
		if scan.Err() == nil && lastStage == "page_render" && layoutCrashed(signal, exitCode) {
			crashed = lastPage
		} else if ortProvider != "cpu" && layoutONNXStage(lastStage, engine) {
			fallbackCPU = true
			s.diagnosticEvent(slog.LevelWarn, "pdf.parse.gpu_fallback", "runId", runID, "documentId", d.ID,
				"reason", "crash", "stage", lastStage, "page", lastPage, "exitCode", exitCode, "exitCodeHex", layoutExitHex(exitCode), "signal", signal)
		}
		return crashed, fallbackCPU, generationError(ErrorLocalParse, "PDF 解析未完成。请检查文件，或重新构建或安装 NeoRead 后重试")
	}
	return 0, false, nil
}

func parsedPage(m *layoutManifest, page int) bool {
	return m != nil && (len(m.ParsedPages) == 0 || slices.Contains(m.ParsedPages, page))
}

// chapterWindow returns the next pages of [from, to] that still need work:
// it starts at the first unparsed page or the first page with untranslated
// paragraphs and extends to the end of the requested chapter.
func chapterWindow(m *layoutManifest, items []TranslationBlock, from, to int) (start, end int, ok bool) {
	open := map[int]bool{}
	if m != nil {
		to = min(to, m.Pages)
		status := map[string]string{}
		for _, t := range items {
			status[t.BlockID] = t.Status
		}
		for _, b := range m.Blocks {
			if s := status[b.ID]; s == "idle" || s == "failed" || s == "pending" || s == "running" {
				open[b.Page] = true
			}
		}
	}
	for page := from; page <= to; page++ {
		if !parsedPage(m, page) || open[page] {
			return page, to, true
		}
	}
	return 0, 0, false
}

func unparsedPages(m *layoutManifest, start, end int) []int {
	pages := []int{}
	for page := start; page <= end; page++ {
		if !parsedPage(m, page) {
			pages = append(pages, page)
		}
	}
	return pages
}

// learnBookChapter parses the missing pages of a requested chapter, merges
// them into the manifest and queues the chapter's translation.
func (s *Server) learnBookChapter(ctx context.Context, d Document, p *Processing) error {
	if p.Chapter == nil {
		return nil
	}
	var known *layoutManifest
	var items []TranslationBlock
	if m, err := s.readLayout(d.ID); err == nil {
		known = &m
		if items, err = s.translations(d.ID, m); err != nil {
			return err
		}
	}
	if start, end, ok := chapterWindow(known, items, p.Chapter.From, p.Chapter.To); ok {
		// The requested chapter goes ahead of background book parsing.
		s.interruptBookLayout(d.ID)
		lock := s.bookLayoutLock(d.ID)
		lock.Lock()
		defer lock.Unlock()
		if m, err := s.readLayout(d.ID); err == nil {
			known = &m
		}
		for missing := unparsedPages(known, start, end); len(missing) > 0; missing = unparsedPages(known, start, end) {
			if err := ctx.Err(); err != nil {
				return err
			}
			work := filepath.Join(s.Store.Root, "cache", d.ID, "analysis-work")
			last := missing[0]
			for _, page := range missing[1:] {
				if page != last+1 || page-missing[0] >= bookLayoutPages {
					break
				}
				last = page
			}
			if err := s.runLayout(ctx, d, work, missing[0], last, p); err != nil {
				return err
			}
			if err := s.mergeLayout(d.ID, work); err != nil {
				return err
			}
			m, err := s.readLayout(d.ID)
			if err != nil {
				return err
			}
			if !parsedPage(&m, missing[0]) {
				return errors.New("本章解析未返回请求的页面")
			}
			known = &m
			end = min(end, m.Pages)
		}
	}
	m, err := s.readLayout(d.ID)
	if err != nil {
		return err
	}
	s.processingMu.Lock()
	_, err = s.queueTranslationRange(d, m, p.Chapter.From, p.Chapter.To)
	if err == nil {
		*p, err = s.Store.processing(d.ID)
	}
	s.processingMu.Unlock()
	if err != nil {
		return err
	}
	p.Chapter = nil
	return nil
}

func readLayoutFile(path string) (layoutManifest, map[string]json.RawMessage, error) {
	var m layoutManifest
	var raw map[string]json.RawMessage
	b, err := os.ReadFile(path)
	if err == nil && len(b) > 32<<20 {
		err = errors.New("版面索引过大")
	}
	if err == nil {
		err = json.Unmarshal(b, &m)
	}
	if err == nil {
		err = json.Unmarshal(b, &raw)
	}
	return m, raw, err
}

func blockOrder(id string) int {
	_, n, _ := strings.Cut(id, "-b")
	order, _ := strconv.Atoi(n)
	return order
}

// mergeLayout adds the pages parsed into work to the document's manifest. The
// first chapter publishes the work directory; later chapters replace their
// pages' blocks and keep every other field of the manifest.
func (s *Server) mergeLayout(id, work string) error {
	added, _, err := readLayoutFile(filepath.Join(work, "manifest.json"))
	if err != nil || added.Pages < 1 {
		return errors.New("本章版面索引无效")
	}
	dir := s.analysisDir(id)
	current, raw, err := readLayoutFile(filepath.Join(dir, "manifest.json"))
	if errors.Is(err, os.ErrNotExist) {
		if _, statErr := os.Stat(dir); statErr == nil {
			return errors.New("已有解析目录异常，已保留，未覆盖")
		}
		if err = os.Rename(work, dir); err != nil {
			return errors.New("无法保存解析附件")
		}
		_, err = s.readLayout(id)
		return err
	}
	if err != nil {
		return err
	}
	replaced := map[int]bool{}
	for _, page := range added.ParsedPages {
		replaced[page] = true
	}
	blocks := []PDFBlock{}
	for _, b := range current.Blocks {
		if !replaced[b.Page] {
			blocks = append(blocks, b)
		}
	}
	for _, b := range added.Blocks {
		if b.Image != "" {
			if err = os.Rename(filepath.Join(work, b.Image), filepath.Join(dir, b.Image)); err != nil {
				return errors.New("无法保存解析附件")
			}
		}
		blocks = append(blocks, b)
	}
	slices.SortStableFunc(blocks, func(a, b PDFBlock) int {
		if a.Page != b.Page {
			return a.Page - b.Page
		}
		return blockOrder(a.ID) - blockOrder(b.ID)
	})
	parsed := slices.Clone(current.ParsedPages)
	incomplete := []int{}
	for _, page := range current.IncompletePages {
		if !replaced[page] {
			incomplete = append(incomplete, page)
		}
	}
	for page := range replaced {
		if !slices.Contains(parsed, page) {
			parsed = append(parsed, page)
		}
	}
	slices.Sort(parsed)
	incomplete = append(incomplete, added.IncompletePages...)
	slices.Sort(incomplete)
	warnings := slices.Clone(current.Warnings)
	for _, w := range added.Warnings {
		if !slices.Contains(warnings, w) {
			warnings = append(warnings, w)
		}
	}
	for key, value := range map[string]any{"blocks": blocks, "parsedPages": parsed, "incompletePages": incomplete, "warnings": warnings} {
		if raw[key], err = json.Marshal(value); err != nil {
			return err
		}
	}
	data, err := json.MarshalIndent(raw, "", "  ")
	if err != nil {
		return err
	}
	part := filepath.Join(dir, "manifest.json.part")
	if err = os.WriteFile(part, data, 0600); err != nil {
		return errors.New("无法保存版面索引")
	}
	if err = os.Rename(part, filepath.Join(dir, "manifest.json")); err != nil {
		return errors.New("无法保存版面索引")
	}
	return os.RemoveAll(work)
}
