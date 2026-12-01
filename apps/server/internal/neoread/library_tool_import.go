package neoread

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode"
)

type libraryImportRequest struct {
	paths      []string
	library    string
	allowLarge bool
	result     *libraryImportResult
}

type libraryImportItem struct {
	File     string               `json:"file"`
	Status   string               `json:"status"`
	Document *libraryDocumentView `json:"document,omitempty"`
	Error    string               `json:"error,omitempty"`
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

func (s *Server) importChatFiles(ctx context.Context, in *libraryImportRequest) (libraryImportResult, error) {
	if in.result != nil {
		return *in.result, nil
	}
	result := libraryImportResult{Items: make([]libraryImportItem, 0, len(in.paths))}
	for _, path := range in.paths {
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
		item := s.importChatFile(ctx, path, library, in.allowLarge)
		result.Items = append(result.Items, item)
		if item.Status == "failed" {
			result.Failed++
		}
	}
	in.result = &result
	return result, nil
}

func (s *Server) importChatFile(ctx context.Context, path, library string, allowLarge bool) (item libraryImportItem) {
	item = libraryImportItem{File: filepath.Base(path), Status: "failed"}
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		item.Error = "无法读取指定的本地文件"
		return item
	}
	if info.Size() > maxImportBytes {
		item.Error = "文件超过 512 MB"
		return item
	}
	file, err := os.Open(path)
	if err != nil {
		item.Error = "无法读取指定的本地文件"
		return item
	}
	defer file.Close()
	stop := context.AfterFunc(ctx, func() { _ = file.Close() })
	defer stop()
	temp, err := os.CreateTemp(s.Store.Root, "import-*")
	if err != nil {
		item.Error = "无法暂存导入文件"
		return item
	}
	defer os.Remove(temp.Name())
	size, err := io.Copy(temp, io.LimitReader(file, maxImportBytes+1))
	closeErr := temp.Close()
	if err != nil || closeErr != nil || ctx.Err() != nil {
		item.Error = "导入文件读取中断"
		return item
	}
	if size > maxImportBytes {
		item.Error = "文件超过 512 MB"
		return item
	}
	doc, status, err := s.importFile(ctx, temp.Name(), item.File, library, allowLarge)
	switch {
	case err != nil:
		var failure importError
		if errors.As(err, &failure) && failure.code == "large-paper" {
			item.Error = "检测到 PDF 过大。可指定图书库，或在导入请求中使用 --allow-large"
		} else if strings.EqualFold(filepath.Ext(path), ".epub") && library == "papers" {
			item.Error = "论文库只支持 PDF。请选择图书库"
		} else {
			item.Error = "无法导入此文件，请检查文件格式和书库空间"
		}
	case status == 201:
		item.Status = "imported"
	default:
		item.Status = "existing"
	}
	if err == nil {
		s.connectorRevision.Add(1)
		view := libraryDocumentSummary(doc)
		item.Document = &view
	}
	return item
}
