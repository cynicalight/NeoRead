package neoread

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode"
)

type libraryImportRequest struct {
	paths      []string
	library    string
	allowLarge bool
	result     *libraryImportResult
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

// Only a complete import request in the current user message grants access.
// The model receives a zero-argument tool and cannot supply or amend paths.
func requestedLibraryImport(question string) *libraryImportRequest {
	line := strings.TrimSpace(question)
	if strings.ContainsAny(line, "\r\n") {
		return nil
	}
	prefixes := []string{"/import ", "neoread import ", "请帮我批量导入", "帮我批量导入", "请批量导入", "批量导入", "请帮我导入", "帮我导入", "请导入", "导入"}
	found := false
	for _, prefix := range prefixes {
		if rest, ok := strings.CutPrefix(line, prefix); ok {
			line, found = rest, true
			break
		}
	}
	if !found {
		return nil
	}
	in := &libraryImportRequest{}
	toBooks := []string{"到图书库", "至图书库"}
	toPapers := []string{"到论文库", "至论文库"}
	for {
		line = strings.TrimLeftFunc(line, func(r rune) bool {
			return unicode.IsSpace(r) || strings.ContainsRune(":：,，、", r)
		})
		if line == "" {
			break
		}
		suffix := strings.TrimRight(line, "。.")
		switch {
		case slices.Contains(toBooks, suffix) && in.library == "":
			in.library, line = "books", ""
			continue
		case slices.Contains(toPapers, suffix) && in.library == "":
			in.library, line = "papers", ""
			continue
		}
		token, rest := libraryImportToken(line)
		line = rest
		switch token {
		case "--library":
			value, rest := libraryImportToken(strings.TrimLeftFunc(line, unicode.IsSpace))
			if !validLibrary(value) || in.library != "" {
				return nil
			}
			in.library, line = value, rest
		case "--allow-large":
			in.allowLarge = true
		default:
			local := filepath.IsAbs(token) && !strings.HasPrefix(filepath.ToSlash(token), "//")
			ext := strings.ToLower(filepath.Ext(token))
			if !local || strings.ContainsRune(token, 0) || ext != ".pdf" && ext != ".epub" {
				return nil
			}
			if !slices.Contains(in.paths, token) {
				in.paths = append(in.paths, token)
			}
		}
	}
	if len(in.paths) == 0 {
		return nil
	}
	return in
}

func libraryImportToken(line string) (token, rest string) {
	if line == "" {
		return "", ""
	}
	if first := line[0]; first == '"' || first == '\'' || first == '\x60' {
		token, rest, closed := strings.Cut(line[1:], string(first))
		if !closed {
			return "", ""
		}
		return token, rest
	}
	if end := strings.IndexFunc(line, func(r rune) bool { return unicode.IsSpace(r) || strings.ContainsRune(",，、", r) }); end >= 0 {
		return line[:end], line[end:]
	}
	return line, ""
}

func (s *Server) importChatFiles(ctx context.Context, in *libraryImportRequest, report *libraryToolReport) (libraryImportResult, error) {
	report.fields = append(report.fields, "fileCount", len(in.paths), "allowLarge", in.allowLarge, "reused", in.result != nil)
	if in.library != "" {
		report.fields = append(report.fields, "library", in.library)
	}
	if in.result != nil {
		return *in.result, nil
	}
	result := libraryImportResult{Items: make([]libraryImportItem, 0, len(in.paths))}
	for index, path := range in.paths {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		library := in.library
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
		item := s.importChatFile(ctx, path, library, in.allowLarge)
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
	in.result = &result
	return result, nil
}

func (s *Server) importChatFile(ctx context.Context, path, library string, allowLarge bool) (item libraryImportItem) {
	item = libraryImportItem{File: filepath.Base(path), Status: "failed"}
	fail := func(phase, reason, message string) libraryImportItem {
		if ctx.Err() != nil {
			item.Status = "cancelled"
			reason, message = libraryToolCancellation(ctx.Err())
		}
		item.phase, item.ErrorCode, item.Error = phase, reason, message
		return item
	}
	info, err := os.Stat(path)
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
	file, err := os.Open(path)
	if err != nil {
		return fail("open_source", "file_open_failed", "无法打开指定的文件，请确认文件仍可读取。")
	}
	defer file.Close()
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
	doc, status, err := s.importFile(ctx, temp.Name(), item.File, library, allowLarge)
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
	case "large_paper_confirmation_required":
		return "这份 PDF 较大，请选择图书库，或在导入请求中加 --allow-large。"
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
