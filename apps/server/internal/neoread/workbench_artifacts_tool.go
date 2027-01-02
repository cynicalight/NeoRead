package neoread

import (
	"context"
	"encoding/json"
	"log/slog"
	"path"
	"strings"
	"time"
	"unicode/utf8"
)

const workbenchArtifactToolName = "present_artifact"
const workbenchArtifactDraftLimit = 8

type workbenchReportDraft struct {
	Title     string            `json:"title"`
	Content   string            `json:"content"`
	Resources []LibraryResource `json:"resources,omitempty"`
	Published bool              `json:"published,omitempty"`
}

func latestWorkbenchReportDraft(drafts []workbenchArtifactDraft) (*workbenchReportDraft, bool) {
	for i := len(drafts) - 1; i >= 0; i-- {
		if draft := drafts[i]; draft.file == nil {
			return &workbenchReportDraft{Title: draft.title, Content: draft.content}, draft.publish
		}
	}
	return nil, false
}

func (cp *piCheckpoint) captureWorkbenchArtifactDrafts(directory string, drafts []workbenchArtifactDraft) {
	cp.ReportDraft, cp.ReportPublish = latestWorkbenchReportDraft(drafts)
	for _, draft := range drafts {
		if draft.file != nil {
			cp.FileArtifacts = append(cp.FileArtifacts, *draft.file)
		}
	}
	if len(cp.FileArtifacts) != 0 {
		// A session workspace change invalidates its checkpoint. Bind the
		// relative paths to that workspace here too, without copying its path.
		cp.FileArtifactScope = sourceKey(directory)
	}
}

func (cp *piCheckpoint) restoreWorkbenchArtifactDrafts(directory string) ([]workbenchArtifactDraft, error) {
	count := len(cp.FileArtifacts)
	if cp.ReportDraft != nil {
		count++
	}
	if count == 0 {
		return nil, nil
	}
	if count > workbenchArtifactDraftLimit || len(cp.FileArtifacts) != 0 && (directory == "" || cp.FileArtifactScope != sourceKey(directory)) {
		return nil, generationError(ErrorSave, "无法恢复原工作区成果，请重新生成")
	}
	drafts := make([]workbenchArtifactDraft, 0, count)
	for i := range cp.FileArtifacts {
		file := &cp.FileArtifacts[i]
		drafts = append(drafts, workbenchArtifactDraft{title: file.Title, file: file})
	}
	if draft := cp.ReportDraft; draft != nil {
		drafts = append(drafts, workbenchArtifactDraft{title: draft.Title, content: draft.Content, publish: cp.ReportPublish})
	}
	return drafts, nil
}

var workbenchArtifactTool = documentToolDefinition{
	Name:        workbenchArtifactToolName,
	Description: "Present a standalone Markdown report or reference a requested workspace file. Supply a title and exactly one of markdown (the full report, including citations) or a slash-separated workspace-relative path. Present generated images, analysis plots (prefer PNG), and PPTX decks this way. To show a picture between paragraphs, first stage it here (e.g. path \"plots/chart.png\"), then on success put ![description](chart.png) in its own paragraph in the final answer. Use a unique simple filename per image in this turn, without directories or URLs in Markdown. For Markdown, set publish=true to save a finished report to Outputs after this turn completes successfully, without user confirmation. Omit publish for a draft that needs review. This tool stages the report; it does not modify existing outputs or files.",
	Schema:      json.RawMessage(`{"type":"object","properties":{"title":{"type":"string","minLength":1,"maxLength":120},"path":{"type":"string","minLength":1,"maxLength":1024},"markdown":{"type":"string","minLength":1},"publish":{"type":"boolean","description":"For Markdown only: save the finished report after a successful turn instead of waiting for review."}},"required":["title"],"additionalProperties":false}`),
}

