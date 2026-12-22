package neoread

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"neoread.local/server/internal/runtimeenv"
)

type ocrProbes struct {
	active sync.Map
	gate   sync.Mutex
}

// currentScanDetection is the worker's rule: a PDF is a scan when at least 80%
// of its pages have no text layer. Version 1 also required painted images, so
// text converted to vector outlines went undetected.
const currentScanDetection = 2

// Old layouts lack the original PDF text spans. Keep a broad character-count
// prefilter and let the worker check the actual text layer before notifying.
const (
	scanBodyCharacters = 200
	scanShare          = 0.8
)

// An empty archive is not evidence of a scan. Look for an empty, substantial
// body region in an old layout, or a layout where most pages lack body text,
// before asking the worker to verify the original PDF. Text drawn as outlines
// leaves only figures, page numbers and running heads. Only the document
// share mirrors the worker's rule. This prefilter never generates a notice.
func cachedScanCandidate(m layoutManifest) int {
	if m.ScanDetectionVersion >= currentScanDetection || len(m.Blocks) == 0 {
		return 0
	}
	page, pages := 0, m.Pages
	characters := map[int]int{}
	for _, b := range m.Blocks {
		pages = max(pages, b.Page)
		if b.Image == "" {
			for _, r := range b.Text {
				if unicode.IsLetter(r) || unicode.IsDigit(r) {
					characters[b.Page]++
				}
			}
		}
		switch b.Label {
		case "text", "vertical_text", "abstract", "content", "aside_text", "reference_content":
			if b.Image == "" && strings.TrimSpace(b.Text) == "" && b.Bounds.Width*b.Bounds.Height >= .025 && (page == 0 || b.Page < page) {
				page = b.Page
			}
		}
	}
	if page != 0 {
		return page
	}
	first, textless := 0, 0
	for n := 1; n <= pages; n++ {
		if characters[n] < scanBodyCharacters {
			textless++
			if first == 0 {
				first = n
			}
		}
	}
	if float64(textless) >= scanShare*float64(pages) {
		return first
	}
	return 0
}

func (s *Server) probeCachedScan(d Document, from int) {
	worker, node := os.Getenv("NEOREAD_PROCESSOR"), os.Getenv("NEOREAD_NODE")
	if d.Type != "pdf" || worker == "" || node == "" || ocrModelReady(s.ocrModelDir()) {
		return
	}
	var state int
	if err := s.Store.DB.QueryRow("SELECT state FROM ocr_scan_notices WHERE document_id=?", d.ID).Scan(&state); !errors.Is(err, sql.ErrNoRows) {
		return
	}
	if _, active := s.ocrProbes.active.LoadOrStore(d.ID, struct{}{}); active {
		return
	}
	ctx, finish, err := s.beginDocumentTask(context.Background(), d.ID)
	if err != nil {
		s.ocrProbes.active.Delete(d.ID)
		return
	}
	go func() {
		defer finish()
		defer s.ocrProbes.active.Delete(d.ID)
		if from == 0 {
			m, err := s.readLayout(d.ID)
			if err != nil {
				return
			}
			from = cachedScanCandidate(m)
			if from == 0 {
				return
			}
		}
		s.ocrProbes.gate.Lock()
		defer s.ocrProbes.gate.Unlock()
		if ctx.Err() != nil || ocrModelReady(s.ocrModelDir()) {
			return
		}
		var recorded int
		if err := s.Store.DB.QueryRowContext(ctx, "SELECT state FROM ocr_scan_notices WHERE document_id=?", d.ID).Scan(&recorded); !errors.Is(err, sql.ErrNoRows) {
			return
		}
		s.runCachedScanProbe(ctx, d, node, worker, from)
	}()
}

