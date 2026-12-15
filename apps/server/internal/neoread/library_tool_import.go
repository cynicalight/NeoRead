package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type libraryImportRequest struct {
	Paths   []string `json:"paths"`
	Library string   `json:"library,omitempty"`
}

type libraryImportItem struct {
	File      string               `json:"file"`
	Status    string               `json:"status"`
	Document  *libraryDocumentView `json:"document,omitempty"`
	Error     string               `json:"error,omitempty"`
	ErrorCode string               `json:"errorCode,omitempty"`
	phase     string
}

type libraryImportResult struct {
	Items  []libraryImportItem `json:"items"`
	Failed int                 `json:"failed"`
}

type libraryImportSelectionKey struct{}

type workspaceImportRootKey struct{}

// The shared importer calls this before restoring or updating a duplicate.
// The deduplicated document's library can differ from the requested destination.
func authorizeScopedLibraryImport(ctx context.Context, existing Document) error {
	libraries, _ := ctx.Value(libraryImportSelectionKey{}).([]string)
	if !librarySelectionIncludes(libraries, existing.Library) {
		return documentImportFailure{importError{status: http.StatusForbidden, message: "相同文件已存在，但不在本轮所选书库内。"}, "authorize", "import_duplicate_outside_scope"}
	}
	return nil
}

func (s *Server) importChatPaper(ctx context.Context, raw json.RawMessage, report *libraryToolReport) (any, error) {
	var args struct {
		Ref string `json:"ref"`
	}
	if strictToolArguments(raw, &args) != nil || strings.TrimSpace(args.Ref) == "" {
		return nil, invalidLibraryArgs("invalid_paper_reference", "请提供论文链接、DOI、arXiv 编号或完整标题。")
	}
	report.target = libraryScope("papers")
	doc, status, err := s.resolveAndImportPaper(ctx, args.Ref, "papers", true, "", "")
	if err != nil {
		var failure documentImportFailure
		if errors.As(err, &failure) {
			result := libraryFailure(failure.phase, failure.reason, importFailureMessage(failure))
			if failure.phase == "resolve_paper" {
				// Upstream titles or URLs can appear in resolver errors.
				result.Message = paperImportFailureMessage(failure.reason)
				switch failure.reason {
				case "paper_not_found", "paper_timeout", "paper_download_interrupted", "paper_network", "paper_access_denied",
					"paper_http_error", "paper_incomplete", "paper_not_pdf", "paper_no_public_pdf", "paper_download_failed":
					result.Skill = paperMetadata.Name
				}
			}
			return nil, result
		}
		return nil, err
	}
	s.connectorRevision.Add(1)
	item := libraryImportItem{Status: "existing"}
	view := libraryDocumentSummary(doc)
	item.Document = &view
	if status == http.StatusCreated {
		item.Status = "imported"
	}
	return libraryImportResult{Items: []libraryImportItem{item}}, nil
}

