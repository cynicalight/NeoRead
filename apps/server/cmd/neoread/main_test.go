package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"
)

var testDocuments = []document{
	{ID: "aaaa1111000000000000000000000001", Type: "pdf", Title: "Oze: Concurrency Control", Library: "papers", Tags: []string{"db"}, Folders: []string{"systems/storage"}, ReadingStatus: "reading", Metadata: metadata{Date: "2025-03", Venue: "VLDB", Creators: []creator{{Given: "Ada", Family: "Lovelace"}}}},
	{ID: "aaaa2222000000000000000000000002", Type: "pdf", Title: "Concurrency Notes", Library: "papers", ReadingStatus: "unread"},
	{ID: "bbbb3333000000000000000000000003", Type: "epub", Title: "阅读的结构", Library: "books", ReadingStatus: "read"},
}

// fakeReader serves the API the command line uses and records requests.
func fakeReader(t *testing.T) (dir string, requests *[]*http.Request) {
	t.Helper()
	seen := []*http.Request{}
	docs := make([]document, len(testDocuments))
	for i, d := range testDocuments {
		d.Tags = slices.Clone(d.Tags)
		d.Folders = slices.Clone(d.Folders)
		docs[i] = d
	}
	notes := map[string]documentNote{}
	type storedAttachment struct {
		meta paperAttachment
		hash string
		data []byte
	}
	attachments := map[string][]storedAttachment{
		testDocuments[0].ID: {
			{
				meta: paperAttachment{
					ID:         "att11111000000000000000000000001",
					DocumentID: testDocuments[0].ID,
					Kind:       "file",
					Title:      "summary.md",
					Filename:   "summary.md",
					MediaType:  "text/markdown",
					Size:       14,
					CreatedAt:  "2026-01-01T00:00:00Z",
				},
				hash: "seed-summary",
				data: []byte("# Seed Summary"),
			},
			{
				meta: paperAttachment{
					ID:         "att22222000000000000000000000002",
					DocumentID: testDocuments[0].ID,
					Kind:       "link",
					Title:      "Project Page",
					URL:        "https://example.org/oze",
					CreatedAt:  "2026-01-02T00:00:00Z",
				},
			},
		},
	}
	attSeq := 2
	findDoc := func(id string) (*document, bool) {
		for i := range docs {
			if docs[i].ID == id {
				return &docs[i], true
			}
		}
		return nil, false
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer secret" {
			w.WriteHeader(401)
			return
		}
		seen = append(seen, r)
		reply := func(v any) { _ = json.NewEncoder(w).Encode(v) }
		switch {
		case r.URL.Path == "/api/documents" && r.Method == "GET":
			reply(docs)
		case r.URL.Path == "/api/documents" && r.Method == "POST":
			file, header, _ := r.FormFile("file")
			data := make([]byte, 16)
			n, _ := file.Read(data)
			switch {
			case strings.HasPrefix(string(data[:n]), "long"):
				w.WriteHeader(409)
				reply(map[string]any{"error": "这份 PDF 有 80 页，篇幅较大", "code": "large-paper", "pages": 80})
			case header.Filename == "known.pdf":
				reply(docs[1])
			case header.Filename == "known-tagged.pdf":
				reply(docs[0])
			default:
				created := document{
					ID:      "cccc4444000000000000000000000004",
					Type:    "pdf",
					Title:   r.FormValue("library") + ":" + header.Filename,
					Library: r.FormValue("library"),
					Tags:    []string{},
					Folders: []string{},
				}
				replaced := false
				for i := range docs {
					if docs[i].ID == created.ID {
						docs[i] = created
						replaced = true
						break
					}
				}
				if !replaced {
					docs = append(docs, created)
				}
				w.WriteHeader(201)
				reply(created)
			}
		case strings.HasPrefix(r.URL.Path, "/api/documents/") && !strings.Contains(strings.TrimPrefix(r.URL.Path, "/api/documents/"), "/") && r.Method == "PATCH":
			id := strings.TrimPrefix(r.URL.Path, "/api/documents/")
			dec := json.NewDecoder(r.Body)
			dec.DisallowUnknownFields()
			var patch struct {
				Tags    *[]string `json:"tags"`
				Folders *[]string `json:"folders"`
			}
			if err := dec.Decode(&patch); err != nil {
				w.WriteHeader(400)
				reply(map[string]string{"error": "无效的请求内容"})
				return
			}
			validate := func(items []string, msg string) bool {
				if items == nil || len(items) > 30 {
					w.WriteHeader(400)
					reply(map[string]string{"error": msg})
					return false
				}
				for _, item := range items {
					trimmed := strings.TrimSpace(item)
					if trimmed == "" || utf8.RuneCountInString(trimmed) > 40 {
						w.WriteHeader(400)
						reply(map[string]string{"error": msg})
						return false
					}
				}
				return true
			}
			if patch.Tags != nil && !validate(*patch.Tags, "每个标签须为 1–40 个字符，不能包含控制字符") {
				return
			}
			if patch.Folders != nil && !validate(*patch.Folders, "分类必须为数组，最多 30 个，每个 1–40 个字符") {
				return
			}
			if d, ok := findDoc(id); ok {
				if patch.Tags != nil {
					d.Tags = slices.Clone(*patch.Tags)
				}
				if patch.Folders != nil {
					d.Folders = slices.Clone(*patch.Folders)
				}
				reply(*d)
				return
			}
			w.WriteHeader(404)
			reply(map[string]string{"error": "文档不存在"})
		case strings.HasPrefix(r.URL.Path, "/api/documents/") && strings.HasSuffix(r.URL.Path, "/note") && r.Method == "GET":
			id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/documents/"), "/note")
			reply(notes[id])
		case strings.HasPrefix(r.URL.Path, "/api/documents/") && strings.HasSuffix(r.URL.Path, "/note") && r.Method == "PUT":
			id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/documents/"), "/note")
			dec := json.NewDecoder(r.Body)
			dec.DisallowUnknownFields()
			var note documentNote
			if err := dec.Decode(&note); err != nil {
				w.WriteHeader(400)
				reply(map[string]string{"error": "无效的请求内容"})
				return
			}
			if utf8.RuneCountInString(note.Body) > 100000 {
				w.WriteHeader(400)
				reply(map[string]string{"error": "笔记最多 100000 个字符"})
				return
			}
			if _, ok := findDoc(id); !ok {
				w.WriteHeader(404)
				reply(map[string]string{"error": "文档不存在"})
				return
			}
			note.UpdatedAt = "2026-12-11T04:00:00Z"
			notes[id] = note
			reply(note)
		case strings.HasPrefix(r.URL.Path, "/api/documents/") && strings.HasSuffix(r.URL.Path, "/attachments") && r.Method == "GET":
			id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/documents/"), "/attachments")
			d, ok := findDoc(id)
			if !ok {
				w.WriteHeader(404)
				reply(map[string]string{"error": "论文不存在或已在回收站中"})
				return
			}
			if d.Type != "pdf" {
				w.WriteHeader(400)
				reply(map[string]string{"error": "只有 PDF 论文可以添加附件"})
				return
			}
			items := []paperAttachment{}
			for _, item := range attachments[id] {
				items = append(items, item.meta)
			}
			reply(items)
		case strings.HasPrefix(r.URL.Path, "/api/documents/") && strings.HasSuffix(r.URL.Path, "/attachments") && r.Method == "POST":
			id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/documents/"), "/attachments")
			d, ok := findDoc(id)
			if !ok {
				w.WriteHeader(404)
				reply(map[string]string{"error": "论文不存在或已在回收站中"})
				return
			}
			if d.Type != "pdf" {
				w.WriteHeader(400)
				reply(map[string]string{"error": "只有 PDF 论文可以添加附件"})
				return
			}
			if err := r.ParseMultipartForm(8 << 20); err != nil {
				w.WriteHeader(400)
				reply(map[string]string{"error": "文件超过 512 MB 或上传无效"})
				return
			}
			if len(r.MultipartForm.File["file"]) != 1 || len(r.MultipartForm.File) != 1 {
				w.WriteHeader(400)
				reply(map[string]string{"error": "每次请求请选择一个附件"})
				return
			}
			file, header, err := r.FormFile("file")
			if err != nil {
				w.WriteHeader(400)
				reply(map[string]string{"error": "请选择附件文件"})
				return
			}
			defer file.Close()
			raw, _ := io.ReadAll(file)
			sum := sha256.Sum256(raw)
			hash := hex.EncodeToString(sum[:])
			for _, existing := range attachments[id] {
				if existing.meta.Kind == "file" && existing.hash == hash {
					reply(existing.meta)
					return
				}
			}
			attSeq++
			name := filepath.Base(header.Filename)
			mt := mime.TypeByExtension(strings.ToLower(filepath.Ext(name)))
			if mt == "" {
				mt = "application/octet-stream"
			}
			item := storedAttachment{
				meta: paperAttachment{
					ID:         fmt.Sprintf("att%05d00000000000000000000000%d", attSeq, attSeq),
					DocumentID: id,
					Kind:       "file",
					Title:      name,
					Filename:   name,
					MediaType:  mt,
					Size:       int64(len(raw)),
					CreatedAt:  "2026-12-11T04:00:00Z",
				},
				hash: hash,
				data: raw,
			}
			attachments[id] = append(attachments[id], item)
			w.WriteHeader(201)
			reply(item.meta)
		case strings.HasPrefix(r.URL.Path, "/api/documents/") && strings.Contains(r.URL.Path, "/attachments/") && strings.HasSuffix(r.URL.Path, "/file") && r.Method == "GET":
			rest := strings.TrimPrefix(r.URL.Path, "/api/documents/")
			docID, tail, _ := strings.Cut(rest, "/attachments/")
			attID := strings.TrimSuffix(tail, "/file")
			for _, item := range attachments[docID] {
				if item.meta.ID == attID && item.meta.Kind == "file" {
					w.Header().Set("Content-Type", "application/octet-stream")
					_, _ = w.Write(item.data)
					return
				}
			}
			w.WriteHeader(404)
			reply(map[string]string{"error": "附件不存在"})
		case strings.HasPrefix(r.URL.Path, "/api/documents/") && strings.Contains(r.URL.Path, "/attachments/") && r.Method == "DELETE":
			rest := strings.TrimPrefix(r.URL.Path, "/api/documents/")
			docID, attID, _ := strings.Cut(rest, "/attachments/")
			list := attachments[docID]
			for i, item := range list {
				if item.meta.ID == attID {
					attachments[docID] = append(list[:i], list[i+1:]...)
					w.WriteHeader(204)
					return
				}
			}
			w.WriteHeader(404)
			reply(map[string]string{"error": "附件不存在"})
		case strings.HasSuffix(r.URL.Path, "/text"):
			reply(documentText{DocumentID: docs[0].ID, Type: "pdf", Units: 3, Parsed: true, Blocks: []textBlock{
				{ID: "p2-b1", Unit: 2, Label: "paragraph_title", Text: "Evaluation", Translation: "评估"},
				{ID: "p2-b2", Unit: 2, Label: "text", Text: "Oze wins.", Translation: ""},
				{ID: "p2-b3", Unit: 2, Label: "text", Text: "ada@example.com", Translation: "ada@example.com"},
				{ID: "p3-b1", Unit: 3, Label: "table", Text: "Table 1: Results.", Translation: "表 1：结果。"},
			}})
		case r.URL.Path == "/api/search":
			reply([]searchHit{{DocumentID: docs[0].ID, Title: "Oze", Type: "pdf", Unit: 2, BlockID: "p2-b2", Side: "translation", Excerpt: "…胜出…"}})
		case strings.HasSuffix(r.URL.Path, "/annotations"):
			reply([]annotation{
				{ID: "1", Kind: "highlight", Location: json.RawMessage(`{"type":"pdf","page":4}`), Quote: "important\nline"},
				{ID: "2", Kind: "question", Location: json.RawMessage(`{"type":"pdf","page":5}`), Note: "Why?", AnswerID: "m1"},
			})
		case strings.HasSuffix(r.URL.Path, "/messages"):
			reply([]map[string]string{{"id": "m1", "content": "Because."}})
		default:
			w.WriteHeader(404)
			reply(map[string]string{"error": "文档不存在"})
		}
	}))
	t.Cleanup(server.Close)
	dir = t.TempDir()
	data, _ := json.Marshal(discovery{URL: server.URL, Token: "secret", Version: "test"})
	if err := os.WriteFile(filepath.Join(dir, "server.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_DATA", dir)
	return dir, &seen
}

