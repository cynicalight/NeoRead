package neoread

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

var libraryUpdateTagsTool = libraryWriteSpec{
	description: "update: supply document for one item OR documentIds for a batch (1–50 full IDs), and add and/or remove as arrays of tag names. Applies the same changes atomically. Matching ignores case. Other tags and folders are preserved. Maximum 30 tags per item.",
	properties:  json.RawMessage(`{
		"documentIds":{"type":"array","description":"Batch update only. Provide full IDs instead of document.","minItems":1,"maxItems":50,"uniqueItems":true,"items":{"type":"string","minLength":1}},
		"add":{"type":"array","maxItems":30,"items":{"type":"string","minLength":1,"maxLength":40}},
		"remove":{"type":"array","maxItems":30,"items":{"type":"string","minLength":1,"maxLength":40}}
	}`),
}

var libraryUpdateMetadataTool = libraryWriteSpec{
	description: `update: require document (full ID) and patch (only the requested metadata fields). Example: {"action":"update","document":"<full ID>","patch":{"date":"2021"}}. Never put fields at the top level. authors replaces the ordered list of names. Clear a field only on explicit request; title cannot be empty. Changing venue resets venueShort unless supplied.`,
	properties:  json.RawMessage(`{"patch":{"type":"object","description":"Required for update. Omit when reading.","minProperties":1,"properties":{
		"title":{"type":"string","minLength":1,"maxLength":300},
		"authors":{"type":"array","maxItems":200,"items":{"type":"string","minLength":1,"maxLength":200}},
		"abstract":{"type":"string","maxLength":20000},"date":{"type":"string","description":"YYYY, YYYY-MM or YYYY-MM-DD"},
		"itemType":{"type":"string","enum":["","journal","conference","preprint","thesis","book","chapter","report","other"]},
		"translatedTitle":{"type":"string"},"shortTitle":{"type":"string"},"affiliation":{"type":"string"},
		"venue":{"type":"string"},"venueShort":{"type":"string"},"volume":{"type":"string"},"issue":{"type":"string"},"pages":{"type":"string"},
		"publisher":{"type":"string"},"doi":{"type":"string"},"arxiv":{"type":"string"},"isbn":{"type":"string"},"url":{"type":"string"},
		"language":{"type":"string"},"remark":{"type":"string","maxLength":20000},"rating":{"type":"integer","minimum":0,"maximum":5}
	},"additionalProperties":false}}`),
}

func (c *chatInput) libraryUpdateTags(ctx context.Context, raw json.RawMessage, report *libraryToolReport) (any, error) {
	var in struct {
		libraryWriteTarget
		Action string          `json:"action"`
		Add    json.RawMessage `json:"add"`
		Remove json.RawMessage `json:"remove"`
	}
	if strictToolArgumentsWithin(raw, &in, toolArgumentMaxBytes("library_tags")) != nil || in.Action != "update" {
		return nil, invalidLibraryArgs("invalid_tag_update", "请指定 1–50 个完整文档 ID 和要添加或移除的标签。")
	}
	ids, err := in.ids("library_tags")
	if err != nil {
		return nil, err
	}
	parse := func(value json.RawMessage) ([]string, error) {
		if value == nil {
			return nil, nil
		}
		return normalizeTags(value)
	}
	add, addErr := parse(in.Add)
	remove, removeErr := parse(in.Remove)
	if addErr != nil || removeErr != nil || len(add)+len(remove) == 0 {
		return nil, invalidLibraryArgs("invalid_tags", "请提供要添加或移除的标签，每组最多 30 个，每个 1–40 个字符，不能包含控制字符。")
	}
	drop := make(map[string]bool, len(remove))
	for _, name := range remove {
		drop[strings.ToLower(name)] = true
	}
	for _, name := range add {
		if drop[strings.ToLower(name)] {
			return nil, invalidLibraryArgs("conflicting_tags", "不能同时添加和移除同一标签。")
		}
	}
	libraries := make(map[string]string, len(ids))
	for _, id := range ids {
		if _, exists := libraries[id]; exists {
			return nil, invalidLibraryArgs("duplicate_document", "请勿重复指定文档。")
		}
		d, err := c.libraryWriteDocument(id)
		if err != nil {
			return nil, err
		}
		libraries[id] = d.Library
		if len(ids) == 1 {
			report.document(d)
		}
	}
	failure := libraryFailure("update_tags", "tag_update_failed", "无法更新标签，未保存本批更改。")
	tx, err := c.server.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, failure
	}
	defer tx.Rollback()
	changed := 0
	for _, id := range ids {
		// The catalog is derived from document memberships. Read the latest
		// memberships under the write transaction, not the scope-check snapshot.
		var stored []byte
		var tags []string
		if tx.QueryRowContext(ctx, `SELECT tags FROM documents WHERE id=? AND library=? AND deleted_at=''`, id, libraries[id]).Scan(&stored) != nil || json.Unmarshal(stored, &tags) != nil {
			return nil, failure
		}
		before := len(tags)
		tags = slices.DeleteFunc(tags, func(tag string) bool { return drop[strings.ToLower(tag)] })
		merged, limited := mergeConnectorList(tags, add)
		if limited {
			return nil, invalidLibraryArgs("tag_limit", "更新后每份文档最多可有 30 个标签，未保存本批更改。")
		}
		if before == len(tags) && slices.Equal(tags, merged) {
			continue
		}
		if _, err := tx.ExecContext(ctx, `UPDATE documents SET tags=? WHERE id=?`, jsonText(merged), id); err != nil {
			return nil, failure
		}
		changed++
	}
	if tx.Commit() != nil {
		return nil, failure
	}
	report.add("requestedDocumentCount", len(ids), "changedDocumentCount", changed)
	report.detail = fmt.Sprintf("已更新 %d 份文档的标签。", changed)
	return map[string]any{"documentIds": ids, "changed": changed}, nil
}

