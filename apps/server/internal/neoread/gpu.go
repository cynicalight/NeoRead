package neoread

import (
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"runtime"
	"time"
)

// A WebGPU stage can hang without failing: the inference never returns and
// the worker neither exits nor reports progress. These bound each ONNX stage
// on WebGPU; past them the run is retried on CPU. Normal pages take well under
// a second on a GPU and a few seconds on CPU. The first inference also
// compiles shaders, and OCR works on larger images.
var gpuStageLimits = struct {
	session, firstInference, inference, ocr time.Duration
}{60 * time.Second, 60 * time.Second, 30 * time.Second, 120 * time.Second}

var errGPUStageTimeout = errors.New("gpu stage timeout")

// gpuWatchdog arms a timer while the worker is in an ONNX stage on WebGPU.
// A nil watchdog (CPU runs) does nothing.
type gpuWatchdog struct {
	timer    *time.Timer
	inferred bool
	// ocrONNX is set when page_ocr runs PaddleOCR on ONNX; Apple's system OCR
	// does not use WebGPU and is never bounded here.
	ocrONNX bool
	expire  func()
}

func newGPUWatchdog(ortProvider, ocrEngine string, expire func()) *gpuWatchdog {
	if ortProvider == "cpu" {
		return nil
	}
	return &gpuWatchdog{ocrONNX: ocrEngine == "paddle", expire: expire}
}

// stage reports that the worker started stage, which ends the previous one.
func (w *gpuWatchdog) stage(name string) {
	if w == nil {
		return
	}
	w.stop()
	var limit time.Duration
	switch name {
	case "session_create":
		limit = gpuStageLimits.session
	case "page_inference":
		limit = gpuStageLimits.inference
		if !w.inferred {
			limit = gpuStageLimits.firstInference
		}
		w.inferred = true
	case "page_ocr":
		if !w.ocrONNX {
			return
		}
		limit = gpuStageLimits.ocr
	default:
		return
	}
	w.timer = time.AfterFunc(limit, w.expire)
}

func (w *gpuWatchdog) stop() {
	if w != nil && w.timer != nil {
		w.timer.Stop()
		w.timer = nil
	}
}

type gpuStatus struct {
	// Supported is false on Linux and on Windows without a discrete GPU.
	Supported bool `json:"supported"`
	// Reason says why it is unsupported: "platform" or "no_discrete_gpu".
	Reason  string `json:"reason,omitempty"`
	Enabled bool   `json:"enabled"`
	// Notice asks the renderer to tell the user GPU acceleration was turned
	// off after a failed GPU parse recovered on CPU.
	Notice bool `json:"notice"`
}

// WebGPU runs only on macOS and Windows; Linux builds parse on CPU.
var gpuPlatform = runtime.GOOS == "darwin" || runtime.GOOS == "windows"

// gpuSupport reports whether this machine may use GPU acceleration, why not,
// and the adapter names Windows detection saw.
func gpuSupport() (supported bool, reason string, adapters []string) {
	if !gpuPlatform {
		return false, "platform", nil
	}
	found, adapters := detectDiscreteGPU()
	if !found {
		return false, "no_discrete_gpu", adapters
	}
	return true, "", adapters
}

// gpuAccelerationEnabled reads the user's switch; on unless turned off.
func (s *Server) gpuAccelerationEnabled() bool {
	var value string
	_ = s.Store.DB.QueryRow("SELECT value FROM settings WHERE key='layout.gpu'").Scan(&value)
	return value != "off"
}

func (s *Server) readGPUStatus() (gpuStatus, error) {
	supported, reason, _ := gpuSupport()
	status := gpuStatus{Supported: supported, Reason: reason, Enabled: supported && s.gpuAccelerationEnabled()}
	var notice string
	err := s.Store.DB.QueryRow("SELECT value FROM settings WHERE key='layout.gpu_notice'").Scan(&notice)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return status, err
	}
	status.Notice = notice == "1"
	return status, nil
}

// disableGPUAfterFallback turns GPU acceleration off once a parse that failed
// on the GPU succeeded on CPU, and leaves a notice for the renderer.
func (s *Server) disableGPUAfterFallback(runID, documentID string) {
	_, err := s.Store.DB.Exec(`INSERT INTO settings(key,value) VALUES('layout.gpu','off'),('layout.gpu_notice','1')
		ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
	if err != nil {
		s.diagnosticEvent(slog.LevelWarn, "pdf.parse.gpu_disable_failed", "runId", runID, "documentId", documentID, "errorCode", "store")
		return
	}
	s.diagnosticEvent(slog.LevelInfo, "pdf.parse.gpu_disabled", "runId", runID, "documentId", documentID)
}

func (s *Server) getGPU(w http.ResponseWriter, r *http.Request) {
	status, err := s.readGPUStatus()
	if err != nil {
		fail(w, 500, "无法读取 GPU 加速状态")
		return
	}
	respond(w, 200, status)
}

func (s *Server) updateGPU(w http.ResponseWriter, r *http.Request) {
	var v struct {
		Action string `json:"action"`
	}
	if !decode(w, r, &v) {
		return
	}
	var err error
	switch v.Action {
	case "enable", "disable":
		if supported, reason, _ := gpuSupport(); v.Action == "enable" && !supported {
			message := "您没有独立显卡，不支持开启"
			if reason == "platform" {
				message = "当前系统不支持 GPU 加速"
			}
			fail(w, 409, message)
			return
		}
		value := "on"
		if v.Action == "disable" {
			value = "off"
		}
		_, err = s.Store.DB.Exec(`INSERT INTO settings(key,value) VALUES('layout.gpu',?)
			ON CONFLICT(key) DO UPDATE SET value=excluded.value`, value)
		if err == nil {
			_, err = s.Store.DB.Exec("DELETE FROM settings WHERE key='layout.gpu_notice'")
		}
		if err == nil {
			s.diagnosticEvent(slog.LevelInfo, "pdf.parse.gpu_preference", "requestId", requestID(r.Context()), "enabled", value == "on")
		}
	case "dismiss":
		_, err = s.Store.DB.Exec("DELETE FROM settings WHERE key='layout.gpu_notice'")
	default:
		fail(w, 400, "无效的 GPU 加速操作")
		return
	}
	if err != nil {
		fail(w, 500, "无法保存 GPU 加速设置")
		return
	}
	s.getGPU(w, r)
}