func runCLI(t *testing.T, args ...string) (string, error) {
	t.Helper()
	var out bytes.Buffer
	err := run(args, &out)
	return out.String(), err
}

func runCLIWithInput(t *testing.T, input string, args ...string) (string, error) {
	t.Helper()
	var out bytes.Buffer
	err := runWithInput(args, strings.NewReader(input), &out)
	return out.String(), err
}
func exitCode(err error) int {
	var exit exitError
	if errors.As(err, &exit) {
		return exit.code
	}
	if err != nil {
		return 1
	}
	return 0
}

func TestOptionsMayFollowArguments(t *testing.T) {
	fs := flag.NewFlagSet("t", flag.ContinueOnError)
	pages := fs.String("pages", "", "")
	asJSON := fs.Bool("json", false, "")
	args, err := parseInterleaved(fs, []string{"doc", "--pages", "3-5", "more", "--json", "--", "--literal"})
	if err != nil || *pages != "3-5" || !*asJSON || strings.Join(args, " ") != "doc more --literal" {
		t.Fatalf("%v %q %v %v", err, *pages, *asJSON, args)
	}
}

func TestParseRange(t *testing.T) {
	for raw, want := range map[string][2]int{"3": {3, 3}, "3-5": {3, 5}, " 2-": {2, 0}} {
		from, to, err := parseRange(raw)
		if err != nil || from != want[0] || to != want[1] {
			t.Fatalf("%q: %d %d %v", raw, from, to, err)
		}
	}
	for _, raw := range []string{"", "0", "5-3", "a-b", "-2"} {
		if _, _, err := parseRange(raw); exitCode(err) != 2 {
			t.Fatalf("%q accepted", raw)
		}
	}
}

func TestDocumentReferences(t *testing.T) {
	fakeReader(t)
	for ref, title := range map[string]string{"aaaa1111": "Oze: Concurrency Control", "bbbb3333000000000000000000000003": "阅读的结构", "oze": "Oze: Concurrency Control", "阅读": "阅读的结构"} {
		out, err := runCLI(t, "show", ref, "--json")
		if err != nil || !strings.Contains(out, `"title": "`+title+`"`) {
			t.Fatalf("%s: %v %s", ref, err, out)
		}
	}
	_, err := runCLI(t, "show", "aaaa")
	if err == nil || !strings.Contains(err.Error(), "2 份文档") || !strings.Contains(err.Error(), "aaaa2222") {
		t.Fatalf("ambiguous prefix: %v", err)
	}
	if _, err = runCLI(t, "show", "concurrency"); err == nil {
		t.Fatal("ambiguous title accepted")
	}
	if _, err = runCLI(t, "show", "missing"); exitCode(err) != 1 {
		t.Fatalf("missing document: %v", err)
	}
	if _, err = runCLI(t, "show"); exitCode(err) != 2 {
		t.Fatalf("missing argument: %v", err)
	}
}

func TestListFilters(t *testing.T) {
	fakeReader(t)
	cases := []struct {
		want string
		args []string
	}{
		{"aaaa1111 aaaa2222 bbbb3333", []string{"list"}},
		{"aaaa1111 aaaa2222", []string{"list", "--library", "papers"}},
		{"bbbb3333", []string{"list", "--type", "epub"}},
		{"aaaa1111", []string{"list", "--tag", "DB", "--status", "reading"}},
		{"aaaa1111", []string{"list", "--folder", "systems"}},
		{"aaaa2222", []string{"list", "--query", "notes"}},
		{"aaaa1111", []string{"list", "--query", "concurrency", "--limit", "1"}},
	}
	for _, c := range cases {
		out, err := runCLI(t, c.args...)
		if err != nil {
			t.Fatal(err)
		}
		got := []string{}
		for _, line := range strings.Split(out, "\n") {
			if fields := strings.Fields(line); len(fields) > 0 && len(fields[0]) == 8 {
				got = append(got, fields[0])
			}
		}
		if strings.Join(got, " ") != c.want {
			t.Fatalf("%v: %v\n%s", c.args, got, out)
		}
	}
	out, _ := runCLI(t, "list", "--library", "papers")
	if !strings.Contains(out, "Oze: Concurrency Control（Ada Lovelace，2025，VLDB）  #db") || !strings.Contains(out, "共 2 份") {
		t.Fatalf("%s", out)
	}
	if _, err := runCLI(t, "list", "--library", "films"); exitCode(err) != 2 {
		t.Fatal("unknown library accepted")
	}
}

func TestReadFormatsPagesAndTranslations(t *testing.T) {
	_, requests := fakeReader(t)
	out, err := runCLI(t, "read", "oze", "--pages", "2-", "--side", "both")
	if err != nil {
		t.Fatal(err)
	}
	last := (*requests)[len(*requests)-1].URL.Query()
	if last.Get("from") != "2" || last.Has("to") || last.Get("side") != "both" {
		t.Fatalf("query: %v", last)
	}
	for _, want := range []string{"# Oze: Concurrency Control", "## 第 2 页", "### Evaluation\n\n译：评估", "Oze wins.", "## 第 3 页", "[表格] Table 1: Results.", "（1 段尚未翻译）"} {
		if !strings.Contains(out, want) {
			t.Fatalf("missing %q in\n%s", want, out)
		}
	}
	if strings.Count(out, "ada@example.com") != 1 {
		t.Fatalf("unchanged translation printed twice:\n%s", out)
	}
	out, _ = runCLI(t, "read", "oze", "--side", "translation")
	if strings.Contains(out, "Oze wins.") || !strings.Contains(out, "### 评估") {
		t.Fatalf("translation side:\n%s", out)
	}
	if _, err = runCLI(t, "read", "阅读", "--pages", "1"); exitCode(err) != 2 {
		t.Fatal("pages accepted for an EPUB")
	}
	if _, err = runCLI(t, "read", "oze", "--chapters", "1"); exitCode(err) != 2 {
		t.Fatal("chapters accepted for a PDF")
	}
	if _, err = runCLI(t, "read", "oze", "--side", "all"); exitCode(err) != 2 {
		t.Fatal("unknown side accepted")
	}
}

