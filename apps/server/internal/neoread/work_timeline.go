package neoread

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
)

// WorkTimelinePart is a visible model block or a reference to an existing tool row.
type WorkTimelinePart struct {
	Kind   string `json:"kind"`
	Text   string `json:"text,omitempty"`
	ToolID string `json:"toolId,omitempty"`
}

type workTimeline struct {
	parts    []WorkTimelinePart
	text     strings.Builder
	kind     string
	hasDraft bool
}

func (t *workTimeline) flush() {
	if text := t.text.String(); strings.TrimSpace(text) != "" {
		t.parts = append(t.parts, WorkTimelinePart{Kind: t.kind, Text: text})
	}
	t.text.Reset()
	t.kind = ""
}

func (t *workTimeline) appendText(kind, text string) {
	if text == "" {
		return
	}
	if kind != t.kind {
		t.flush()
		t.kind = kind
	}
	t.hasDraft = t.hasDraft || kind == "draft"
	t.text.WriteString(text)
}

func (t *workTimeline) tool(id string) {
	t.flush()
	t.parts = append(t.parts, WorkTimelinePart{Kind: "tool", ToolID: id})
}

// A tool turn commits its ordinary draft as commentary. The final draft is
// discarded here because the confirmed answer is sent through delta instead.
func (t *workTimeline) finishDraft(keep bool) {
	t.flush()
	if !t.hasDraft {
		return
	}
	kept := t.parts[:0]
	for _, part := range t.parts {
		if part.Kind == "draft" {
			if !keep {
				continue
			}
			part.Kind = "commentary"
		}
		kept = append(kept, part)
	}
	clear(t.parts[len(kept):])
	t.parts = kept
	t.hasDraft = false
}

func (t *workTimeline) snapshot() []WorkTimelinePart {
	parts := make([]WorkTimelinePart, 0, len(t.parts)+1)
	for _, part := range t.parts {
		if part.Kind != "draft" {
			parts = append(parts, part)
		}
	}
	if text := t.text.String(); t.kind != "draft" && strings.TrimSpace(text) != "" {
		parts = append(parts, WorkTimelinePart{Kind: t.kind, Text: text})
	}
	return parts
}

func (c *chatInput) recordWorkModel(e ProviderEvent) {
	if c == nil || c.WorkDirectory == "" {
		return
	}
	c.toolMu.Lock()
	defer c.toolMu.Unlock()
	switch {
	case e.Reasoning != "":
		c.timeline.appendText("reasoning", e.Reasoning)
	case e.ResetDraft:
		c.timeline.finishDraft(e.KeepDraft)
	case e.Draft != "":
		c.timeline.appendText("draft", e.Draft)
	}
}

func (c *chatInput) workTimelineSnapshot() []WorkTimelinePart {
	if c == nil || c.WorkDirectory == "" {
		return nil
	}
	c.toolMu.Lock()
	defer c.toolMu.Unlock()
	return c.timeline.snapshot()
}

// Older successful Work messages keep their original ordered events in chat_runs.
// Recover only the reasoning and tools known to belong to this saved answer.
func (s *Store) restoreWorkTimelines(ctx context.Context, sessionID string, messages []Message) {
	var userID string
	for i := range messages {
		m := &messages[i]
		if m.Role == "user" {
			userID = m.ID
			continue
		}
		if userID == "" || m.Role != "assistant" || len(m.WorkTimeline) != 0 ||
			!slices.ContainsFunc(m.Tools, func(tool ToolActivity) bool { return tool.Work != nil }) {
			continue
		}
		var wire string
		if s.DB.QueryRowContext(ctx, `SELECT json_extract(body,'$.events') FROM chat_runs
			WHERE session_id=? AND json_extract(body,'$.userMessageId')=? AND json_extract(body,'$.status')='completed'
			ORDER BY rowid DESC LIMIT 1`, sessionID, userID).Scan(&wire) != nil {
			continue
		}
		var events []chatRunEvent
		if json.Unmarshal([]byte(wire), &events) != nil {
			continue
		}
		known := make(map[string]struct{}, len(m.Tools))
		for _, tool := range m.Tools {
			known[tool.ID] = struct{}{}
		}
		var timeline workTimeline
		matched := false
		for _, event := range events {
			switch event.Event {
			case "reasoning":
				var chunk struct{ Text string }
				if json.Unmarshal(event.Data, &chunk) == nil {
					timeline.appendText("reasoning", chunk.Text)
				}
			case "tool":
				var tool struct{ ID string }
				if json.Unmarshal(event.Data, &tool) == nil {
					if _, ok := known[tool.ID]; ok {
						delete(known, tool.ID)
						timeline.tool(tool.ID)
						matched = true
					}
				}
			}
		}
		if matched {
			m.WorkTimeline = timeline.snapshot()
		}
	}
}
