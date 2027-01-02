package neoread

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
)

type libraryCallKey struct{}

// The model sees a single flat object for each resource. Only add the
// fields that are specific to writing; the read schema owns shared fields.
type libraryWriteSpec struct {
	description string
	properties  json.RawMessage
}

type libraryMutation struct {
	spec   libraryWriteSpec
	titles map[string]string
	apply  func(*chatInput, context.Context, json.RawMessage, *libraryToolReport) (any, error)
}

var libraryMutations = map[string]libraryMutation{
	"library_annotations": {libraryWriteAnnotationTool, map[string]string{"create": "新增批注", "update": "修改批注", "delete": "删除批注"}, (*chatInput).libraryWriteAnnotation},
	"library_note":        {libraryWriteNoteTool, map[string]string{"append": "追加论文笔记", "replace": "替换论文笔记"}, (*chatInput).libraryWriteNote},
	"library_tags":        {libraryUpdateTagsTool, map[string]string{"update": "更新文档标签"}, (*chatInput).libraryUpdateTags},
	"library_metadata":    {libraryUpdateMetadataTool, map[string]string{"update": "修改文档元数据"}, (*chatInput).libraryUpdateMetadata},
}

// Keep a flat object schema for providers that do not support unions at the
// root. The selected operation's strict decoder enforces required fields.
var writableLibraryTools = func() []documentToolDefinition {
	tools := slices.Clone(libraryToolDefinitions)
	for i, read := range tools {
		mutation, ok := libraryMutations[read.Name]
		if !ok {
			continue
		}
		var schema struct {
			Properties map[string]json.RawMessage `json:"properties"`
		}
		if err := json.Unmarshal(read.Schema, &schema); err != nil {
			panic(err)
		}
		if err := json.Unmarshal(mutation.spec.properties, &schema.Properties); err != nil {
			panic(err)
		}
		schema.Properties["document"] = json.RawMessage(`{"type":"string","description":"Read: title or ID; omit for the focused document. Single-item writes: required full ID, never a title or prefix."}`)
		actions := make([]string, 0, len(mutation.titles)+1)
		for action := range mutation.titles {
			actions = append(actions, action)
		}
		slices.Sort(actions)
		schema.Properties["action"] = json.RawMessage(jsonText(map[string]any{
			"type":        "string",
			"enum":        append([]string{"read"}, actions...),
			"description": "Defaults to read. Set explicitly for writes; omit fields for other actions.",
		}))
		tools[i].Description = "read (default): " + read.Description + " " + mutation.spec.description
		tools[i].Schema = json.RawMessage(jsonText(map[string]any{"type": "object", "properties": schema.Properties, "additionalProperties": false}))
	}
	return tools
}()

func (c *chatInput) canWriteLibrary() bool {
	return c.canProposeChanges() && c.WorkPermission != workReadOnly
}

func (c *chatInput) libraryWriteDocument(documentID string) (Document, error) {
	if documentID == "" {
		return Document{}, invalidLibraryArgs("missing_document_id", "写入时必须传 document，值为完整文档 ID。请从当前文档上下文或查询结果中复制。")
	}
	d, err := c.server.Store.Document(documentID)
	if err != nil || d.DeletedAt != "" || !c.libraryDocumentInScope(d) {
		return Document{}, libraryDocumentNotFound()
	}
	return d, nil
}

func libraryMutationTitle(name string, raw json.RawMessage) string {
	mutation, ok := libraryMutations[name]
	if !ok {
		return ""
	}
	var in struct{ Action string }
	if json.Unmarshal(raw, &in) != nil {
		return ""
	}
	return mutation.titles[in.Action]
}

type libraryWriteTarget struct {
	Document    string   `json:"document"`
	DocumentIDs []string `json:"documentIds"`
}

func (target libraryWriteTarget) ids(name string) ([]string, error) {
	if target.DocumentIDs == nil {
		return []string{target.Document}, nil
	}
	if name != "library_tags" || target.Document != "" || len(target.DocumentIDs) == 0 || len(target.DocumentIDs) > 50 {
		return nil, invalidLibraryArgs("invalid_write_target", "单篇用 document；仅批量标签操作用 documentIds（1–50 个完整 ID），不能同时传入。")
	}
	return target.DocumentIDs, nil
}

func (c *chatInput) applyLibraryMutation(ctx context.Context, name, title string, raw json.RawMessage, report *libraryToolReport) (any, error) {
	bridge, _ := ctx.Value(chatSteerKey{}).(*chatSteerBridge)
	if !c.canWriteLibrary() || bridge == nil || bridge.run == nil || bridge.run.record.SessionID != c.SessionID {
		return nil, libraryFailure("authorize", "tool_not_allowed", "本轮不允许修改书库。")
	}
	var target libraryWriteTarget
	if json.Unmarshal(raw, &target) != nil {
		return nil, invalidLibraryArgs("invalid_write_target", "document 应为完整文档 ID，批量标签操作使用 documentIds 数组。")
	}
	ids, err := target.ids(name)
	if err != nil {
		return nil, err
	}
	titles := make([]string, 0, len(ids))
	for _, id := range ids {
		d, err := c.libraryWriteDocument(id)
		if err != nil {
			return nil, err
		}
		titles = append(titles, d.Title)
	}
	// Authorize the actual host arguments, even without a workspace, and never
	// remember permission for a later mutation of the same document.
	e, _ := ctx.Value(libraryCallKey{}).(*piEvent)
	if e == nil || e.Thread != c.SessionID || e.Turn != bridge.run.record.ID {
		return nil, libraryFailure("authorize", "missing_approval_context", "本轮无法确认书库修改。")
	}
	decision, err := bridge.run.approve(ctx, *e, workAction{reason: title + "：" + strings.Join(titles, "、")})
	if err != nil {
		return nil, err
	}
	if decision != "approve" {
		return nil, libraryFailure("authorize", "write_not_approved", "本次修改未获批准，未写入。不要重试。")
	}
	result, err := libraryMutations[name].apply(c, ctx, raw, report)
	if err == nil {
		c.server.connectorRevision.Add(1)
	}
	return result, err
}