func TestSearchAndAnnotations(t *testing.T) {
	_, requests := fakeReader(t)
	out, err := runCLI(t, "search", "oze", "wins", "--doc", "aaaa1111", "--library", "papers", "--limit", "1")
	if err != nil {
		t.Fatal(err)
	}
	q := (*requests)[len(*requests)-1].URL.Query()
	if q.Get("q") != "oze wins" || q.Get("document") != testDocuments[0].ID || q.Get("limit") != "1" || q.Get("library") != "papers" {
		t.Fatalf("query: %v", q)
	}
	if !strings.Contains(out, "aaaa1111  Oze  第 2 页  [译文]\n    …胜出…") || !strings.Contains(out, "已达上限") {
		t.Fatalf("%s", out)
	}
	out, err = runCLI(t, "annotations", "oze")
	if err != nil || !strings.Contains(out, "[高亮] 第 4 页\n  > important\n  > line") || !strings.Contains(out, "[问题] 第 5 页\n  Why?\n  回答：Because.") {
		t.Fatalf("%v\n%s", err, out)
	}
	out, _ = runCLI(t, "annotations", "oze", "--kind", "highlight", "--json")
	var list []annotation
	if json.Unmarshal([]byte(out), &list) != nil || len(list) != 1 || list[0].Kind != "highlight" {
		t.Fatalf("%s", out)
	}
}

func TestImportReportsEachFile(t *testing.T) {
	_, requests := fakeReader(t)
	dir := t.TempDir()
	write := func(name, content string) string {
		path := filepath.Join(dir, name)
		_ = os.WriteFile(path, []byte(content), 0600)
		return path
	}
	fresh, known, long, text := write("fresh.pdf", "%PDF"), write("known.pdf", "%PDF"), write("long.pdf", "long"), write("notes.txt", "x")
	out, err := runCLI(t, "import", fresh, known, long, text, filepath.Join(dir, "gone.pdf"))
	if exitCode(err) != 1 || !strings.Contains(err.Error(), "3 个文件导入失败") {
		t.Fatalf("%v", err)
	}
	for _, want := range []string{"已导入  cccc4444  papers:fresh.pdf", "已存在  aaaa2222  Concurrency Notes（论文库）", "80 页", "--allow-large", "notes.txt：只支持 PDF 和 EPUB", "gone.pdf：无法读取文件"} {
		if !strings.Contains(out, want) {
			t.Fatalf("missing %q in\n%s", want, out)
		}
	}
	// Only the three PDFs reached NeoRead.
	uploads := 0
	for _, r := range *requests {
		if r.Method == "POST" {
			uploads++
		}
	}
	if uploads != 3 {
		t.Fatalf("%d uploads", uploads)
	}
	out, err = runCLI(t, "import", "--library", "books", "--allow-large", fresh, "--json")
	var results []importResult
	if err != nil || json.Unmarshal([]byte(out), &results) != nil || results[0].Status != "imported" || results[0].Document.Title != "books:fresh.pdf" {
		t.Fatalf("%v %s", err, out)
	}
}

func TestConnectionFailures(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("NEOREAD_DATA", dir)
	if _, err := runCLI(t, "list"); exitCode(err) != 3 {
		t.Fatalf("no discovery file: %v", err)
	}
	write := func(d discovery) {
		data, _ := json.Marshal(d)
		_ = os.WriteFile(filepath.Join(dir, "server.json"), data, 0600)
	}
	closed := httptest.NewServer(http.NotFoundHandler())
	closed.Close()
	write(discovery{URL: closed.URL, Token: "secret"})
	if _, err := runCLI(t, "list"); exitCode(err) != 3 {
		t.Fatalf("stale discovery file: %v", err)
	}
	write(discovery{URL: "http://example.com", Token: "secret"})
	if _, err := runCLI(t, "list"); err == nil || !strings.Contains(err.Error(), "不是本机地址") {
		t.Fatalf("remote address accepted: %v", err)
	}
	fakeReader(t)
	data, _ := os.ReadFile(filepath.Join(os.Getenv("NEOREAD_DATA"), "server.json"))
	var d discovery
	_ = json.Unmarshal(data, &d)
	d.Token = "old"
	write(d)
	t.Setenv("NEOREAD_DATA", dir)
	if _, err := runCLI(t, "list"); exitCode(err) != 3 || !strings.Contains(err.Error(), "过期") {
		t.Fatalf("stale token: %v", err)
	}
	if out, err := runCLI(t, "help"); err != nil || !strings.Contains(out, "neoread <命令>") {
		t.Fatal("help needs no running NeoRead")
	}
	if _, err := runCLI(t, "launch"); exitCode(err) != 2 {
		t.Fatal("unknown command accepted")
	}
}

func TestTagCommand(t *testing.T) {
	_, requests := fakeReader(t)

	// Read-only listing sends no PATCH.
	out, err := runCLI(t, "tag", "oze")
	if err != nil || !strings.Contains(out, "aaaa1111  Oze: Concurrency Control") || !strings.Contains(out, "标签：db") {
		t.Fatalf("read-only tag: %v\n%s", err, out)
	}
	for _, r := range *requests {
		if r.Method == "PATCH" {
			t.Fatal("read-only tag unexpectedly sent PATCH")
		}
	}

	// Read-only JSON on empty tags returns [].
	out, err = runCLI(t, "tag", "aaaa2222", "--json")
	var res tagResult
	if err != nil || json.Unmarshal([]byte(out), &res) != nil || res.DocumentID != testDocuments[1].ID || res.Tags == nil || len(res.Tags) != 0 {
		t.Fatalf("read-only empty tag json: %v\n%s", err, out)
	}

	// Idempotent add with duplicates (case-insensitive) preserves unrelated tags.
	out, err = runCLI(t, "tag", "oze", "--add", "systems", "--add", "DB", "--add", "vldb")
	if err != nil || !strings.Contains(out, "已更新  aaaa1111") || !strings.Contains(out, "标签：db，systems，vldb") {
		t.Fatalf("add tags: %v\n%s", err, out)
	}

	// Remove (case-insensitive) + missing tag is idempotent and keeps unrelated tags.
	out, err = runCLI(t, "tag", "oze", "--remove", "SYSTEMS", "--remove", "nonexistent", "--json")
	if err != nil || json.Unmarshal([]byte(out), &res) != nil || !slices.Equal(res.Tags, []string{"db", "vldb"}) {
		t.Fatalf("remove tags: %v\n%s", err, out)
	}

	// Combined remove and add can re-case or swap tags in one call.
	out, err = runCLI(t, "tag", "oze", "--remove", "db", "--add", "Database", "--json")
	if err != nil || json.Unmarshal([]byte(out), &res) != nil || !slices.Equal(res.Tags, []string{"vldb", "Database"}) {
		t.Fatalf("swap tags: %v\n%s", err, out)
	}

	// Clearing all tags sends empty array [] and prints （无）.
	out, err = runCLI(t, "tag", "oze", "--remove", "vldb", "--remove", "database")
	if err != nil || !strings.Contains(out, "标签：（无）") {
		t.Fatalf("clear tags: %v\n%s", err, out)
	}

	// Validation & error paths.
	if _, err = runCLI(t, "tag"); exitCode(err) != 2 {
		t.Fatalf("missing doc arg: %v", err)
	}
	if _, err = runCLI(t, "tag", "oze", "--add", "   "); exitCode(err) != 2 {
		t.Fatalf("blank tag accepted: %v", err)
	}
	if _, err = runCLI(t, "tag", "oze", "--add", strings.Repeat("x", 41)); exitCode(err) != 1 || !strings.Contains(err.Error(), "40") {
		t.Fatalf("server validation error not surfaced: %v", err)
	}
}

func TestFolderCommand(t *testing.T) {
	_, requests := fakeReader(t)

	// Read-only listing sends no PATCH.
	out, err := runCLI(t, "folder", "oze")
	if err != nil || !strings.Contains(out, "分类：systems/storage") {
		t.Fatalf("read-only folder: %v\n%s", err, out)
	}
	for _, r := range *requests {
		if r.Method == "PATCH" {
			t.Fatal("read-only folder unexpectedly sent PATCH")
		}
	}

	// Empty folder text output.
	out, err = runCLI(t, "folder", "aaaa2222")
	if err != nil || !strings.Contains(out, "还没有分类") {
		t.Fatalf("empty folder text: %v\n%s", err, out)
	}

	// Idempotent add preserves existing nested folder.
	out, err = runCLI(t, "folder", "oze", "--add", "ml/vla", "--add", "Systems/Storage", "--json")
	var res folderResult
	if err != nil || json.Unmarshal([]byte(out), &res) != nil || !slices.Equal(res.Folders, []string{"systems/storage", "ml/vla"}) {
		t.Fatalf("add folders: %v\n%s", err, out)
	}

	// Remove one folder preserves the other.
	out, err = runCLI(t, "folder", "oze", "--remove", "systems/storage")
	if err != nil || !strings.Contains(out, "已更新  aaaa1111") || !strings.Contains(out, "分类：ml/vla") {
		t.Fatalf("remove folder: %v\n%s", err, out)
	}

	// Blank folder fails with exit code 2.
	if _, err = runCLI(t, "folder", "oze", "--remove", ""); exitCode(err) != 2 {
		t.Fatalf("blank folder accepted: %v", err)
	}
}

