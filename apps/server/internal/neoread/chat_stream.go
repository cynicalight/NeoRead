package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

type chatStreamWriter struct {
	mu         sync.Mutex
	w          http.ResponseWriter
	cancel     context.CancelFunc
	terminal   bool
	firstFlush time.Time
}

func (s *chatStreamWriter) send(event string, value any) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.terminal {
		return generationError(ErrorProtocol, "输出流已结束")
	}
	if event == "done" || event == "error" {
		s.terminal = true
	}
	if sink, ok := s.w.(interface{ send(string, any) error }); ok {
		err := sink.send(event, value)
		if err == nil && (event == "delta" || event == "draft" || event == "reasoning") && s.firstFlush.IsZero() {
			s.firstFlush = time.Now()
		}
		if err != nil {
			s.cancel()
		}
		return err
	}
	b, err := json.Marshal(value)
	if err == nil {
		_, err = fmt.Fprintf(s.w, "event: %s\ndata: %s\n\n", event, b)
	}
	if err == nil {
		err = http.NewResponseController(s.w).Flush()
	}
	if err != nil {
		s.terminal = true
		s.cancel()
	}
	if err == nil && (event == "delta" || event == "draft" || event == "reasoning") && s.firstFlush.IsZero() {
		s.firstFlush = time.Now()
	}
	return err
}

func (s *Server) chatCorpus(ctx context.Context, documentID string, out *chatStreamWriter) (*documentCorpus, error) {
	d, err := s.Store.Document(documentID)
	if err != nil || d.DeletedAt != "" {
		return nil, generationError(ErrorCanceled, "文档已不可用")
	}
	if info, err := os.Stat(s.Store.File(d)); err != nil || !info.Mode().IsRegular() {
		return nil, generationError(ErrorLocalParse, "无法读取文档原件，请恢复原文件后重试")
	}
	corpus, err := s.documentCorpus(ctx, documentID, func() error {
		return out.send("activity", map[string]string{"phase": "indexing", "message": "正在准备全文检索索引"})
	})
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		var failure *GenerationError
		if !errors.As(err, &failure) {
			return nil, generationError(ErrorLocalParse, "无法建立全文索引，请检查文档或重新解析后重试")
		}
	}
	return corpus, err
}

