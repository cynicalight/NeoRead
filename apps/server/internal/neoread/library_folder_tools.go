package neoread

import (
	"context"
	"encoding/json"
	"fmt"
)

const (
	libraryFoldersToolName        = "library_folders"
	libraryFolderPlanToolName     = "library_plan_folder_changes"
	libraryDeletionPlanToolName   = "library_plan_deletions"
	libraryFolderPlanInstructions = "\n用 library_folders 核对书库分类（不是工作区文件夹）。只有用户要求整理书库目录时，才用 library_plan_folder_changes 拟定变更：先核对书库范围、目标路径及完整文档 ID，优先归入合适的已有文件夹；只有用户明确要求新建或没有合适的已有文件夹时，才拟定新建。每轮保留最后一份成功提交的方案；方案不会修改书库，必须由用户在对话中点击确认。简短告诉用户待确认，不要声称已经移动，也不要通过工作区工具、命令或其他接口绕过确认。核对是否已归档时，重新读取当前书库状态。"
)

var libraryFoldersTool = documentToolDefinition{
	Name:        libraryFoldersToolName,
	Description: "List folder paths and recursive document counts within this turn's library scope. Includes saved empty folders when the whole library is selected. This does not list workspace directories. Use nextOffset to continue.",
	Schema:      json.RawMessage(`{"type":"object","properties":{"library":{"type":"string","enum":["papers","books"]},"offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":50}},"required":["library"],"additionalProperties":false}`),
}

var libraryFolderPlanTool = documentToolDefinition{
	Name:        libraryFolderPlanToolName,
	Description: "Stage one reviewable batch of library folder changes. Use library_folders first and prefer filing documents in suitable existing folders. Only propose a new folder if the user explicitly requests one or no suitable folder exists. Supply one library, optional folder paths to create, and assignments using full document IDs returned by library tools. The destination must exist or be created in this plan. Omit from to add a membership without removing others; supply an exact source path only when the user wants to replace that membership. Keep all other folder memberships. This never writes to the library; after a successful answer the user can approve the exact batch in the app.",
	Schema:      json.RawMessage(`{"type":"object","properties":{"library":{"type":"string","enum":["papers","books"]},"create":{"type":"array","maxItems":20,"items":{"type":"string","minLength":1,"maxLength":40}},"assignments":{"type":"array","maxItems":50,"items":{"type":"object","properties":{"documentId":{"type":"string","minLength":1},"to":{"type":"string","minLength":1,"maxLength":40},"from":{"type":"string","minLength":1,"maxLength":40}},"required":["documentId","to"],"additionalProperties":false}}},"required":["library"],"additionalProperties":false}`),
}

var libraryDeletionPlanTool = documentToolDefinition{
	Name:        libraryDeletionPlanToolName,
	Description: "Propose an explicitly requested deletion for user approval. Choose exactly one operation. deleteFolders: supply exact folder paths from library_folders; removes the folders and their subfolders and memberships without deleting any documents. This requires whole-library scope. trashPaperIds: supply exact paper IDs from library tools (library must be papers); moves only those papers to the recoverable Trash, leaving folders intact. No permanent deletion. This tool does not write to the library. A completed turn shows the exact targets in a confirmation card; do not claim the deletion has already happened.",
	Schema:      json.RawMessage(`{"type":"object","properties":{"library":{"type":"string","enum":["papers","books"]},"deleteFolders":{"type":"array","minItems":1,"maxItems":20,"items":{"type":"string","minLength":1,"maxLength":40}},"trashPaperIds":{"type":"array","minItems":1,"maxItems":50,"items":{"type":"string","minLength":1}}},"required":["library"],"oneOf":[{"required":["deleteFolders"]},{"required":["trashPaperIds"]}],"additionalProperties":false}`),
}