func TestImportWithTagsAndFolders(t *testing.T) {
	_, requests := fakeReader(t)
	dir := t.TempDir()
	write := func(name, content string) string {
		path := filepath.Join(dir, name)
		_ = os.WriteFile(path, []byte(content), 0600)
		return path
	}
	fresh := write("fresh.pdf", "%PDF")
	knownTagged := write("known-tagged.pdf", "%PDF")

	// Pre-flight validation rejects blank tag before any HTTP request.
	if _, err := runCLI(t, "import", fresh, "--tag", " "); exitCode(err) != 2 {
		t.Fatalf("blank import tag accepted: %v", err)
	}
	if len(*requests) != 0 {
		t.Fatalf("expected 0 requests on invalid tag, got %d", len(*requests))
	}

	// Import both a fresh file and an existing tagged/foldered document.
	out, err := runCLI(t, "import", fresh, knownTagged, "--tag", "ml", "--tag", "DB", "--folder", "ai/agents", "--folder", "systems/storage", "--json")
	if err != nil {
		t.Fatalf("import with metadata: %v\n%s", err, out)
	}
	var results []importResult
	if err := json.Unmarshal([]byte(out), &results); err != nil || len(results) != 2 {
		t.Fatalf("decode import json: %v\n%s", err, out)
	}
	if results[0].Status != "imported" || results[0].MetadataApplied == nil || !*results[0].MetadataApplied {
		t.Fatalf("fresh result: %+v", results[0])
	}
	if !slices.Equal(results[0].Document.Tags, []string{"ml", "DB"}) || !slices.Equal(results[0].Document.Folders, []string{"ai/agents", "systems/storage"}) {
		t.Fatalf("fresh metadata: tags=%v folders=%v", results[0].Document.Tags, results[0].Document.Folders)
	}
	// Duplicate import merges idempotently without losing existing tags/folders or casing.
	if results[1].Status != "existing" || results[1].MetadataApplied == nil || !*results[1].MetadataApplied {
		t.Fatalf("existing result: %+v", results[1])
	}
	if !slices.Equal(results[1].Document.Tags, []string{"db", "ml"}) || !slices.Equal(results[1].Document.Folders, []string{"systems/storage", "ai/agents"}) {
		t.Fatalf("existing merged metadata: tags=%v folders=%v", results[1].Document.Tags, results[1].Document.Folders)
	}

	// Text output includes updated tags/folders summary.
	out, err = runCLI(t, "import", knownTagged, "--tag", "survey", "--folder", "reading-list")
	if err != nil {
		t.Fatalf("text import with metadata: %v\n%s", err, out)
	}
	if !strings.Contains(out, "已存在  aaaa1111") || !strings.Contains(out, "标签：db，ml，survey") || !strings.Contains(out, "分类：systems/storage，ai/agents，reading-list") {
		t.Fatalf("unexpected text output:\n%s", out)
	}

	// Server PATCH failure after successful upload reports metadataApplied=false and exit code 1.
	out, err = runCLI(t, "import", fresh, "--tag", strings.Repeat("a", 41), "--json")
	if exitCode(err) != 1 {
		t.Fatalf("expected exit code 1 on patch failure, got %v", err)
	}
	results = nil
	if json.Unmarshal([]byte(out), &results) != nil || len(results) != 1 || results[0].Status != "imported" || results[0].MetadataApplied == nil || *results[0].MetadataApplied || results[0].Error == "" {
		t.Fatalf("unexpected patch failure json:\n%s", out)
	}
}

func TestNoteReadAndWrite(t *testing.T) {
	fakeReader(t)

	// Read empty note (backwards compatible).
	out, err := runCLI(t, "note", "oze")
	if err != nil || !strings.Contains(out, "还没有笔记") {
		t.Fatalf("empty note: %v\n%s", err, out)
	}

	// Write with --set and read back.
	out, err = runCLI(t, "note", "oze", "--set", "第一行笔记")
	if err != nil || !strings.Contains(out, "已更新笔记  aaaa1111") || !strings.Contains(out, "5 字") {
		t.Fatalf("set note: %v\n%s", err, out)
	}
	out, err = runCLI(t, "note", "oze")
	if err != nil || strings.TrimSpace(out) != "第一行笔记" {
		t.Fatalf("read back note: %v\n%s", err, out)
	}

	// Append with --set --append joins with a newline instead of overwriting.
	out, err = runCLI(t, "note", "oze", "--set", "第二行补充", "--append", "--json")
	var saved documentNote
	if err != nil || json.Unmarshal([]byte(out), &saved) != nil || saved.Body != "第一行笔记\n第二行补充" || saved.UpdatedAt == "" {
		t.Fatalf("append note json: %v\n%s", err, out)
	}

	// Write from a local file with --file.
	notePath := filepath.Join(t.TempDir(), "paper.md")
	if err := os.WriteFile(notePath, []byte("# Title\nBody\n"), 0600); err != nil {
		t.Fatal(err)
	}
	out, err = runCLI(t, "note", "oze", "--file", notePath, "--json")
	if err != nil || json.Unmarshal([]byte(out), &saved) != nil || saved.Body != "# Title\nBody\n" {
		t.Fatalf("file note: %v\n%s", err, out)
	}

	// Append from stdin via --file -.
	out, err = runCLIWithInput(t, "来自标准输入", "note", "oze", "--file", "-", "--append", "--json")
	if err != nil || json.Unmarshal([]byte(out), &saved) != nil || saved.Body != "# Title\nBody\n来自标准输入" {
		t.Fatalf("stdin append note: %v\n%s", err, out)
	}

	// Append onto an empty document note starts cleanly without a leading newline.
	out, err = runCLI(t, "note", "aaaa2222", "--set", "首条笔记", "--append", "--json")
	if err != nil || json.Unmarshal([]byte(out), &saved) != nil || saved.Body != "首条笔记" {
		t.Fatalf("append empty note: %v\n%s", err, out)
	}

	// Explicitly clearing a note with --set "" works instead of falling back to read.
	out, err = runCLI(t, "note", "oze", "--set", "", "--json")
	if err != nil || json.Unmarshal([]byte(out), &saved) != nil || saved.Body != "" {
		t.Fatalf("clear note: %v\n%s", err, out)
	}

	// Error paths.
	if _, err = runCLI(t, "note", "oze", "--set", "a", "--file", notePath); exitCode(err) != 2 {
		t.Fatalf("--set and --file conflict not rejected: %v", err)
	}
	if _, err = runCLI(t, "note", "oze", "--append"); exitCode(err) != 2 {
		t.Fatalf("bare --append not rejected: %v", err)
	}
	if _, err = runCLI(t, "note", "oze", "--file", filepath.Join(t.TempDir(), "missing.md")); exitCode(err) != 1 {
		t.Fatalf("missing file not rejected: %v", err)
	}
	if _, err = runCLI(t, "note", "oze", "--set", strings.Repeat("x", 100001)); exitCode(err) != 1 || !strings.Contains(err.Error(), "100000") {
		t.Fatalf("oversized note error not surfaced: %v", err)
	}
}

func TestAttachmentsCommands(t *testing.T) {
	fakeReader(t)

	// Shorthand `attachments <doc>` and explicit `attachments list <doc>`.
	out, err := runCLI(t, "attachments", "oze")
	if err != nil || !strings.Contains(out, "att11111  FILE  summary.md") || !strings.Contains(out, "att22222  LINK  Project Page  https://example.org/oze") || !strings.Contains(out, "共 2 个附件") {
		t.Fatalf("attachments shorthand list: %v\n%s", err, out)
	}
	out, err = runCLI(t, "attachments", "list", "oze", "--json")
	var listed []paperAttachment
	if err != nil || json.Unmarshal([]byte(out), &listed) != nil || len(listed) != 2 || listed[0].Filename != "summary.md" {
		t.Fatalf("attachments list json: %v\n%s", err, out)
	}

	// Upload multiple files + deduplication on re-upload + failure on missing file.
	srcDir := t.TempDir()
	mdFile := filepath.Join(srcDir, "notes.md")
	imgFile := filepath.Join(srcDir, "fig1.png")
	_ = os.WriteFile(mdFile, []byte("## Findings\nGreat result."), 0600)
	_ = os.WriteFile(imgFile, []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a}, 0600)

	out, err = runCLI(t, "attachments", "add", "oze", mdFile, imgFile)
	if err != nil || !strings.Contains(out, "已添加") || !strings.Contains(out, "notes.md") || !strings.Contains(out, "fig1.png") {
		t.Fatalf("attachments add: %v\n%s", err, out)
	}

	// Re-uploading the same file reports existing (HTTP 200), alongside a missing file reporting failed.
	out, err = runCLI(t, "attachments", "add", "oze", mdFile, filepath.Join(srcDir, "gone.md"), "--json")
	if exitCode(err) != 1 {
		t.Fatalf("expected exit code 1 with partial add failure, got %v", err)
	}
	var addResults []attachmentAddResult
	if json.Unmarshal([]byte(out), &addResults) != nil || len(addResults) != 2 {
		t.Fatalf("add json: %s", out)
	}
	if addResults[0].Status != "existing" || addResults[0].Attachment == nil || addResults[0].Attachment.Filename != "notes.md" {
		t.Fatalf("dedupe result: %+v", addResults[0])
	}
	if addResults[1].Status != "failed" || addResults[1].Error == "" {
		t.Fatalf("missing file result: %+v", addResults[1])
	}

	// Download by filename to explicit --out file path.
	downloadDir := t.TempDir()
	explicitOut := filepath.Join(downloadDir, "saved-notes.md")
	out, err = runCLI(t, "attachments", "get", "oze", "notes.md", "--out", explicitOut, "--json")
	var dl attachmentDownloadResult
	if err != nil || json.Unmarshal([]byte(out), &dl) != nil || dl.Path != explicitOut || dl.Bytes != int64(len("## Findings\nGreat result.")) {
		t.Fatalf("get explicit --out: %v\n%s", err, out)
	}
	gotBytes, err := os.ReadFile(explicitOut)
	if err != nil || string(gotBytes) != "## Findings\nGreat result." {
		t.Fatalf("downloaded content mismatch: %v %q", err, gotBytes)
	}

	// Download by ID prefix into an existing directory passed via --out.
	out, err = runCLI(t, "attachments", "get", "oze", "att11111", "--out", downloadDir)
	if err != nil || !strings.Contains(out, "已下载  att11111") {
		t.Fatalf("get into dir: %v\n%s", err, out)
	}
	gotBytes, err = os.ReadFile(filepath.Join(downloadDir, "summary.md"))
	if err != nil || string(gotBytes) != "# Seed Summary" {
		t.Fatalf("downloaded seed content mismatch: %v %q", err, gotBytes)
	}

	// Download with default destination writes into current working directory.
	cwdDir := t.TempDir()
	t.Chdir(cwdDir)
	out, err = runCLI(t, "attachments", "get", "oze", "fig1.png")
	if err != nil || !strings.Contains(out, "fig1.png -> fig1.png") {
		t.Fatalf("get default cwd: %v\n%s", err, out)
	}
	gotBytes, err = os.ReadFile(filepath.Join(cwdDir, "fig1.png"))
	if err != nil || len(gotBytes) != 8 {
		t.Fatalf("downloaded binary mismatch: %v %v", err, gotBytes)
	}

	// Refusing to download a link attachment cleanly.
	if _, err = runCLI(t, "attachments", "get", "oze", "att22222"); exitCode(err) != 1 || !strings.Contains(err.Error(), "链接") {
		t.Fatalf("link download not refused cleanly: %v", err)
	}

	// Ambiguous attachment prefix lists candidates and asks for ID.
	if _, err = runCLI(t, "attachments", "get", "oze", "att0000"); exitCode(err) != 1 || !strings.Contains(err.Error(), "对应 2 个附件") {
		t.Fatalf("ambiguous attachment not rejected cleanly: %v", err)
	}

	// Remove by filename and by ID prefix.
	out, err = runCLI(t, "attachments", "remove", "oze", "notes.md", "--json")
	var rm attachmentRemoveResult
	if err != nil || json.Unmarshal([]byte(out), &rm) != nil || !rm.Removed || rm.Attachment.Filename != "notes.md" {
		t.Fatalf("remove by filename: %v\n%s", err, out)
	}
	out, err = runCLI(t, "attachments", "remove", "oze", "att22222")
	if err != nil || !strings.Contains(out, "已删除  att22222  Project Page") {
		t.Fatalf("remove by id: %v\n%s", err, out)
	}

	// Verify list reflects deletions (summary.md + fig1.png remain).
	out, err = runCLI(t, "attachments", "list", "oze", "--json")
	listed = nil
	if err != nil || json.Unmarshal([]byte(out), &listed) != nil || len(listed) != 2 {
		t.Fatalf("list after remove: %v\n%s", err, out)
	}

	// Server error on EPUB document and usage errors.
	if _, err = runCLI(t, "attachments", "阅读"); exitCode(err) != 1 || !strings.Contains(err.Error(), "PDF") {
		t.Fatalf("epub attachments error not surfaced: %v", err)
	}
	if _, err = runCLI(t, "attachments", "list", "oze", "--out", "x"); exitCode(err) != 2 {
		t.Fatalf("--out on list accepted: %v", err)
	}
	if _, err = runCLI(t, "attachments", "unknown", "oze"); exitCode(err) != 2 {
		t.Fatalf("unknown subcommand accepted: %v", err)
	}
	if _, err = runCLI(t, "attachments"); exitCode(err) != 2 {
		t.Fatalf("missing args accepted: %v", err)
	}
}