func paperImportFailureMessage(reason string) string {
	switch reason {
	case "paper_reference_too_short":
		return "标题不足 8 个字符，未发起搜索。请提供完整标题、DOI、arXiv 编号或链接。"
	case "paper_not_found":
		return "未找到匹配的论文或文件，请核对完整标题、编号或链接。"
	case "paper_timeout", "paper_download_interrupted":
		return "获取论文超时或中断，请稍后重试或换用其他公开 PDF 来源。"
	case "paper_network":
		return "无法连接论文来源，请检查网络或代理。"
	case "paper_rate_limited":
		return "论文来源限制了请求频率，请稍后再试。"
	case "paper_access_denied":
		return "论文来源拒绝访问，请换用公开 PDF 链接或手动下载后导入。"
	case "paper_http_error":
		return "论文来源返回 HTTP 错误，请稍后重试或换用其他来源。"
	case "paper_incomplete":
		return "论文下载不完整，请检查网络后重试。"
	case "paper_too_large":
		return "下载内容超过大小限制。"
	case "paper_not_pdf":
		return "下载内容不是 PDF，请检查链接或换用其他来源。"
	case "paper_no_public_pdf":
		return "未找到可下载的公开 PDF，请换用其他来源或手动下载后导入。"
	default:
		return "未能获取论文的公开 PDF，请检查链接或尝试另一个来源。"
	}
}
func (s *Server) importChatFiles(ctx context.Context, raw json.RawMessage, report *libraryToolReport) (libraryImportResult, error) {
	var in libraryImportRequest
	if strictToolArguments(raw, &in) != nil || len(in.Paths) == 0 || (in.Library != "" && !validLibrary(in.Library)) {
		return libraryImportResult{}, invalidLibraryArgs("invalid_import_arguments", "请提供要导入的文件路径和有效的目标书库。")
	}
	libraries, _ := ctx.Value(libraryImportSelectionKey{}).([]string)
	if in.Library == "" && len(libraries) == 1 {
		in.Library = libraries[0]
	}
	if in.Library != "" && !librarySelectionIncludes(libraries, in.Library) {
		return libraryImportResult{}, libraryFailure("authorize", "library_outside_scope", "目标书库不在本轮选择的范围内。")
	}
	root, _ := ctx.Value(workspaceImportRootKey{}).(*os.Root)
	paths := make([]string, 0, len(in.Paths))
	seen := make(map[string]bool, len(in.Paths))
	for _, path := range in.Paths {
		ext := strings.ToLower(filepath.Ext(path))
		if root != nil {
			var err error
			path, err = workspaceRelativePath(root, path)
			if err != nil || ext != ".pdf" && ext != ".epub" {
				return libraryImportResult{}, invalidLibraryArgs("invalid_import_path", "请提供工作区内的 PDF 或 EPUB 文件路径。")
			}
		} else if !filepath.IsAbs(path) || strings.HasPrefix(filepath.ToSlash(path), "//") || strings.ContainsRune(path, 0) || (ext != ".pdf" && ext != ".epub") {
			return libraryImportResult{}, invalidLibraryArgs("invalid_import_path", "请提供本地 PDF 或 EPUB 文件的绝对路径。")
		}
		if !seen[path] {
			seen[path] = true
			paths = append(paths, path)
		}
	}
	report.add("fileCount", len(paths))
	if in.Library != "" {
		report.add("library", in.Library)
	}
	result := libraryImportResult{Items: make([]libraryImportItem, 0, len(paths))}
	for index, path := range paths {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		library := in.Library
		if library == "" {
			library = "papers"
			if strings.EqualFold(filepath.Ext(path), ".epub") {
				library = "books"
			}
		}
		fileType := strings.TrimPrefix(strings.ToLower(filepath.Ext(path)), ".")
		started := time.Now()
		s.diagnosticEvent(slog.LevelInfo, "chat.library_import.file.start", report.logFields(
			"fileIndex", index+1, "fileType", fileType, "library", library)...)
		item := s.importChatFile(ctx, root, path, library)
		result.Items = append(result.Items, item)
		level := slog.LevelInfo
		if item.Status == "failed" {
			result.Failed++
			level = slog.LevelError
		}
		s.diagnosticEvent(level, "chat.library_import.file.finish", report.logFields(
			"fileIndex", index+1, "fileType", fileType, "library", library, "status", item.Status,
			"phase", item.phase, "reasonCode", item.ErrorCode, "durationMs", time.Since(started).Milliseconds())...)
	}
	return result, nil
}