func (c *chatInput) stageLibraryDeletionPlan(ctx context.Context, raw json.RawMessage, report *libraryToolReport) (any, error) {
	if !c.globalLibraryTurn() || c.AutomationID != "" {
		return nil, libraryFailure("authorize", "tool_not_allowed", "仅可在工作台的手动对话中拟定书库删除方案。")
	}
	var in struct {
		Library       string   `json:"library"`
		DeleteFolders []string `json:"deleteFolders"`
		TrashPaperIDs []string `json:"trashPaperIds"`
	}
	if strictToolArguments(raw, &in) != nil || !validLibrary(in.Library) ||
		(len(in.DeleteFolders) == 0) == (len(in.TrashPaperIDs) == 0) ||
		(in.DeleteFolders != nil && in.TrashPaperIDs != nil) ||
		len(in.TrashPaperIDs) != 0 && in.Library != "papers" {
		return nil, invalidLibraryArgs("invalid_deletion_plan", "请分别拟定删除书库文件夹或移入回收站的论文条目。")
	}
	if err := c.checkLibraryFilter(in.Library); err != nil {
		return nil, err
	}
	report.target = c.libraryToolTarget(in.Library)
	report.add("library", in.Library, "requestedFolderCount", len(in.DeleteFolders), "requestedDocumentCount", len(in.TrashPaperIDs))
	plan := &libraryFolderPlan{Library: in.Library, Create: []string{}, Assignments: []libraryFolderPlanAssignment{}}
	var err error
	if len(in.DeleteFolders) != 0 {
		plan.DeleteFolders, plan.DeletionSnapshot, err = c.server.Store.planLibraryFolderDeletions(ctx, in.Library, in.DeleteFolders, c.DocumentIDs)
	} else {
		plan.TrashPapers, err = c.server.Store.planLibraryPaperDeletions(ctx, in.TrashPaperIDs, c.DocumentIDs)
	}
	if err != nil {
		return nil, err
	}
	c.folderPlan = plan
	report.detail = "已拟定书库删除方案，等待用户确认，尚未更改书库。"
	return map[string]any{"status": "pending_approval", "deleteFolderCount": len(plan.DeleteFolders), "trashPaperCount": len(plan.TrashPapers), "message": report.detail}, nil
}

func (c *chatInput) libraryFolders(ctx context.Context, raw json.RawMessage, report *libraryToolReport) (any, error) {
	if !c.globalLibraryTurn() {
		return nil, libraryFailure("authorize", "tool_not_allowed", "此工具仅可在工作台中使用。")
	}
	var in struct {
		Library string `json:"library"`
		libraryToolPage
	}
	if strictToolArguments(raw, &in) != nil || !validLibrary(in.Library) {
		return nil, invalidLibraryArgs("invalid_library", "请选择论文库或图书库。")
	}
	if err := c.checkLibraryFilter(in.Library); err != nil {
		return nil, err
	}
	limit, err := in.libraryToolPage.size(30, 50)
	if err != nil {
		return nil, err
	}
	folders, err := c.server.Store.listLibraryFolders(ctx, in.Library, c.DocumentIDs)
	if err != nil {
		return nil, libraryFailure("load_folders", "folder_list_read_failed", "无法读取书库目录。")
	}
	if folders == nil {
		folders = []libraryFolderSummary{}
	}
	page, next := libraryPage(folders, in.Offset, limit)
	report.target = c.libraryToolTarget(in.Library)
	report.detail = fmt.Sprintf("共 %d 个分类，本次返回 %d 个。", len(folders), len(page))
	report.add("library", in.Library, "offset", in.Offset, "limit", limit, "resultCount", len(page))
	return struct {
		Items      []libraryFolderSummary `json:"items"`
		Total      int                    `json:"total"`
		NextOffset *int                   `json:"nextOffset,omitempty"`
	}{page, len(folders), next}, nil
}

func (c *chatInput) stageLibraryFolderPlan(ctx context.Context, raw json.RawMessage, report *libraryToolReport) (any, error) {
	if !c.globalLibraryTurn() || c.AutomationID != "" {
		return nil, libraryFailure("authorize", "tool_not_allowed", "仅可在工作台的手动对话中拟定目录变更。")
	}
	var in libraryFolderPlanInput
	if strictToolArguments(raw, &in) != nil || !validLibrary(in.Library) {
		return nil, invalidLibraryArgs("invalid_folder_plan", "请指定书库，以及要创建的目录或要归档的完整文档 ID。")
	}
	if err := c.checkLibraryFilter(in.Library); err != nil {
		return nil, err
	}
	report.target = c.libraryToolTarget(in.Library)
	report.add("library", in.Library, "requestedFolderCount", len(in.Create), "requestedDocumentCount", len(in.Assignments))
	plan, err := c.server.Store.planLibraryFolders(ctx, in, c.DocumentIDs)
	if err != nil {
		return nil, err
	}
	c.folderPlan = plan
	report.detail = "已拟定书库目录变更，等待用户确认，尚未写入书库。"
	return map[string]any{"status": "pending_approval", "createCount": len(plan.Create), "assignmentCount": len(plan.Assignments), "message": report.detail}, nil
}