type fakeTranslationEnv struct {
	mu           sync.Mutex
	docs         []document
	assistance   map[string]processingStatus
	assistQueue  map[string][]processingStatus
	translations map[string][]map[string]any
	epubChapters map[string][]map[string]any
	parsed       map[string]bool
	classifySeq  map[string][]document
	calls        []string
	rangeReqs    []map[string]any
	chapterReqs  []map[string]any
	assistReqs   []map[string]any
}

func setupTranslationServer(t *testing.T) *fakeTranslationEnv {
	t.Helper()
	oldInterval := pollInterval
	pollInterval = 5 * time.Millisecond
	t.Cleanup(func() { pollInterval = oldInterval })

	env := &fakeTranslationEnv{
		docs: []document{
			{
				ID: "paper111000000000000000000000001", Type: "pdf", Title: "Parsed Manual Paper",
				Library: "papers", Category: "article", CategorySource: "default", ClassificationStatus: "pending",
				Tags: []string{}, Folders: []string{},
			},
			{
				ID: "paper222000000000000000000000002", Type: "pdf", Title: "Enabled Paper",
				Library: "papers", Category: "paper", CategorySource: "ai", ClassificationStatus: "done",
				Tags: []string{}, Folders: []string{},
			},
			{
				ID: "paper333000000000000000000000003", Type: "pdf", Title: "Unparsed Paper",
				Library: "papers", Category: "article", CategorySource: "manual", ClassificationStatus: "done",
				Tags: []string{}, Folders: []string{},
			},
			{
				ID: "book4444000000000000000000000004", Type: "pdf", Title: "Distributed Systems Book",
				Library: "books", Category: "book", CategorySource: "default", ClassificationStatus: "pending",
				Tags: []string{}, Folders: []string{},
			},
			{
				ID: "epub5555000000000000000000000005", Type: "epub", Title: "Structure of Reading",
				Library: "books", Category: "book", CategorySource: "default", ClassificationStatus: "pending",
				Tags: []string{}, Folders: []string{},
			},
		},
		assistance: map[string]processingStatus{
			"paper111000000000000000000000001": {
				DocumentID: "paper111000000000000000000000001", Phase: "translating", Status: "paused",
				Enabled: false, ManualTranslation: true, PagesDone: 10, PagesTotal: 10,
				TranslationsDone: 0, TranslationsTotal: 12, Detail: "解析完成，等待手动翻译",
				Translating: &processingStage{Status: "paused", Detail: "等待手动翻译"},
			},
			"paper222000000000000000000000002": {
				DocumentID: "paper222000000000000000000000002", Phase: "translating", Status: "running",
				Enabled: true, PagesDone: 6, PagesTotal: 6,
				TranslationsDone: 3, TranslationsTotal: 8, Detail: "正在翻译正文",
				Translating: &processingStage{Status: "running", Detail: "正在翻译正文"},
			},
			"paper333000000000000000000000003": {
				DocumentID: "paper333000000000000000000000003", Phase: "learning", Status: "queued",
				Enabled: true, PagesDone: 0, PagesTotal: 0, Detail: "等待解析 PDF",
			},
			"book4444000000000000000000000004": {
				DocumentID: "book4444000000000000000000000004", Phase: "ready", Status: "complete",
				Enabled: true, Detail: "可按章节翻译",
				Translating: &processingStage{Status: "complete", Detail: "可按章节翻译"},
			},
			"epub5555000000000000000000000005": {
				DocumentID: "epub5555000000000000000000000005", Phase: "ready", Status: "complete",
				Enabled: true, Detail: "可按章节翻译",
				Translating: &processingStage{Status: "complete", Detail: "可按章节翻译"},
			},
		},
		assistQueue: map[string][]processingStatus{},
		translations: map[string][]map[string]any{
			"paper111000000000000000000000001": {
				{"blockId": "p1-b1", "status": "complete"},
				{"blockId": "p1-b2", "status": "complete"},
			},
			"paper333000000000000000000000003": {
				{"blockId": "p1-b1", "status": "complete"},
				{"blockId": "p1-b2", "status": "complete"},
				{"blockId": "p2-b1", "status": "idle"},
			},
			"book4444000000000000000000000004": {
				{"blockId": "p1-b1", "status": "complete"},
			},
		},
		epubChapters: map[string][]map[string]any{
			"epub5555000000000000000000000005": {
				{"href": "text/ch1.xhtml", "title": "第一章 引言", "index": 0, "characters": 800},
				{"href": "text/ch2.xhtml", "title": "第二章 结构", "index": 1, "characters": 1500},
				{"href": "text/ch3.xhtml", "title": "第三章 总结", "index": 2, "characters": 900},
			},
		},
		parsed: map[string]bool{
			"paper111000000000000000000000001": true,
			"paper222000000000000000000000002": true,
			"paper333000000000000000000000003": false,
			"book4444000000000000000000000004": false,
		},
		classifySeq: map[string][]document{},
	}

	findDoc := func(id string) (*document, bool) {
		for i := range env.docs {
			if env.docs[i].ID == id {
				return &env.docs[i], true
			}
		}
		return nil, false
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer secret" {
			w.WriteHeader(401)
			return
		}
		env.mu.Lock()
		defer env.mu.Unlock()
		env.calls = append(env.calls, r.Method+" "+r.URL.Path)
		reply := func(code int, v any) {
			w.WriteHeader(code)
			_ = json.NewEncoder(w).Encode(v)
		}

		switch {
		case r.URL.Path == "/api/documents" && r.Method == "GET":
			for i := range env.docs {
				if seq := env.classifySeq[env.docs[i].ID]; len(seq) > 0 {
					env.docs[i] = seq[0]
					env.classifySeq[env.docs[i].ID] = seq[1:]
				}
			}
			reply(200, env.docs)

		case r.URL.Path == "/api/documents" && r.Method == "POST":
			_, header, _ := r.FormFile("file")
			lib := r.FormValue("library")
			switch header.Filename {
			case "existing-parsed.pdf":
				reply(200, env.docs[0])
			case "existing-manual.pdf":
				reply(200, env.docs[2])
			case "fresh-book.epub":
				created := document{
					ID: "epub9999000000000000000000000009", Type: "epub", Title: "Fresh EPUB",
					Library: "books", Category: "book", CategorySource: "default", ClassificationStatus: "pending",
					Tags: []string{}, Folders: []string{},
				}
				env.docs = append(env.docs, created)
				env.assistance[created.ID] = processingStatus{
					DocumentID: created.ID, Phase: "ready", Status: "complete", Enabled: true, Detail: "可按章节翻译",
				}
				reply(201, created)
			default:
				created := document{
					ID: "fresh777000000000000000000000007", Type: "pdf", Title: "Fresh Paper",
					Library: lib, Category: "article", CategorySource: "default", ClassificationStatus: "pending",
					Tags: []string{}, Folders: []string{},
				}
				env.docs = append(env.docs, created)
				env.assistance[created.ID] = processingStatus{
					DocumentID: created.ID, Phase: "learning", Status: "queued", Enabled: true, Detail: "等待解析 PDF",
				}
				env.parsed[created.ID] = false
				reply(201, created)
			}

		case strings.HasPrefix(r.URL.Path, "/api/documents/") && strings.HasSuffix(r.URL.Path, "/assistance") && r.Method == "GET":
			id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/documents/"), "/assistance")
			if _, ok := findDoc(id); !ok {
				reply(404, map[string]string{"error": "文档不存在"})
				return
			}
			if q := env.assistQueue[id]; len(q) > 0 {
				next := q[0]
				env.assistQueue[id] = q[1:]
				env.assistance[id] = next
				if next.Phase != "learning" {
					env.parsed[id] = true
				}
			}
			reply(200, env.assistance[id])

		case strings.HasPrefix(r.URL.Path, "/api/documents/") && strings.HasSuffix(r.URL.Path, "/assistance") && r.Method == "POST":
			id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/documents/"), "/assistance")
			d, ok := findDoc(id)
			if !ok {
				reply(404, map[string]string{"error": "文档不存在"})
				return
			}
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				reply(400, map[string]string{"error": "无效的请求内容"})
				return
			}
			env.assistReqs = append(env.assistReqs, body)
			p := env.assistance[id]
			if d.Type == "pdf" && d.Library == "papers" && p.Phase == "learning" && !p.Retranslating {
				p.Enabled = true
				p.Status = "queued"
				p.Detail = "等待解析 PDF"
				env.assistance[id] = p
				reply(200, p)
				return
			}
			p.Enabled = true
			p.ManualTranslation = false
			p.Phase = "translating"
			p.Status = "queued"
			p.Detail = "等待继续处理"
			p.Translating = &processingStage{Status: "queued", Detail: "等待继续翻译"}
			env.assistance[id] = p
			reply(200, p)

		case strings.HasPrefix(r.URL.Path, "/api/documents/") && strings.HasSuffix(r.URL.Path, "/translations") && r.Method == "POST":
			id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/documents/"), "/translations")
			d, ok := findDoc(id)
			if !ok {
				reply(404, map[string]string{"error": "文档不存在"})
				return
			}
			var req struct {
				BlockID string `json:"blockId"`
				Force   bool   `json:"force"`
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				reply(400, map[string]string{"error": "无效的请求内容"})
				return
			}
			if req.BlockID == "" && (d.Library == "books" || d.Type == "epub") {
				reply(400, map[string]string{"error": "图书请按章节翻译"})
				return
			}
			if !env.parsed[id] {
				reply(409, map[string]string{"error": "正文仍在解析中"})
				return
			}
			p := env.assistance[id]
			if !req.Force && !p.Enabled {
				reply(409, map[string]string{"error": "请先开始翻译"})
				return
			}
			reply(202, map[string]bool{"queued": true})

		case strings.HasPrefix(r.URL.Path, "/api/documents/") && strings.HasSuffix(r.URL.Path, "/translations") && r.Method == "GET":
			id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/documents/"), "/translations")
			if items := env.translations[id]; items != nil {
				reply(200, items)
				return
			}
			reply(200, []map[string]any{})

		case strings.HasPrefix(r.URL.Path, "/api/documents/") && strings.HasSuffix(r.URL.Path, "/translations/range") && r.Method == "POST":
			id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/documents/"), "/translations/range")
			d, ok := findDoc(id)
			if !ok || d.Type != "pdf" {
				reply(404, map[string]string{"error": "PDF 不存在"})
				return
			}
			var req map[string]any
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				reply(400, map[string]string{"error": "无效的请求内容"})
				return
			}
			env.rangeReqs = append(env.rangeReqs, req)
			from := int(req["fromPage"].(float64))
			to := int(req["toPage"].(float64))
			if !env.parsed[id] {
				if d.Library != "books" {
					reply(409, map[string]string{"error": "正文仍在解析中"})
					return
				}
				p := env.assistance[id]
				p.Phase = "learning"
				p.Status = "queued"
				p.Detail = "等待解析本章"
				env.assistance[id] = p
				reply(202, map[string]any{"queued": 0, "characters": 0, "nextPage": 0, "parsing": true})
				return
			}
			if from == 9 && to == 10 {
				p := env.assistance[id]
				p.Phase = "ready"
				p.Status = "complete"
				env.assistance[id] = p
				reply(202, map[string]any{"queued": 0, "characters": 0, "nextPage": 0, "parsing": false})
				return
			}
			p := env.assistance[id]
			p.Enabled = true
			p.Phase = "translating"
			p.Status = "queued"
			p.Detail = "等待翻译正文与公式"
			env.assistance[id] = p
			reply(202, map[string]any{"queued": (to - from + 1) * 2, "characters": (to - from + 1) * 400, "nextPage": 0, "parsing": false})

		case strings.HasPrefix(r.URL.Path, "/api/documents/") && strings.HasSuffix(r.URL.Path, "/epub-chapters") && r.Method == "GET":
			id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/documents/"), "/epub-chapters")
			if chapters, ok := env.epubChapters[id]; ok {
				reply(200, map[string]any{"chapters": chapters, "toc": []any{}})
				return
			}
			reply(404, map[string]string{"error": "无法读取 EPUB 目录"})

		case strings.HasPrefix(r.URL.Path, "/api/documents/") && strings.HasSuffix(r.URL.Path, "/translations/chapter") && r.Method == "POST":
			id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/documents/"), "/translations/chapter")
			d, ok := findDoc(id)
			if !ok || d.Type != "epub" {
				reply(404, map[string]string{"error": "EPUB 不存在"})
				return
			}
			var req map[string]any
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				reply(400, map[string]string{"error": "无效的请求内容"})
				return
			}
			loc, _ := req["location"].(map[string]any)
			if loc == nil || loc["type"] != "epub" || loc["href"] == "" {
				reply(400, map[string]string{"error": "章节位置无效"})
				return
			}
			env.chapterReqs = append(env.chapterReqs, req)
			p := env.assistance[id]
			p.Phase = "translating"
			p.Status = "queued"
			p.Detail = "等待翻译正文与公式"
			env.assistance[id] = p
			reply(202, map[string]any{"queued": 5, "characters": 1200, "hasMore": false})

		case strings.HasPrefix(r.URL.Path, "/api/documents/") && strings.HasSuffix(r.URL.Path, "/classification") && r.Method == "POST":
			id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/documents/"), "/classification")
			d, ok := findDoc(id)
			if !ok {
				reply(404, map[string]string{"error": "文档不存在"})
				return
			}
			if d.CategorySource == "manual" {
				reply(409, map[string]string{"error": "已采用手动类型"})
				return
			}
			if d.ID == "paper222000000000000000000000002" {
				// Simulate synchronous/already-done classification response.
				d.Category = "paper"
				d.CategorySource = "ai"
				d.ClassificationStatus = "done"
				d.ClassificationError = ""
				reply(200, *d)
				return
			}
			d.ClassificationStatus = "pending"
			d.ClassificationError = ""
			reply(200, *d)

		default:
			reply(404, map[string]string{"error": "未找到接口"})
		}
	}))
	t.Cleanup(server.Close)
	dir := t.TempDir()
	data, _ := json.Marshal(discovery{URL: server.URL, Token: "secret", Version: "0.16.1-test"})
	if err := os.WriteFile(filepath.Join(dir, "server.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_DATA", dir)
	return env
}