func (c *chatInput) libraryUpdateMetadata(ctx context.Context, raw json.RawMessage, report *libraryToolReport) (any, error) {
	var in struct {
		Action     string                     `json:"action"`
		DocumentID string                     `json:"document"`
		Patch      map[string]json.RawMessage `json:"patch"`
	}
	invalid := invalidLibraryArgs("invalid_metadata_patch", "请用 document 传完整 ID，用 patch 传要修改的书目字段，不要传入 null 或未支持的字段。")
	if strictToolArgumentsWithin(raw, &in, toolArgumentMaxBytes("library_metadata")) != nil || in.Action != "update" || len(in.Patch) == 0 {
		return nil, invalid
	}
	for key, value := range in.Patch {
		if string(value) == "null" || key == "creators" || (key != "title" && key != "authors" && key != "venueShort" && key != "rating" && metadataLabels[key] == "") {
			return nil, invalid
		}
	}
	var title, author any
	if value, ok := in.Patch["title"]; ok {
		text, err := metadataText(value, 300, false)
		if err != nil {
			return nil, invalidLibraryArgs("invalid_title", "标题须为 1–300 个字符，不能包含控制字符。")
		}
		title = text
		delete(in.Patch, "title")
	}
	if value, ok := in.Patch["authors"]; ok {
		var names []string
		if json.Unmarshal(value, &names) != nil || len(names) > 200 {
			return nil, invalid
		}
		creators := make([]Creator, len(names))
		for i, name := range names {
			if strings.TrimSpace(name) == "" {
				return nil, invalidLibraryArgs("invalid_author", "作者姓名不能为空。")
			}
			creators[i].Name = name
		}
		delete(in.Patch, "authors")
		in.Patch["creators"] = mustJSON(creators)
	}
	d, err := c.libraryWriteDocument(in.DocumentID)
	if err != nil {
		return nil, err
	}
	report.document(d)
	failure := libraryFailure("update_metadata", "metadata_update_failed", "无法保存文档元数据。")
	tx, err := c.server.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, failure
	}
	defer tx.Rollback()
	var stored []byte
	var m PaperMetadata
	if tx.QueryRowContext(ctx, `SELECT metadata FROM documents WHERE id=? AND library=? AND deleted_at=''`, d.ID, d.Library).Scan(&stored) != nil || json.Unmarshal(stored, &m) != nil {
		return nil, failure
	}
	previousVenue := m.Venue
	if err := m.ApplyManual(in.Patch); err != nil {
		return nil, invalidLibraryArgs("invalid_metadata_field", err.Error())
	}
	if title != nil {
		if title == m.SuggestedTitle {
			m.SuggestedTitle = ""
		}
		if m.Sources == nil {
			m.Sources = map[string]string{}
		}
		m.Sources["title"] = "manual"
	}
	if _, ok := in.Patch["creators"]; ok {
		author = CreatorNames(m.Creators)
	}
	// Keep untouched fields verbatim, including metadata from newer clients.
	var fields, normalized map[string]json.RawMessage
	if json.Unmarshal(stored, &fields) != nil || fields == nil || json.Unmarshal(mustJSON(m), &normalized) != nil {
		return nil, failure
	}
	copyField := func(key string) {
		if value, ok := normalized[key]; ok {
			fields[key] = value
		} else {
			delete(fields, key)
		}
	}
	for key := range in.Patch {
		copyField(key)
	}
	if !strings.EqualFold(previousVenue, m.Venue) {
		copyField("venueShort")
	}
	if title != nil {
		copyField("suggestedTitle")
	}
	copyField("sources")
	if _, err := tx.ExecContext(ctx, `UPDATE documents SET title=COALESCE(?,title),author=COALESCE(?,author),metadata=? WHERE id=?`, title, author, jsonText(fields), d.ID); err != nil || tx.Commit() != nil {
		return nil, failure
	}
	report.detail = "已更新文档元数据。"
	return map[string]any{"documentId": d.ID, "updated": true}, nil
}
