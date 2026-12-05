package neoread

import (
	"log/slog"
	"time"
)

// piWorkDiagnostic is a Work extension failure reported by the worker. It
// carries only fixed categories: never an extension path, error text or stack.
type piWorkDiagnostic struct {
	Stage      string `json:"stage"`
	Origin     string `json:"origin"`
	Hook       string `json:"hook,omitempty"`
	ReasonCode string `json:"reasonCode"`
}

var (
	workDiagnosticStages  = map[string]bool{"extension_load": true, "extension_runtime": true}
	workDiagnosticOrigins = map[string]bool{"builtin": true, "project": true, "agent": true, "other": true}
	workDiagnosticReasons = map[string]bool{"load_failed": true, "hook_failed": true}
	// Pi extension events whose handlers can fail during a Work run.
	workDiagnosticHooks = map[string]bool{
		"after_provider_response": true, "agent_before_settle": true, "agent_end": true, "agent_settled": true,
		"agent_start": true, "before_agent_start": true, "before_provider_headers": true, "before_provider_request": true,
		"cache_warming_decision": true, "context": true, "context_with_system": true, "input": true,
		"mcp_servers_change": true, "message_end": true, "message_start": true, "message_update": true,
		"model_select": true, "project_trust": true, "provider_stream_event": true, "resources_discover": true,
		"session_before_compact": true, "session_compact": true, "session_compact_failed": true,
		"session_info_changed": true, "session_shutdown": true, "session_start": true,
		"thinking_level_select": true, "tool_call": true, "tool_execution_end": true, "tool_execution_start": true,
		"tool_execution_update": true, "tool_result": true, "turn_end": true, "turn_start": true, "user_bash": true,
	}
)

// normalized maps every field outside its whitelist to "unrecognized", so a
// changed worker can neither smuggle text into the log nor fail the run.
func (d piWorkDiagnostic) normalized() piWorkDiagnostic {
	pick := func(value string, allowed map[string]bool) string {
		if allowed[value] {
			return value
		}
		return "unrecognized"
	}
	d.Stage = pick(d.Stage, workDiagnosticStages)
	d.Origin = pick(d.Origin, workDiagnosticOrigins)
	d.ReasonCode = pick(d.ReasonCode, workDiagnosticReasons)
	if d.Stage == "extension_runtime" {
		d.Hook = pick(d.Hook, workDiagnosticHooks)
	} else {
		d.Hook = ""
	}
	return d
}

// workRunDiagnostics aggregates one Work run. Extension hooks can fail on every
// turn, so each distinct failure is logged once and the totals at the end.
type workRunDiagnostics struct {
	server     *Server
	requestID  string
	sessionID  string
	runID      string
	permission string
	started    time.Time
	failures   map[piWorkDiagnostic]int
	rejected   int
}

func (w *workRunDiagnostics) extensionFailure(d piWorkDiagnostic) {
	d = d.normalized()
	w.failures[d]++
	if w.failures[d] == 1 {
		w.server.diagnosticEvent(slog.LevelWarn, "chat.work.extension_failed", "requestId", w.requestID, "sessionId", w.sessionID, "runId", w.runID,
			"stage", d.Stage, "origin", d.Origin, "hook", d.Hook, "reasonCode", d.ReasonCode)
	}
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
	failures := 0
	for _, count := range w.failures {
		failures += count
	}
	outcome, level := "completed", slog.LevelInfo
	if err != nil {
		outcome, level = string(errorKind(err)), slog.LevelWarn
	}
	w.server.diagnosticEvent(level, "chat.work.finish", "requestId", w.requestID, "sessionId", w.sessionID, "runId", w.runID,
		"permission", w.permission, "outcome", outcome, "durationMs", time.Since(w.started).Milliseconds(),
		"piTools", counts["pi"], "hostTools", counts["go"], "completedTools", counts["completed"], "failedTools", counts["failed"],
		"cancelledTools", counts["cancelled"], "unfinishedTools", counts["running"], "rejectedTools", w.rejected,
		"extensionFailures", failures)
}