func prepareWorkbenchArtifact(ctx context.Context, directory string, args json.RawMessage) (workbenchArtifactDraft, string) {
	var in struct {
		Title    string  `json:"title"`
		Path     *string `json:"path"`
		Markdown *string `json:"markdown"`
		Publish  bool    `json:"publish"`
	}
	if strictToolArgumentsWithin(args, &in, toolArgumentMaxBytes(workbenchArtifactToolName)) != nil || (in.Path == nil) == (in.Markdown == nil) || (in.Path != nil && in.Publish) {
		return workbenchArtifactDraft{}, "invalid_arguments"
	}
	title := strings.Join(strings.Fields(in.Title), " ")
	if title == "" || utf8.RuneCountInString(title) > 120 || strings.ContainsRune(title, 0) {
		return workbenchArtifactDraft{}, "invalid_arguments"
	}
	if in.Markdown != nil {
		if strings.TrimSpace(*in.Markdown) == "" || strings.ContainsRune(*in.Markdown, 0) {
			return workbenchArtifactDraft{}, "invalid_arguments"
		}
		return workbenchArtifactDraft{title: title, content: *in.Markdown, publish: in.Publish}, ""
	}
	if len(*in.Path) > 1024 {
		return workbenchArtifactDraft{}, "invalid_arguments"
	}
	workspace, err := openWorkbenchArtifactRoot(directory)
	if err != nil {
		return workbenchArtifactDraft{}, "workspace_unavailable"
	}
	defer workspace.Close()
	f, info, err := openWorkspaceArtifactPath(workspace, *in.Path)
	if err != nil {
		return workbenchArtifactDraft{}, "file_unavailable"
	}
	defer f.Close()
	filename := workbenchArtifactFilename(path.Base(*in.Path))
	mediaType, err := workbenchArtifactMediaType(f, filename)
	if err != nil {
		return workbenchArtifactDraft{}, "file_unavailable"
	}
	digest, err := workbenchArtifactDigest(ctx, f, info.Size())
	if err != nil {
		return workbenchArtifactDraft{}, "file_unavailable"
	}
	after, err := f.Stat()
	if err != nil || info.Size() != after.Size() || !info.ModTime().Equal(after.ModTime()) {
		return workbenchArtifactDraft{}, "file_unavailable"
	}
	return workbenchArtifactDraft{title: title, file: &workbenchFileDraft{
		Title: title, RelativePath: *in.Path, Filename: filename, MediaType: mediaType, Size: info.Size(),
		ModifiedAt: info.ModTime().UTC().Format(time.RFC3339Nano), SHA256: digest,
	}}, ""
}

func (c *chatInput) callWorkbenchArtifactTool(ctx context.Context, args json.RawMessage, callID string, pending *[]workbenchArtifactDraft) ([]any, error) {
	activity := ToolActivity{ID: callID, Kind: "tool", Tool: workbenchArtifactToolName, Title: "呈现工作成果", Status: "running"}
	if err := c.recordTool(activity); err != nil {
		return nil, err
	}
	started := time.Now()
	var draft workbenchArtifactDraft
	reason := "artifact_limit"
	if len(*pending) < workbenchArtifactDraftLimit {
		draft, reason = prepareWorkbenchArtifact(ctx, c.WorkDirectory, args)
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	level := slog.LevelInfo
	activity.Status = "completed"
	result := map[string]any{"staged": true, "title": draft.title}
	if reason != "" {
		level = slog.LevelWarn
		activity.Status = "failed"
		switch reason {
		case "invalid_arguments":
			activity.Detail = "请提供标题，以及 Markdown 报告或工作区相对路径"
		case "workspace_unavailable":
			activity.Detail = "当前工作区不可用，可提交 Markdown 报告草稿"
		case "file_unavailable":
			activity.Detail = "无法呈现该文件，请使用工作区内非符号链接的普通文件"
		case "artifact_limit":
			activity.Detail = "本轮已达到待保存成果数量上限"
		}
		result = map[string]any{"error": reason, "message": activity.Detail}
	} else {
		*pending = append(*pending, draft)
		activity.Target = draft.title
		if draft.file == nil {
			result["requiresUserReview"] = !draft.publish
			if draft.publish {
				result["publishesOnCompletion"] = true
			}
		}
	}
	if err := c.recordTool(activity); err != nil {
		return nil, err
	}
	c.server.diagnosticEvent(level, "workbench.artifact.stage", "requestId", requestID(ctx), "runId", c.piRunID, "sessionId", c.SessionID,
		"phase", activity.Status, "reasonCode", reason, "durationMs", time.Since(started).Milliseconds())
	return []any{map[string]string{"type": "text", "text": jsonText(result)}}, nil
}