func TestTranslateWholeDocument(t *testing.T) {
	env := setupTranslationServer(t)

	// 1. Parsed PDF paper in default manualTranslation/paused state starts via POST /assistance {"action":"start"}.
	out, err := runCLI(t, "translate", "paper111", "--json")
	if err != nil {
		t.Fatalf("translate manual paper: %v\n%s", err, out)
	}
	var res translateResult
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		t.Fatalf("decode json: %v\n%s", err, out)
	}
	if res.Mode != "document" || !res.Queued || res.Status != "queued" || res.DocumentID != "paper111000000000000000000000001" {
		t.Fatalf("unexpected manual paper result: %+v", res)
	}
	if len(env.assistReqs) != 1 || env.assistReqs[0]["action"] != "start" {
		t.Fatalf("expected POST /assistance start, got %v", env.assistReqs)
	}

	// 2. Enabled PDF paper triggers POST /translations without canceling active worker.
	out, err = runCLI(t, "translate", "paper222")
	if err != nil || !strings.Contains(out, "已触发整篇翻译  paper222") || !strings.Contains(out, "3/8 段") {
		t.Fatalf("translate enabled paper text: %v\n%s", err, out)
	}
	if !slices.Contains(env.calls, "POST /api/documents/paper222000000000000000000000002/translations") {
		t.Fatalf("expected POST /translations call, got %v", env.calls)
	}

	// 3. Unparsed PDF paper without --wait returns parsing status cleanly (never 409).
	out, err = runCLI(t, "translate", "paper333", "--json")
	if err != nil {
		t.Fatalf("translate unparsed paper: %v\n%s", err, out)
	}
	res = translateResult{}
	if json.Unmarshal([]byte(out), &res) != nil || res.Status != "parsing" || !res.Parsing || res.Queued {
		t.Fatalf("unexpected unparsed paper result: %+v\n%s", res, out)
	}

	// 4. Unparsed PDF paper whose layout failed re-queues layout parsing via POST /assistance start.
	env.mu.Lock()
	env.assistance["paper333000000000000000000000003"] = processingStatus{
		DocumentID: "paper333000000000000000000000003", Phase: "learning", Status: "failed",
		Enabled: true, Detail: "本地解析中断",
	}
	env.assistReqs = nil
	env.mu.Unlock()
	out, err = runCLI(t, "translate", "paper333")
	if err != nil || !strings.Contains(out, "正在解析版面  paper333") {
		t.Fatalf("requeue failed parse: %v\n%s", err, out)
	}
	if len(env.assistReqs) != 1 || env.assistReqs[0]["action"] != "start" {
		t.Fatalf("expected POST /assistance start to retry failed parse, got %v", env.assistReqs)
	}

	// 5. Unparsed PDF paper with --wait waits for parsing -> triggers start -> waits until complete + summary.
	env.mu.Lock()
	env.parsed["paper333000000000000000000000003"] = false
	env.assistance["paper333000000000000000000000003"] = processingStatus{
		DocumentID: "paper333000000000000000000000003", Phase: "learning", Status: "running", Enabled: true, Detail: "正在解析",
	}
	env.assistQueue["paper333000000000000000000000003"] = []processingStatus{
		{DocumentID: "paper333000000000000000000000003", Phase: "learning", Status: "running", Enabled: true, PagesDone: 2, PagesTotal: 4},
		{DocumentID: "paper333000000000000000000000003", Phase: "translating", Status: "paused", Enabled: false, ManualTranslation: true, PagesDone: 4, PagesTotal: 4},
		{DocumentID: "paper333000000000000000000000003", Phase: "translating", Status: "paused", Enabled: false, ManualTranslation: true, PagesDone: 4, PagesTotal: 4},
		{DocumentID: "paper333000000000000000000000003", Phase: "translating", Status: "running", Enabled: true, TranslationsDone: 1, TranslationsTotal: 2},
		{DocumentID: "paper333000000000000000000000003", Phase: "ready", Status: "complete", Enabled: true, TranslationsDone: 2, TranslationsTotal: 2},
	}
	env.mu.Unlock()
	out, err = runCLI(t, "translate", "paper333", "--wait", "--timeout", "2s", "--json")
	if err != nil {
		t.Fatalf("translate unparsed paper --wait: %v\n%s", err, out)
	}
	res = translateResult{}
	if json.Unmarshal([]byte(out), &res) != nil || res.Status != "complete" || !res.Waited || res.Summary == nil || res.Summary.Complete != 2 {
		t.Fatalf("unexpected wait result: %+v\n%s", res, out)
	}
}

