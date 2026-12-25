package neoread

import (
	"bytes"
	"encoding/json"
	"strings"
)

// chatStoppedOutput is only a view of a stopped run, not a saved answer.
type chatStoppedOutput struct {
	Content      string             `json:"content,omitempty"`
	Reasoning    string             `json:"reasoning,omitempty"`
	Tools        []ToolActivity     `json:"tools,omitempty"`
	WorkTimeline []WorkTimelinePart `json:"workTimeline,omitempty"`
}

// Older workers omitted keep on the reset after an applied steer. Only
// recover a confirmed assistant completion, never a failed or retried draft.
// Keep event counts intact so replays and instruction offsets still agree.
type steerBoundary struct {
	complete bool
	applied  bool
	repaired bool
}

func (b *steerBoundary) restore(event *chatRunEvent) {
	switch event.Event {
	case "item":
		var item struct{ Kind, Phase, Status string }
		b.complete = json.Unmarshal(event.Data, &item) == nil && item.Kind == "assistant" &&
			item.Phase == "completed" && item.Status == "complete"
		b.applied = false
		return
	case "run_instruction":
		if b.complete {
			var instruction struct{ Status string }
			if json.Unmarshal(event.Data, &instruction) == nil && instruction.Status == instructionApplied {
				b.applied = true
			}
		}
		return
	case "draft":
		if b.applied {
			var reset struct{ Reset, Keep bool }
			if json.Unmarshal(event.Data, &reset) == nil && reset.Reset && !reset.Keep {
				event.Data = json.RawMessage(`{"text":"","reset":true,"keep":true}`)
				b.repaired = true
			}
		}
	}
	b.complete, b.applied = false, false
}

func replayChatOutput(journal []byte, boundary *steerBoundary) *chatStoppedOutput {
	if len(journal) == 0 {
		return nil
	}
	dec := json.NewDecoder(bytes.NewReader(journal))
	if token, err := dec.Token(); err != nil || token != json.Delim('[') {
		return nil
	}
	var output chatStoppedOutput
	var content, draft, reasoning strings.Builder
	var timeline workTimeline
	var toolRows map[string]int // 1-based; zero marks a tool already placed by the Work snapshot.
	work := false
	for dec.More() {
		var event chatRunEvent
		if dec.Decode(&event) != nil {
			return nil
		}
		boundary.restore(&event)
		switch event.Event {
		case "status":
			var start struct{ WorkTimeline []WorkTimelinePart }
			if json.Unmarshal(event.Data, &start) != nil || start.WorkTimeline == nil {
				continue
			}
			work = true
			timeline.parts = start.WorkTimeline
			if toolRows == nil {
				toolRows = make(map[string]int)
			}
			for _, part := range timeline.parts {
				if part.Kind == "tool" {
					toolRows[part.ToolID] = 0
				}
			}
		case "reasoning", "draft", "delta":
			var chunk struct {
				Text        string
				Reset, Keep bool
			}
			if json.Unmarshal(event.Data, &chunk) != nil {
				continue
			}
			switch event.Event {
			case "reasoning":
				if work {
					timeline.appendText("reasoning", chunk.Text)
				} else {
					reasoning.WriteString(chunk.Text)
				}
			case "draft":
				if chunk.Reset {
					draft.Reset()
					timeline.finishDraft(chunk.Keep)
				} else {
					draft.WriteString(chunk.Text)
					if work {
						timeline.appendText("draft", chunk.Text)
					}
				}
			case "delta":
				draft.Reset()
				if timeline.hasDraft {
					timeline.finishDraft(false)
				}
				content.WriteString(chunk.Text)
			}
		case "tool":
			var tool ToolActivity
			if json.Unmarshal(event.Data, &tool) != nil || tool.ID == "" {
				continue
			}
			row, seen := toolRows[tool.ID]
			if row != 0 {
				output.Tools[row-1] = tool
				continue
			}
			if work && !seen {
				timeline.tool(tool.ID)
			}
			output.Tools = append(output.Tools, tool)
			if toolRows == nil {
				toolRows = make(map[string]int)
			}
			toolRows[tool.ID] = len(output.Tools)
		}
	}
	if token, err := dec.Token(); err != nil || token != json.Delim(']') {
		return nil
	}
	output.Content = content.String()
	if output.Content == "" {
		output.Content = draft.String()
	}
	if strings.TrimSpace(output.Content) == "" {
		output.Content = ""
	}
	output.Reasoning = visibleReasoning(reasoning.String())
	if work {
		output.WorkTimeline = timeline.snapshot()
	}
	if output.Content == "" && output.Reasoning == "" && len(output.Tools) == 0 && len(output.WorkTimeline) == 0 {
		return nil
	}
	return &output
}
