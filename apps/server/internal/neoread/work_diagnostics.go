package neoread

import (
	"log/slog"
	"time"
)

// workRunDiagnostics summarizes one Work run. Pi's own messages, including
// extension and MCP failures, arrive separately as pi.worker.log lines.
type workRunDiagnostics struct {
	server     *Server
	requestID  string
	sessionID  string
	runID      string
	permission string
	started    time.Time
	rejected   int
}

func (w *workRunDiagnostics) finish(tools []ToolActivity, err error) {
	counts := map[string]int{}
	for _, tool := range tools {
		if tool.Work == nil {
			continue
		}
		counts[tool.Work.Engine]++
		counts[tool.Status]++
	}
	outcome, level := "completed", slog.LevelInfo
	if err != nil {
		outcome, level = string(errorKind(err)), slog.LevelWarn
	}
	w.server.diagnosticEvent(level, "chat.work.finish", "requestId", w.requestID, "sessionId", w.sessionID, "runId", w.runID,
		"permission", w.permission, "outcome", outcome, "durationMs", time.Since(w.started).Milliseconds(),
		"piTools", counts["pi"], "hostTools", counts["go"], "completedTools", counts["completed"], "failedTools", counts["failed"],
		"cancelledTools", counts["cancelled"], "unfinishedTools", counts["running"], "rejectedTools", w.rejected)
}
