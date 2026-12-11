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
	"testing"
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
