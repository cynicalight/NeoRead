package neoread

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Only fixed messages and numeric positions may enter normal errors and logs.
type pdfValidation struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	Line      int    `json:"line,omitempty"`
	Sentence  int    `json:"sentence,omitempty"`
	Part      int    `json:"part,omitempty"`
	Block     string `json:"blockId,omitempty"`
	Offset    int    `json:"offsetUTF16"`
	Matched   int    `json:"matched,omitempty"`
	Compared  int    `json:"compared,omitempty"`
	Uncovered bool   `json:"uncovered,omitempty"`
}

func (v *pdfValidation) reject(code, message string) bool {
	v.Code, v.Message = code, message
	return false
}

func (v *pdfValidation) agreement(matched, compared int) bool {
	v.Matched, v.Compared = matched, compared
	if matched*5 < 4*compared {
		return v.reject("source_mismatch", fmt.Sprintf("原文匹配率 %.2f%%，低于 80%%", 100*float64(matched)/float64(compared)))
	}
	return true
}

func (v pdfValidation) description() string {
	if v.Sentence > 0 {
		return fmt.Sprintf("第 %d 句%s，请重试", v.Sentence, v.Message)
	}
	return v.Message + "，请重试"
}

// Capture the incoming text before JSON repair or PDF alignment rewrites it.
// Model text and document content never go through the diagnostic logger.
const translationDebugLimit = 4 << 20

type translationCapture struct {
	text      strings.Builder
	truncated bool
}

func (c *translationCapture) append(text string) {
	remaining := translationDebugLimit - c.text.Len()
	if len(text) > remaining {
		c.truncated = true
		text = text[:remaining]
	}
	c.text.WriteString(text)
}

func (s *Server) translationDebugEnabled() bool {
	var enabled bool
	return s.Store.DB.QueryRow(`SELECT json_type(value, '$.translationFailureDetails')='true' FROM settings WHERE key='neoread'`).Scan(&enabled) == nil && enabled
}

func (s *Server) saveTranslationDebug(ctx context.Context, documentID string, batch translationBatch, a *translationAttempt, capture *translationCapture) {
	d := a.decoder
	if ctx.Err() != nil || (a.err == nil && len(d.completed) == len(batch.Paragraphs)) || !s.translationDebugEnabled() {
		return
	}
	missing := make(map[string]string)
	for _, p := range batch.Paragraphs {
		if !d.completed[p.BlockID] {
			missing[p.BlockID] = a.reason(p.BlockID)
		}
	}
	stamp := time.Now().UTC()
	report := struct {
		Time      time.Time                `json:"time"`
		Request   string                   `json:"requestId"`
		Input     []translationParagraph   `json:"input"`
		Output    string                   `json:"rawOutput"`
		Truncated bool                     `json:"truncated"`
		Errors    map[string]string        `json:"errors"`
		Checks    map[string]pdfValidation `json:"checks,omitempty"`
	}{stamp, requestID(ctx), batch.Paragraphs, capture.text.String(), capture.truncated, missing, d.checks}
	data, err := json.MarshalIndent(report, "", "  ")
	if err == nil {
		err = s.writeTranslationDebug(documentID, stamp.Format("20060102T150405.000000000Z")+"-"+id()+".json", data)
	}
	if err != nil {
		s.diagnosticEvent(slog.LevelWarn, "translation.debug_write_failed", "documentId", documentID, "requestId", requestID(ctx))
	}
}

func (s *Server) writeTranslationDebug(documentID, name string, data []byte) error {
	root, err := os.OpenRoot(s.Store.Root)
	if err != nil {
		return err
	}
	defer root.Close()
	dir := filepath.Join("cache", documentID, "translation-debug")
	if err = root.MkdirAll(dir, 0700); err != nil {
		return err
	}
	info, err := root.Lstat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return os.ErrInvalid
	}
	path := filepath.Join(dir, name)
	file, err := root.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, err = file.Write(data)
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = root.Remove(path)
		return err
	}
	entries, err := os.ReadDir(filepath.Join(s.Store.Root, dir))
	if err != nil {
		return err
	}
	kept := 0
	for i := len(entries) - 1; i >= 0; i-- {
		entry := entries[i]
		if !entry.Type().IsRegular() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		kept++
		if kept > translationFailureLogs {
			if err := root.Remove(filepath.Join(dir, entry.Name())); err != nil && !os.IsNotExist(err) {
				return err
			}
		}
	}
	return nil
}
