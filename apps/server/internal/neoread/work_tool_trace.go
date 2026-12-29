package neoread

import (
	"bytes"
	"encoding/json"
	"regexp"
	"unicode/utf8"
)

// WorkToolTrace is the bounded, display-only projection of a Work tool call.
// Raw tool payloads still travel only on the execution path.
type WorkToolTrace struct {
	Engine     string `json:"engine"`
	Request    string `json:"request,omitempty"`
	Output     string `json:"output,omitempty"`
	Result     string `json:"result,omitempty"`
	Diff       string `json:"diff,omitempty"`
	ExitCode   *int   `json:"exitCode,omitempty"`
	DurationMs *int64 `json:"durationMs,omitempty"`
	Truncated  bool   `json:"truncated,omitempty"`
}

const workTracePreviewBytes = 8192

var (
	workTracePrivateField = regexp.MustCompile(`(?i)^(env|environment|headers|authorization|cookies?|set.cookie|key|localPath|.*(?:token|password|secret|credential|api.?key).*)$`)
	workTraceCredential   = regexp.MustCompile(`(?i)\b(?:Bearer|Basic)\s+[^\s"',;]+|\b(?:sk-[a-z0-9_-]+|gh[pousr]_[a-z0-9_]+|github_pat_[a-z0-9_]+|eyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+)\b`)
	workTraceAssignment   = regexp.MustCompile(`(?i)((?:[a-z0-9_-]*(?:token|secret|password|api[_-]?key|credential|authorization|cookie)[a-z0-9_-]*)["']?\s*[:=]\s*|--(?:token|password|api[-_]?key|secret)\s+)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}&]+)`)
	workTraceURL          = regexp.MustCompile(`(?i)https?://[^\s"'<>]+`)
	workTraceControl      = regexp.MustCompile(`\x1b\[[0-?]*[ -/]*[@-~]|[\x00-\x08\x0b-\x1f\x7f]`)
	workTraceEnv          = regexp.MustCompile(`(?i)(\b[a-z_][a-z0-9_]*=|\$env:[a-z_][a-z0-9_]*\s*=\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s;|&]+)`)
)

func (t *WorkToolTrace) preview(text string) string {
	text = workTraceControl.ReplaceAllString(text, "")
	text = workTraceCredential.ReplaceAllString(text, "[已隐藏]")
	text = workTraceAssignment.ReplaceAllString(text, "${1}[已隐藏]")
	text = workTraceURL.ReplaceAllStringFunc(text, func(value string) string {
		if safe := displayWebURL(value); safe != "" {
			return safe
		}
		return "[链接已隐藏]"
	})
	if len(text) <= workTracePreviewBytes {
		return text
	}
	t.Truncated = true
	end := workTracePreviewBytes
	for !utf8.RuneStart(text[end]) {
		end--
	}
	return text[:end]
}

func (t *WorkToolTrace) jsonPreview(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	if len(raw) > 1<<20 {
		t.Truncated = true
		return ""
	}
	var value any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if dec.Decode(&value) != nil || !json.Valid(raw) {
		t.Truncated = true
		return ""
	}
	var project func(any, int) any
	project = func(v any, depth int) any {
		if depth > 12 {
			t.Truncated = true
			return nil
		}
		switch item := v.(type) {
		case string:
			return t.preview(item)
		case map[string]any:
			if item["type"] == "image" || item["type"] == "audio" {
				return map[string]any{"type": item["type"], "mimeType": project(item["mimeType"], depth+1)}
			}
			for key, field := range item {
				if workTracePrivateField.MatchString(key) {
					item[key] = "[已隐藏]"
				} else if key == "command" {
					if cmd, ok := field.(string); ok {
						item[key] = t.preview(workTraceEnv.ReplaceAllString(cmd, "${1}[已隐藏]"))
					} else {
						item[key] = project(field, depth+1)
					}
				} else {
					item[key] = project(field, depth+1)
				}
			}
		case []any:
			for i, field := range item {
				item[i] = project(field, depth+1)
			}
		}
		return v
	}
	encoded, err := json.Marshal(project(value, 0))
	if err != nil {
		return ""
	}
	if len(encoded) > workTracePreviewBytes {
		t.Truncated = true
		end := workTracePreviewBytes
		for !utf8.RuneStart(encoded[end]) {
			end--
		}
		encoded = encoded[:end]
	}
	return string(encoded)
}

func (c *chatInput) hostToolTrace(args json.RawMessage) *WorkToolTrace {
	if c.WorkDirectory == "" {
		return nil
	}
	trace := &WorkToolTrace{Engine: "go"}
	trace.Request = trace.jsonPreview(args)
	return trace
}

func (v *ToolActivity) workResult(raw json.RawMessage) {
	if v.Work == nil || len(raw) == 0 {
		return
	}
	trace := *v.Work
	trace.Result = trace.jsonPreview(raw)
	v.Work = &trace
}

func (c *chatInput) recordRejectedWorkTool(name, id string, args json.RawMessage, registered bool) error {
	message := "本轮没有执行此工具的权限"
	if registered {
		message = "工具参数未通过校验"
	}
	return c.recordTool(ToolActivity{
		ID: id, Tool: name, Title: name, Kind: "tool", Status: "failed",
		Detail: message, Work: c.hostToolTrace(args),
	})
}