func TestTranslatePDFPagesAndEPUBChapters(t *testing.T) {
	env := setupTranslationServer(t)

	// 1. Parsed PDF paper with --pages 1-3.
	out, err := runCLI(t, "translate", "paper111", "--pages", "1-3", "--json")
	if err != nil {
		t.Fatalf("translate pdf range: %v\n%s", err, out)
	}
	var res translateResult
	if json.Unmarshal([]byte(out), &res) != nil || res.Mode != "pages" || res.FromPage != 1 || res.ToPage != 3 || res.QueuedBlocks != 6 || res.Characters != 1200 || !res.Queued {
		t.Fatalf("unexpected pdf range result: %+v\n%s", res, out)
	}
	if len(env.rangeReqs) != 1 || env.rangeReqs[0]["fromPage"] != float64(1) || env.rangeReqs[0]["toPage"] != float64(3) {
		t.Fatalf("unexpected range request payload: %v", env.rangeReqs)
	}

	// 2. Open-end --pages 2- resolves total pages (10).
	out, err = runCLI(t, "translate", "paper111", "--pages", "2-")
	if err != nil || !strings.Contains(out, "第 2–10 页") {
		t.Fatalf("open-end pages: %v\n%s", err, out)
	}

	// 3. Already-translated page range reports complete without queuing.
	out, err = runCLI(t, "translate", "paper111", "--pages", "9-10")
	if err != nil || !strings.Contains(out, "无需新增翻译  paper111") {
		t.Fatalf("already-translated pages: %v\n%s", err, out)
	}

	// 4. Unparsed PDF book with --pages 1-5 returns parsing=true and waits through learning -> complete.
	env.mu.Lock()
	env.assistQueue["book4444000000000000000000000004"] = []processingStatus{
		{DocumentID: "book4444000000000000000000000004", Phase: "learning", Status: "queued", Enabled: true, Detail: "等待解析本章"},
		{DocumentID: "book4444000000000000000000000004", Phase: "learning", Status: "running", Enabled: true, Detail: "正在解析本章"},
		{DocumentID: "book4444000000000000000000000004", Phase: "translating", Status: "running", Enabled: true, Detail: "正在翻译"},
		{DocumentID: "book4444000000000000000000000004", Phase: "ready", Status: "complete", Enabled: true, Detail: "正文翻译已就绪"},
	}
	env.mu.Unlock()
	out, err = runCLI(t, "translate", "book4444", "--pages", "1-5", "--wait", "--timeout", "2s", "--json")
	if err != nil {
		t.Fatalf("translate book pdf --wait: %v\n%s", err, out)
	}
	res = translateResult{}
	if json.Unmarshal([]byte(out), &res) != nil || res.Status != "complete" || !res.Waited || res.Summary == nil || res.Summary.Complete != 1 {
		t.Fatalf("unexpected book wait result: %+v\n%s", res, out)
	}

	// 5. Unparsed PDF paper with --pages 1-2 --wait handles 409 "正文仍在解析中", waits for parse, re-triggers range, and accepts scoped paused completion.
	env.mu.Lock()
	env.parsed["paper333000000000000000000000003"] = false
	env.assistance["paper333000000000000000000000003"] = processingStatus{
		DocumentID: "paper333000000000000000000000003", Phase: "learning", Status: "running", Enabled: true,
	}
	env.assistQueue["paper333000000000000000000000003"] = []processingStatus{
		{DocumentID: "paper333000000000000000000000003", Phase: "learning", Status: "running", Enabled: true},
		{DocumentID: "paper333000000000000000000000003", Phase: "translating", Status: "paused", Enabled: false, ManualTranslation: true},
		{DocumentID: "paper333000000000000000000000003", Phase: "translating", Status: "running", Enabled: true},
		{DocumentID: "paper333000000000000000000000003", Phase: "translating", Status: "paused", Enabled: true, Detail: "其余段落等待手动翻译", Translating: &processingStage{Status: "paused", Detail: "其余段落等待手动翻译"}},
	}
	env.mu.Unlock()
	out, err = runCLI(t, "translate", "paper333", "--pages", "1-2", "--wait", "--timeout", "2s", "--json")
	if err != nil {
		t.Fatalf("unparsed paper range --wait: %v\n%s", err, out)
	}
	res = translateResult{}
	if json.Unmarshal([]byte(out), &res) != nil || res.Status != "complete" || !res.Waited || res.QueuedBlocks != 4 {
		t.Fatalf("unexpected unparsed paper range wait result: %+v\n%s", res, out)
	}

	// 6. EPUB chapter range --chapters 2-3 sends exact location schema for each chapter.
	out, err = runCLI(t, "translate", "epub5555", "--chapters", "2-3", "--json")
	if err != nil {
		t.Fatalf("translate epub chapters: %v\n%s", err, out)
	}
	res = translateResult{}
	if json.Unmarshal([]byte(out), &res) != nil || res.Mode != "chapters" || res.FromChapter != 2 || res.ToChapter != 3 || res.QueuedBlocks != 10 || res.Characters != 2400 || len(res.Chapters) != 2 {
		t.Fatalf("unexpected epub chapter result: %+v\n%s", res, out)
	}
	if len(env.chapterReqs) != 2 {
		t.Fatalf("expected 2 chapter requests, got %d", len(env.chapterReqs))
	}
	loc0 := env.chapterReqs[0]["location"].(map[string]any)
	loc1 := env.chapterReqs[1]["location"].(map[string]any)
	if loc0["type"] != "epub" || loc0["href"] != "text/ch2.xhtml" || loc1["href"] != "text/ch3.xhtml" {
		t.Fatalf("unexpected epub location payloads: %v %v", loc0, loc1)
	}

	// 7. EPUB open-end --chapters 2- and text output.
	out, err = runCLI(t, "translate", "epub5555", "--chapters", "2-")
	if err != nil || !strings.Contains(out, "已触发按章翻译  epub5555") || !strings.Contains(out, "第 2–3 章") {
		t.Fatalf("epub text output: %v\n%s", err, out)
	}
}