func (s *Server) importChatFile(ctx context.Context, root *os.Root, path, library string) (item libraryImportItem) {
	item = libraryImportItem{File: filepath.Base(path), Status: "failed"}
	fail := func(phase, reason, message string) libraryImportItem {
		if ctx.Err() != nil {
			item.Status = "cancelled"
			reason, message = libraryToolCancellation(ctx.Err())
		}
		item.phase, item.ErrorCode, item.Error = phase, reason, message
		return item
	}
	var file *os.File
	var info os.FileInfo
	var err error
	if root != nil {
		file, err = openWorkspaceFile(root, path)
		if err != nil {
			return fail("open_source", "workspace_file_unavailable", "只能导入工作区内无链接的普通文件。")
		}
		defer file.Close()
		info, err = file.Stat()
	} else {
		info, err = os.Stat(path)
	}
	switch {
	case errors.Is(err, os.ErrNotExist):
		return fail("open_source", "file_not_found", "找不到指定的文件，请检查路径。")
	case errors.Is(err, os.ErrPermission):
		return fail("open_source", "file_access_denied", "没有权限读取指定的文件。")
	case err != nil:
		return fail("open_source", "file_stat_failed", "无法检查指定的文件，请确认文件可访问。")
	case !info.Mode().IsRegular():
		return fail("open_source", "not_a_regular_file", "请选择一个 PDF 或 EPUB 文件。")
	case info.Size() > maxImportBytes:
		return fail("validate", "file_too_large", "文件超过 512 MB。")
	}
	if root == nil {
		file, err = os.Open(path)
		if err != nil {
			return fail("open_source", "file_open_failed", "无法打开指定的文件，请确认文件可访问。")
		}
		defer file.Close()
	}
	stop := context.AfterFunc(ctx, func() { _ = file.Close() })
	defer stop()
	temp, err := os.CreateTemp(s.Store.Root, "import-*")
	if err != nil {
		return fail("stage_file", "staging_create_failed", "无法创建暂存文件，请检查书库磁盘空间和写入权限。")
	}
	defer os.Remove(temp.Name())
	size, err := io.Copy(temp, io.LimitReader(file, maxImportBytes+1))
	closeErr := temp.Close()
	if ctx.Err() != nil {
		return fail("stage_file", "", "")
	}
	if err != nil {
		var fileError *os.PathError
		if errors.As(err, &fileError) && fileError.Path == path {
			return fail("stage_file", "source_read_failed", "读取原文件时中断，请检查源文件。")
		}
		return fail("stage_file", "staging_copy_failed", "无法完整暂存文件，请检查书库磁盘空间和写入权限。")
	}
	if closeErr != nil {
		return fail("stage_file", "staging_close_failed", "暂存文件无法完成写入，请检查书库磁盘。")
	}
	if size > maxImportBytes {
		return fail("validate", "file_too_large", "文件超过 512 MB。")
	}
	if root != nil {
		after, err := file.Stat()
		if err != nil || size != info.Size() || !after.ModTime().Equal(info.ModTime()) || !singleWorkspaceLink(file, after) || !sameWorkspaceFile(root, path, file) {
			return fail("open_source", "workspace_file_changed", "工作区文件已变化，请重新选择。")
		}
	}
	doc, status, err := s.importFile(ctx, temp.Name(), item.File, library, true)
	if err != nil {
		var failure documentImportFailure
		if errors.As(err, &failure) {
			return fail(failure.phase, failure.reason, importFailureMessage(failure))
		}
		return fail("import", "import_failed", "导入未完成，请稍后重试。")
	}
	item.Status, item.phase = "existing", "restore"
	if status == 201 {
		item.Status, item.phase = "imported", "persist"
	}
	s.connectorRevision.Add(1)
	view := libraryDocumentSummary(doc)
	item.Document = &view
	return item
}

func importFailureMessage(failure documentImportFailure) string {
	switch failure.reason {
	case "invalid_epub":
		return "EPUB 格式无效或没有可读章节，请检查文件。"
	case "epub_cache_write_failed":
		return "无法写入 EPUB 章节缓存，请检查书库磁盘空间和写入权限。"
	case "epub_source_read_failed":
		return "无法读取 EPUB 文件，请检查文件是否仍可访问。"
	default:
		// The two dynamic messages in the shared importer come from category
		// validation and the EPUB reader. Only server-authored messages are safe.
		if failure.reason == "invalid_category" {
			return "导入分类无效，请检查书库选择。"
		}
		return failure.message
	}
}