func (s *Server) streamChat(ctx context.Context, cancel context.CancelFunc, w http.ResponseWriter, documentID string, config AIConfig, in AIInput) {
	if run, ok := w.(*chatRun); ok {
		ctx = context.WithValue(ctx, chatSteerKey{}, &chatSteerBridge{run: run, store: s.Store})
	}
	// Bound a blocked network write by the request deadline and interrupt it on
	// cancellation. Reset the deadline before this keep-alive connection is reused.
	controller := http.NewResponseController(w)
	if deadline, ok := ctx.Deadline(); ok {
		_ = controller.SetWriteDeadline(deadline)
	}
	writeCanceled := make(chan struct{})
	stopWrite := context.AfterFunc(ctx, func() { _ = controller.SetWriteDeadline(time.Now()); close(writeCanceled) })
	defer func() {
		if !stopWrite() {
			<-writeCanceled
		}
		_ = controller.SetWriteDeadline(time.Time{})
	}()
	started := time.Now()
	requestID := requestID(ctx)
	if requestID == "" {
		requestID = id()
	}
	var firstText time.Time
	var finalErr error
	out := &chatStreamWriter{w: w, cancel: cancel}
	if in.Chat != nil {
		in.Chat.toolEvent = func(v ToolActivity) error { return out.send("tool", v) }
		if in.Chat.Ephemeral {
			in.Chat.sourceEvent = func(items []documentEvidence) error {
				refs := make([]map[string]any, 0, len(items))
				for _, ev := range items {
					if (ev.SourceID == "" && ev.BlockID == "") || len(ev.Location) <= 2 {
						continue
					}
					ref := map[string]any{
						"text":           ev.Text,
						"location":       ev.Location,
						"kind":           "section",
						"corpusRevision": ev.Revision,
						"contentHash":    ev.Hash,
						"precision":      ev.Precision,
					}
					if ev.SourceID != "" {
						ref["sourceId"] = ev.SourceID
					}
					if ev.BlockID != "" {
						ref["blockId"] = ev.BlockID
					}
					if ev.PageImage != nil {
						ref["pageImage"] = ev.PageImage
					}
					refs = append(refs, ref)
				}
				if len(refs) == 0 {
					return nil
				}
				return out.send("sources", map[string]any{"sources": refs})
			}
		}
		defer func() {
			status := "failed"
			if ctx.Err() != nil {
				status = "cancelled"
			}
			in.Chat.settleTools(status)
		}()
	}
	defer func() {
		attrs := []any{"requestId", requestID, "durationMs", time.Since(started).Milliseconds()}
		if !firstText.IsZero() {
			attrs = append(attrs, "firstTextMs", firstText.Sub(started).Milliseconds())
		}
		if !out.firstFlush.IsZero() {
			attrs = append(attrs, "firstFlushMs", out.firstFlush.Sub(started).Milliseconds())
		}
		if finalErr != nil {
			attrs = append(attrs, "errorCode", errorKind(finalErr))
		}
		level := slog.LevelInfo
		if finalErr != nil {
			level = slog.LevelError
		}
		slog.Log(ctx, level, "chat.finish", attrs...)
	}()
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	status := "reading"
	if len(in.images()) > 0 {
		status = "reading-image"
	}
	start := map[string]any{"status": status}
	work := in.Chat != nil && in.Chat.WorkDirectory != ""
	if work {
		start["workTimeline"] = in.Chat.workTimelineSnapshot()
	}
	if finalErr = out.send("status", start); finalErr != nil {
		return
	}
	if work {
		for _, tool := range in.Chat.toolSnapshot() {
			if finalErr = out.send("tool", tool); finalErr != nil {
				return
			}
		}
	}
	if documentID != "" {
		corpus, err := s.chatCorpus(ctx, documentID, out)
		if err != nil {
			finalErr = err
			if ctx.Err() == nil {
				s.diagnosticEvent(slog.LevelError, "chat.corpus.failed", "requestId", requestID, "documentId", documentID, "errorCode", errorKind(err))
				_ = out.send("error", map[string]string{"error": err.Error()})
			}
			return
		}
		run, _ := w.(*chatRun)
		in.Chat.Agent = &documentAgent{chat: in.Chat, sessionID: in.Chat.SessionID, server: s, corpus: corpus, ctx: ctx, ID: id(), run: run, activity: func(phase, tool, message string) error {
			for _, step := range in.Chat.toolSnapshot() {
				if step.Status == "running" && (step.Tool == tool || strings.HasSuffix(step.Tool, "/"+tool)) {
					step.Target = message
					if err := in.Chat.recordTool(step); err != nil {
						return err
					}
				}
			}
			return out.send("activity", map[string]string{"phase": phase, "tool": tool, "message": message})
		}}
	} else {
		in.Prompt = in.Chat.legacyPrompt()
	}
	service := s.generationService(config)
	if cliTurn(ctx) != nil {
		service.recheck = nil
	}

	if documentID != "" && (in.Chat == nil || !in.Chat.Ephemeral) {
		if _, err := s.Store.DB.Exec("INSERT OR IGNORE INTO chat_usage_coverage(document_id,history_complete) VALUES(?,1)", documentID); err != nil {
			finalErr = generationError(ErrorSave, "无法保存聊天统计")
			_ = out.send("error", map[string]string{"error": finalErr.Error()})
			return
		}
		service.usageSink = s.processingUsageSink(documentID, "chat", requestID)
	}
	if in.Chat != nil {
		service.usageSink = in.Chat.turnUsageSink(service.usageSink)
	}
	citations := &webCitationStream{normalize: func(text string) string { return in.Chat.normalizeWebCitations(text) }}
	result, err := service.Generate(ctx, in, true, func(e ProviderEvent) error {
		in.Chat.recordWorkModel(e)
		if e.Reasoning != "" {
			return out.send("reasoning", map[string]string{"text": e.Reasoning})
		}
		if e.Draft != "" || e.ResetDraft {
			if firstText.IsZero() && e.Draft != "" {
				firstText = time.Now()
			}
			frame := map[string]any{"text": e.Draft, "reset": e.ResetDraft}
			if work && e.ResetDraft && e.KeepDraft {
				frame["keep"] = true
			}
			return out.send("draft", frame)
		}
		if e.Fallback != "" {
			return out.send("fallback", map[string]string{"message": e.Fallback})
		}

		text := e.Text
		if in.Chat != nil && in.Chat.WebSearch {
			text = citations.feed(text)
		}
		if text == "" {
			return nil
		}
		if firstText.IsZero() {
			firstText = time.Now()
		}
		return out.send("delta", map[string]string{"text": text})
	})
	if err == nil && in.Chat != nil && in.Chat.WebSearch {
		if tail := citations.finish(); tail != "" {
			err = out.send("delta", map[string]string{"text": tail})
		}
		result.Text = in.Chat.normalizeWebCitations(result.Text)
	}
	if err == nil {
		err = ctx.Err()
	}
	if in.Chat != nil {
		status := "completed"
		if err != nil {
			status = "failed"
		}
		if ctx.Err() != nil {
			status = "cancelled"
		}
		in.Chat.settleTools(status)
	}
	if err == nil && documentID != "" {
		if _, lookupErr := s.Store.Document(documentID); lookupErr != nil {
			err = generationError(ErrorCanceled, "文档已不可用")
		}
	}
	if err == nil && in.Chat != nil && !in.Chat.Ephemeral {
		if in.Chat.Agent != nil {
			err = s.saveDocumentAgentAnswer(ctx, in.Chat.Agent, result.Text, result.Provider, result.Reasoning)
		} else if err = s.Store.saveChatAnswer(ctx, in.Chat, result.Text, result.Reasoning); err != nil && ctx.Err() == nil && errorKind(err) != ErrorSave {
			err = generationError(ErrorSave, "回答已收到，但无法保存到本地数据库")
		}
	}
	finalErr = err
	if err != nil {
		if in.Chat != nil && !in.Chat.Ephemeral && in.Chat.Agent != nil {
			s.saveFailedDocumentRun(in.Chat.Agent, result.Provider, err)
		}
		if ctx.Err() == nil {
			data := map[string]string{"error": err.Error()}
			if documentID == "" {
				data["kind"] = string(errorKind(err))
			}
			_ = out.send("error", data)
		}
		return
	}
	if err == nil && in.Chat != nil && in.Chat.Ephemeral && in.Chat.Agent != nil {
		if checkErr := in.Chat.Agent.check(ctx); checkErr == nil {
			if refsRaw, refErr := in.Chat.Agent.references(result.Text); refErr == nil && len(refsRaw) > 2 {
				var parsed []map[string]any
				if json.Unmarshal(refsRaw, &parsed) == nil {
					valid := make([]map[string]any, 0, len(parsed))
					for _, ref := range parsed {
						sourceID, _ := ref["sourceId"].(string)
						blockID, _ := ref["blockId"].(string)
						if (sourceID == "" && blockID == "") || ref["location"] == nil {
							continue
						}
						valid = append(valid, ref)
					}
					if len(valid) > 0 {
						_ = out.send("sources", map[string]any{"sources": valid})
					}
				}
			}
		}
	}
	finalErr = out.send("done", map[string]bool{"ok": true})
}