func (s *Server) runCachedScanProbe(ctx context.Context, d Document, node, worker string, from int) {
	child, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	started, runID := time.Now(), id()
	ortProvider := s.layoutORTProvider()
	s.diagnosticEvent(slog.LevelInfo, "ocr.scan_probe.start", "runId", runID, "documentId", d.ID, "fromPage", from, "ortProvider", ortProvider)
	outcome, reason := "failed", "worker"
	defer func() {
		level := slog.LevelInfo
		if ctx.Err() != nil {
			outcome, reason = "cancelled", "document_task"
		} else if child.Err() == context.DeadlineExceeded {
			outcome, reason = "failed", "timeout"
		}
		if outcome == "failed" {
			level = slog.LevelWarn
		}
		s.diagnosticEvent(level, "ocr.scan_probe.finish", "runId", runID, "documentId", d.ID,
			"outcome", outcome, "ortProvider", ortProvider, "errorCode", reason, "durationMs", time.Since(started).Milliseconds())
	}()
	found := false
	fellBack := false
	for {
		lastStage := "bootstrap"
		attempt, stop := context.WithCancelCause(child)
		gpu := newGPUWatchdog(ortProvider, "none", func() { stop(errGPUStageTimeout) })
		cmd := runtimeenv.CommandContext(attempt, node, worker, "--input", s.Store.File(d), "--scan-only", "--from-page", strconv.Itoa(from))
		cmd.Env = append(os.Environ(), "ELECTRON_RUN_AS_NODE=1", "NODE_USE_ENV_PROXY=1", "ORT_DISABLE_TELEMETRY=1",
			"NEOREAD_ORT_EP="+ortProvider, "NEOREAD_OCR_ENGINE=none", "NEOREAD_OCR_MODEL_DIR=")
		cmd.WaitDelay = 3 * time.Second
		cmd.Dir = s.Store.Root
		out, err := cmd.StdoutPipe()
		if err != nil || cmd.Start() != nil {
			stop(nil)
			return
		}
		scanner := bufio.NewScanner(out)
		for scanner.Scan() {
			var event layoutDiagnostic
			if json.Unmarshal(scanner.Bytes(), &event) != nil {
				continue
			}
			if event.Event == "diagnostic" && event.valid() {
				lastStage = event.Stage
				if event.Status == "start" {
					gpu.stage(event.Stage)
				}
			} else if event.validScan() {
				found = true
				s.recordScan(runID, d.ID, event)
			} else if event.Event == "gpu_fallback" && ortProvider != "cpu" {
				// The worker switched to CPU itself: stop the GPU stage limits,
				// and disable GPU acceleration if the probe finishes.
				gpu.stop()
				gpu = nil
				if !fellBack {
					fellBack = true
					s.diagnosticEvent(slog.LevelWarn, "pdf.parse.gpu_fallback", "runId", runID, "documentId", d.ID,
						"reason", "session_error", "stage", lastStage, "page", 0)
				}
			}
		}
		if scanner.Err() != nil {
			cancel()
		}
		waitErr := cmd.Wait()
		gpu.stop()
		timedOut := errors.Is(context.Cause(attempt), errGPUStageTimeout)
		stop(nil)
		if waitErr == nil && scanner.Err() == nil && ctx.Err() == nil {
			break
		}
		if ctx.Err() != nil || child.Err() != nil || ortProvider == "cpu" || (!timedOut && !layoutONNXStage(lastStage, "none")) {
			return
		}
		exitCode := -1
		signal := ""
		if cmd.ProcessState != nil {
			exitCode = cmd.ProcessState.ExitCode()
			signal = layoutSignal(cmd.ProcessState)
		}
		reason := "crash"
		if timedOut {
			reason = "timeout"
		}
		ortProvider, fellBack = "cpu", true
		s.diagnosticEvent(slog.LevelWarn, "pdf.parse.gpu_fallback", "runId", runID, "documentId", d.ID,
			"reason", reason, "stage", lastStage, "page", 0, "exitCode", exitCode, "exitCodeHex", layoutExitHex(exitCode), "signal", signal)
	}
	if fellBack {
		s.disableGPUAfterFallback(runID, d.ID)
	}
	if !found {
		_, err := s.Store.DB.Exec(`INSERT INTO ocr_scan_notices(document_id,state)
			SELECT id,0 FROM documents WHERE id=? ON CONFLICT(document_id) DO NOTHING`, d.ID)
		if err != nil {
			reason = "store"
			return
		}
	}
	outcome, reason = "complete", ""
}