func TestTranslateErrorsAndWaitFailures(t *testing.T) {
	env := setupTranslationServer(t)

	// Usage validation errors (exit 2).
	cases := [][]string{
		{"translate"},
		{"translate", "paper111", "--pages", "1", "--chapters", "1"},
		{"translate", "paper111", "--timeout", "-1s"},
		{"translate", "epub5555"},
		{"translate", "epub5555", "--pages", "1-2"},
		{"translate", "epub5555", "--chapters", "99"},
		{"translate", "book4444"},
		{"translate", "paper111", "--chapters", "1"},
		{"translate", "book4444", "--pages", "2-"}, // unparsed book cannot infer page count
	}
	for _, args := range cases {
		if _, err := runCLI(t, args...); exitCode(err) != 2 {
			t.Fatalf("%v: expected exit 2, got %v", args, err)
		}
	}

	// --wait hitting failed status outputs JSON and exits 1.
	env.mu.Lock()
	env.assistQueue["paper222000000000000000000000002"] = []processingStatus{
		{DocumentID: "paper222000000000000000000000002", Phase: "translating", Status: "running", Enabled: true},
		{DocumentID: "paper222000000000000000000000002", Phase: "translating", Status: "failed", Enabled: true, Detail: "上游返回 500"},
	}
	env.mu.Unlock()
	out, err := runCLI(t, "translate", "paper222", "--wait", "--timeout", "2s", "--json")
	if exitCode(err) != 1 || !strings.Contains(err.Error(), "上游返回 500") {
		t.Fatalf("expected failed exit 1, got %v", err)
	}
	var res translateResult
	if json.Unmarshal([]byte(out), &res) != nil || res.Status != "failed" {
		t.Fatalf("expected failed json, got %s", out)
	}

	// --wait hitting waiting status (provider auth/billing) exits 1.
	env.mu.Lock()
	env.assistance["paper222000000000000000000000002"] = processingStatus{
		DocumentID: "paper222000000000000000000000002", Phase: "translating", Status: "running", Enabled: true,
	}
	env.assistQueue["paper222000000000000000000000002"] = []processingStatus{
		{DocumentID: "paper222000000000000000000000002", Phase: "translating", Status: "running", Enabled: true},
		{DocumentID: "paper222000000000000000000000002", Phase: "translating", Status: "waiting", Enabled: true, WaitReason: "authentication", Detail: "请重新连接翻译模型"},
	}
	env.mu.Unlock()
	out, err = runCLI(t, "translate", "paper222", "--wait", "--timeout", "2s", "--json")
	if exitCode(err) != 1 || !strings.Contains(err.Error(), "请重新连接翻译模型") {
		t.Fatalf("expected waiting exit 1, got %v", err)
	}
	res = translateResult{}
	if json.Unmarshal([]byte(out), &res) != nil || res.Status != "waiting" {
		t.Fatalf("expected waiting json, got %s", out)
	}

	// --wait hitting timeout exits 1 and marks status=timeout.
	env.mu.Lock()
	env.assistance["paper222000000000000000000000002"] = processingStatus{
		DocumentID: "paper222000000000000000000000002", Phase: "translating", Status: "running", Enabled: true,
	}
	env.assistQueue["paper222000000000000000000000002"] = nil
	env.mu.Unlock()
	out, err = runCLI(t, "translate", "paper222", "--wait", "--timeout", "25ms", "--json")
	if exitCode(err) != 1 || !strings.Contains(err.Error(), "超时") {
		t.Fatalf("expected timeout exit 1, got %v", err)
	}
	res = translateResult{}
	if json.Unmarshal([]byte(out), &res) != nil || res.Status != "timeout" {
		t.Fatalf("expected timeout json, got %s", out)
	}
}

func TestClassifyCommand(t *testing.T) {
	env := setupTranslationServer(t)

	// 1. Async classification returns pending status in text and JSON.
	out, err := runCLI(t, "classify", "paper111")
	if err != nil || !strings.Contains(out, "已加入分类队列  paper111") || !strings.Contains(out, "pending") {
		t.Fatalf("classify async text: %v\n%s", err, out)
	}
	out, err = runCLI(t, "classify", "paper111", "--json")
	var res classifyResult
	if err != nil || json.Unmarshal([]byte(out), &res) != nil || res.ClassificationStatus != "pending" || res.Category != "article" {
		t.Fatalf("classify async json: %v\n%s", err, out)
	}

	// 2. Synchronous / completed classification prints resolved category.
	out, err = runCLI(t, "classify", "paper222")
	if err != nil || !strings.Contains(out, "已完成分类  paper222") || !strings.Contains(out, "论文（paper，来源：ai）") {
		t.Fatalf("classify done text: %v\n%s", err, out)
	}

	// 3. Manual category returns 409 error cleanly.
	if _, err := runCLI(t, "classify", "paper333"); exitCode(err) != 1 || !strings.Contains(err.Error(), "已采用手动类型") {
		t.Fatalf("manual classify conflict: %v", err)
	}

	// 4. classify --wait polls until done.
	env.mu.Lock()
	doneDoc := env.docs[0]
	doneDoc.Category = "paper"
	doneDoc.CategorySource = "ai"
	doneDoc.ClassificationStatus = "done"
	runningDoc := env.docs[0]
	runningDoc.ClassificationStatus = "running"
	env.classifySeq[env.docs[0].ID] = []document{env.docs[0], runningDoc, doneDoc}
	env.mu.Unlock()
	out, err = runCLI(t, "classify", "paper111", "--wait", "--timeout", "2s", "--json")
	res = classifyResult{}
	if err != nil || json.Unmarshal([]byte(out), &res) != nil || !res.Waited || res.ClassificationStatus != "done" || res.Category != "paper" {
		t.Fatalf("classify --wait done: %v\n%s", err, out)
	}

	// 5. classify --wait surfaces failure.
	env.mu.Lock()
	failedDoc := env.docs[3]
	failedDoc.ClassificationStatus = "failed"
	failedDoc.ClassificationError = "AI 分类未完成，可重试或手动选择类型"
	env.classifySeq[env.docs[3].ID] = []document{env.docs[3], failedDoc}
	env.mu.Unlock()
	out, err = runCLI(t, "classify", "book4444", "--wait", "--timeout", "2s", "--json")
	res = classifyResult{}
	if exitCode(err) != 1 || json.Unmarshal([]byte(out), &res) != nil || res.ClassificationStatus != "failed" {
		t.Fatalf("classify --wait failed: %v\n%s", err, out)
	}

	// 6. Usage errors.
	if _, err := runCLI(t, "classify"); exitCode(err) != 2 {
		t.Fatalf("missing classify doc: %v", err)
	}
	if _, err := runCLI(t, "classify", "paper111", "--timeout", "-1s"); exitCode(err) != 2 {
		t.Fatalf("negative timeout accepted: %v", err)
	}
}

func TestImportWithTranslateAndClassify(t *testing.T) {
	setupTranslationServer(t)
	dir := t.TempDir()
	write := func(name string) string {
		path := filepath.Join(dir, name)
		_ = os.WriteFile(path, []byte("%PDF-1.4"), 0600)
		return path
	}
	freshPaper := write("fresh-paper.pdf")
	existingParsed := write("existing-parsed.pdf")
	existingManual := write("existing-manual.pdf")
	freshBook := write("fresh-book.epub")

	// 1. Fresh paper + existing parsed paper with --translate --classify --json.
	out, err := runCLI(t, "import", freshPaper, existingParsed, "--translate", "--classify", "--json")
	if err != nil {
		t.Fatalf("import --translate --classify: %v\n%s", err, out)
	}
	var results []importResult
	if json.Unmarshal([]byte(out), &results) != nil || len(results) != 2 {
		t.Fatalf("decode import results: %s", out)
	}
	if results[0].Status != "imported" || results[0].Translation == nil || results[0].Translation.Status != "parsing" || !results[0].Translation.Parsing || results[0].Classification == nil || results[0].Classification.Status != "pending" {
		t.Fatalf("fresh paper import result: %+v", results[0])
	}
	if results[1].Status != "existing" || results[1].Translation == nil || results[1].Translation.Status != "queued" || !results[1].Translation.Queued || results[1].Classification == nil || results[1].Classification.Status != "pending" {
		t.Fatalf("existing parsed paper import result: %+v", results[1])
	}

	// 2. EPUB book with --library books --translate --classify skips whole-book translation cleanly and queues classification.
	out, err = runCLI(t, "import", freshBook, "--library", "books", "--translate", "--classify", "--json")
	if err != nil {
		t.Fatalf("import epub --translate --classify: %v\n%s", err, out)
	}
	results = nil
	if json.Unmarshal([]byte(out), &results) != nil || len(results) != 1 || results[0].Translation == nil || results[0].Translation.Status != "skipped" || results[0].Classification == nil || results[0].Classification.Status != "pending" {
		t.Fatalf("epub import result: %+v\n%s", results, out)
	}

	// 3. Text output shows concise translation and classification suffixes.
	out, err = runCLI(t, "import", existingParsed, "--translate", "--classify")
	if err != nil || !strings.Contains(out, "翻译：已入队") || !strings.Contains(out, "AI分类：已入队") {
		t.Fatalf("unexpected import text output: %v\n%s", err, out)
	}

	// 4. Existing manual-category document with --classify reports classification failure and exit 1 while preserving JSON.
	out, err = runCLI(t, "import", existingManual, "--classify", "--json")
	if exitCode(err) != 1 {
		t.Fatalf("expected exit 1 on manual classify conflict, got %v", err)
	}
	results = nil
	if json.Unmarshal([]byte(out), &results) != nil || len(results) != 1 || results[0].Classification == nil || results[0].Classification.Status != "failed" || !strings.Contains(results[0].Classification.Error, "已采用手动类型") {
		t.Fatalf("unexpected manual classify import json: %s", out)
	}

	// 5. Default import without --translate/--classify omits both fields from JSON.
	out, err = runCLI(t, "import", existingParsed, "--json")
	if err != nil || strings.Contains(out, `"translation"`) || strings.Contains(out, `"classification"`) {
		t.Fatalf("default import should omit translation/classification fields: %v\n%s", err, out)
	}
}
