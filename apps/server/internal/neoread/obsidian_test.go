package neoread

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func makeTestVault(t *testing.T, name string) string {
	t.Helper()
	vault := filepath.Join(t.TempDir(), name)
	if err := os.MkdirAll(filepath.Join(vault, ".obsidian"), 0o755); err != nil {
		t.Fatal(err)
	}
	canonical, err := filepath.EvalSymlinks(vault)
	if err != nil {
		t.Fatal(err)
	}
	return canonical
}

func insertTestDoc(t *testing.T, s *Server, d Document) Document {
	t.Helper()
	if d.ID == "" {
		d.ID = id()
	}
	if d.Type == "" {
		d.Type = "pdf"
	}
	if d.Library == "" {
		d.Library = "papers"
	}
	if d.Category == "" {
		if d.Library == "papers" {
			d.Category = "paper"
		} else {
			d.Category = "book"
		}
	}
	if d.CreatedAt == "" {
		d.CreatedAt = now()
	}
	meta, _ := json.Marshal(d.Metadata)
	_, err := s.Store.DB.Exec(
		`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,category,category_source,classification_status,library,metadata,folders,tags)
		 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		d.ID, d.Type, d.Title, d.Author, 1024, d.CreatedAt, "", d.Category, "manual", "done", d.Library, string(meta), "[]", "[]",
	)
	if err != nil {
		t.Fatal(err)
	}
	saved, err := s.Store.Document(d.ID)
	if err != nil {
		t.Fatal(err)
	}
	return saved
}

func TestObsidianVaultResolutionPriorityAndGracefulDisable(t *testing.T) {
	vaultEnv := makeTestVault(t, "env-vault")
	vaultCfg := makeTestVault(t, "cfg-vault")
	notAVault := t.TempDir()

	cfgDir := t.TempDir()
	cfgFile := filepath.Join(cfgDir, "config.json")
	if err := os.WriteFile(cfgFile, []byte(`{"vault":`+jsonText(vaultCfg)+`}`), 0o644); err != nil {
		t.Fatal(err)
	}

	origCfg := obsidianConfigPath
	t.Cleanup(func() { obsidianConfigPath = origCfg })
	obsidianConfigPath = func() string { return cfgFile }

	// 1. PAPER_VAULT wins over config.json when valid.
	t.Setenv("PAPER_VAULT", vaultEnv)
	if got := resolveObsidianVault(); got != vaultEnv {
		t.Fatalf("PAPER_VAULT priority: got %q, want %q", got, vaultEnv)
	}

	// 2. Invalid PAPER_VAULT (no .obsidian/) falls back to config.json.
	t.Setenv("PAPER_VAULT", notAVault)
	if got := resolveObsidianVault(); got != vaultCfg {
		t.Fatalf("fallback to config.json: got %q, want %q", got, vaultCfg)
	}

	// 3. Unset PAPER_VAULT uses config.json.
	t.Setenv("PAPER_VAULT", "")
	if got := resolveObsidianVault(); got != vaultCfg {
		t.Fatalf("config.json: got %q, want %q", got, vaultCfg)
	}

	// 4. Real defaultObsidianConfigPath reads $HOME/.config/paper-to-obsidian/config.json.
	fakeHome := t.TempDir()
	realCfg := filepath.Join(fakeHome, ".config", "paper-to-obsidian", "config.json")
	if err := os.MkdirAll(filepath.Dir(realCfg), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(realCfg, []byte(`{"vault":`+jsonText(vaultCfg)+`}`), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", fakeHome)
	obsidianConfigPath = defaultObsidianConfigPath
	if got := resolveObsidianVault(); got != vaultCfg {
		t.Fatalf("default config path: got %q, want %q", got, vaultCfg)
	}

	// 5. Missing config and unset env gracefully disables Obsidian sync.
	obsidianConfigPath = func() string { return filepath.Join(t.TempDir(), "missing.json") }
	t.Setenv("PAPER_VAULT", "")
	if got := resolveObsidianVault(); got != "" {
		t.Fatalf("expected disabled vault, got %q", got)
	}

	s := testServer(t)
	doc := insertTestDoc(t, s, Document{Title: "Graceful Paper"})
	linkRes := request(t, s, "GET", "/api/documents/"+doc.ID+"/note-link", nil)
	if linkRes.Code != 200 {
		t.Fatalf("note-link without vault: %d %s", linkRes.Code, linkRes.Body.String())
	}
	var link documentNoteLinkResponse
	if err := json.Unmarshal(linkRes.Body.Bytes(), &link); err != nil {
		t.Fatal(err)
	}
	if link.Linked || link.VaultPath != "" || link.FilePath != "" || link.WorkspaceID != "" {
		t.Fatalf("unexpected note-link response when disabled: %+v", link)
	}
	putRes := request(t, s, "PUT", "/api/documents/"+doc.ID+"/note", strings.NewReader(`{"body":"SQLite only"}`))
	if putRes.Code != 200 {
		t.Fatalf("PUT note without vault: %d %s", putRes.Code, putRes.Body.String())
	}
	getRes := request(t, s, "GET", "/api/documents/"+doc.ID+"/note", nil)
	var note documentNote
	if err := json.Unmarshal(getRes.Body.Bytes(), &note); err != nil || note.Body != "SQLite only" {
		t.Fatalf("GET note without vault: %+v %v", note, err)
	}
}

func TestObsidianIsolatedProfileDoesNotFallBackToConfiguredVault(t *testing.T) {
	t.Setenv("PAPER_VAULT", makeTestVault(t, "configured"))
	vault := makeTestVault(t, "vault")
	t.Setenv("NEOREAD_ISOLATED_PROFILE", filepath.Dir(vault))
	if got := resolveObsidianVault(); got != vault {
		t.Fatalf("isolated vault = %q, want %q", got, vault)
	}
	if err := os.Remove(filepath.Join(vault, ".obsidian")); err != nil {
		t.Fatal(err)
	}
	if got := resolveObsidianVault(); got != "" {
		t.Fatalf("missing isolated vault fell back to %q", got)
	}
}

func TestObsidianWorkspaceAutoRegistrationAndSymlinkDedup(t *testing.T) {
	vault := makeTestVault(t, "paper")
	symlinkParent := t.TempDir()
	vaultLink := filepath.Join(symlinkParent, "paper-symlink")
	if err := os.Symlink(vault, vaultLink); err != nil {
		t.Skipf("cannot create symlink: %v", err)
	}

	s := testServer(t)

	// Create a pre-existing custom workspace and session BEFORE Obsidian vault is enabled.
	customDir := t.TempDir()
	customCanonical, _ := filepath.EvalSymlinks(customDir)
	customWS := decodeBody[chatWorkspace](t, workspaceRequest(t, s, "POST", "/api/chat-workspaces", jsonText(map[string]string{"directory": customDir}), 200))
	existingSession := decodeBody[ChatSession](t, workspaceRequest(t, s, "POST", "/api/chat-sessions", jsonText(map[string]string{"provider": "api", "workspaceId": customWS.ID}), 201))
	// Also create a previous default session so an old default workspace exists.
	oldDefaultSession := decodeBody[ChatSession](t, workspaceRequest(t, s, "POST", "/api/chat-sessions", `{"provider":"api"}`, 201))

	// Now enable Obsidian vault via symlink path.
	t.Setenv("PAPER_VAULT", vaultLink)
	if err := s.PrepareStartupSettings(); err != nil {
		t.Fatal(err)
	}

	workspaces := decodeBody[[]chatWorkspace](t, workspaceRequest(t, s, "GET", "/api/chat-workspaces", "", 200))
	if len(workspaces) != 3 {
		t.Fatalf("expected 3 workspaces (obsidian default + old default + custom), got %+v", workspaces)
	}
	obsWS := workspaces[0]
	if !obsWS.IsDefault || obsWS.Directory != vault || obsWS.Name != "Obsidian · paper" {
		t.Fatalf("unexpected obsidian workspace: %+v", obsWS)
	}

	// Idempotent across repeated list / startup / symlink register calls.
	if err := s.PrepareStartupSettings(); err != nil {
		t.Fatal(err)
	}
	dupViaSymlink := decodeBody[chatWorkspace](t, workspaceRequest(t, s, "POST", "/api/chat-workspaces", jsonText(map[string]string{"directory": vaultLink}), 200))
	if dupViaSymlink != obsWS {
		t.Fatalf("symlink registration duplicated or mutated obsidian workspace: got %+v want %+v", dupViaSymlink, obsWS)
	}
	workspacesAgain := decodeBody[[]chatWorkspace](t, workspaceRequest(t, s, "GET", "/api/chat-workspaces", "", 200))
	if len(workspacesAgain) != 3 || workspacesAgain[0] != obsWS {
		t.Fatalf("repeated registration not idempotent: %+v", workspacesAgain)
	}

	// User-renamed custom name must be preserved on subsequent ensure calls.
	renamed := decodeBody[chatWorkspace](t, workspaceRequest(t, s, "PATCH", "/api/chat-workspaces/"+obsWS.ID, `{"name":"我的论文库"}`, 200))
	if renamed.Name != "我的论文库" {
		t.Fatalf("rename failed: %+v", renamed)
	}
	workspacesAfterRename := decodeBody[[]chatWorkspace](t, workspaceRequest(t, s, "GET", "/api/chat-workspaces", "", 200))
	if workspacesAfterRename[0].Name != "我的论文库" {
		t.Fatalf("ensureObsidianWorkspace overwrote user custom name: %+v", workspacesAfterRename[0])
	}

	// New session without explicit workspaceId defaults to Obsidian vault.
	newSession := decodeBody[ChatSession](t, workspaceRequest(t, s, "POST", "/api/chat-sessions", `{"provider":"api"}`, 201))
	if newSession.WorkDirectory != vault {
		t.Fatalf("new session workDirectory = %q, want %q", newSession.WorkDirectory, vault)
	}

	// Pre-existing sessions keep their original workspaces untouched.
	gotExisting, err := s.Store.chatSession("", existingSession.ID)
	if err != nil || gotExisting.WorkDirectory != customCanonical {
		t.Fatalf("existing custom session changed: %+v %v", gotExisting, err)
	}
	gotOldDefault, err := s.Store.chatSession("", oldDefaultSession.ID)
	if err != nil || gotOldDefault.WorkDirectory != oldDefaultSession.WorkDirectory {
		t.Fatalf("old default session changed: %+v %v", gotOldDefault, err)
	}
}

func TestObsidianFourTierMatchingAndPreservesFrontmatter(t *testing.T) {
	vault := makeTestVault(t, "paper")
	t.Setenv("PAPER_VAULT", vault)

	writeNote := func(rel, content string) string {
		t.Helper()
		full := filepath.Join(vault, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
		return full
	}

	// Skipped special files should never match.
	writeNote("wiki/sources/papers/2026/Meta/index.md", "---\ntitle: \"Attention Is All You Need\"\n---\nIndex")
	writeNote("wiki/sources/papers/2026/Meta/log.md", "---\ntitle: \"Attention Is All You Need\"\n---\nLog")
	writeNote("wiki/sources/papers/2026/Meta/README.md", "---\ntitle: \"Attention Is All You Need\"\n---\nReadme")

	noteByID := writeNote("wiki/sources/papers/2026/ByID/2026-by-id.md", "---\ntype: source\nneoread_id: \"11223344aabb\"\ncustom_field: keep-me\n---\nID body")
	noteByArXiv := writeNote("wiki/sources/papers/2026/ByArXiv/arxiv-2603-99999-sample-paper.md", "---\ntype: source\narxiv: \"https://arxiv.org/pdf/2603.99999v2.pdf\"\ntitle: \"Other\"\n---\nArXiv body")
	noteByURL := writeNote("wiki/sources/papers/2025/ByURL/2025-by-url.md", "---\ntype: source\nurl: \"https://www.openreview.net/forum?id=abc123/\"\n---\nURL body")
	noteByTitle := writeNote("wiki/sources/papers/2017/Attention/2017-attention.md", "---\ntype: source\ntitle: \"Attention: Is All You Need!\"\n---\nTitle body")

	s := testServer(t)

	// Priority 1: neoread_id prefix (>=8 chars) beats arxiv/url/title.
	docID := insertTestDoc(t, s, Document{
		ID:    "11223344aabbccddeeff001122334455",
		Title: "Attention Is All You Need",
		Metadata: PaperMetadata{
			ArXiv: "2603.99999",
			URL:   "http://openreview.net/forum?id=abc123",
		},
	})
	link1 := decodeBody[documentNoteLinkResponse](t, workspaceRequest(t, s, "GET", "/api/documents/"+docID.ID+"/note-link", "", 200))
	if !link1.Linked || link1.FilePath != noteByID {
		t.Fatalf("tier 1 neoread_id match failed: got %+v want %q", link1, noteByID)
	}
	// Frontmatter on disk must remain untouched.
	diskBytes, err := os.ReadFile(noteByID)
	if err != nil || !strings.Contains(string(diskBytes), "custom_field: keep-me") {
		t.Fatalf("frontmatter modified unexpectedly: %q %v", string(diskBytes), err)
	}

	// Prefix < 8 chars must NOT match neoread_id.
	if matchNeoReadID("11223344aabbccdd", "1122334") {
		t.Fatal("neoread_id prefix shorter than 8 matched")
	}

	// Priority 2: normalized arxiv beats url/title.
	docArXiv := insertTestDoc(t, s, Document{
		ID:    "22223333444455556666777788889999",
		Title: "Attention Is All You Need",
		Metadata: PaperMetadata{
			ArXiv: "arXiv:2603.99999v1",
			URL:   "http://openreview.net/forum?id=abc123",
		},
	})
	link2 := decodeBody[documentNoteLinkResponse](t, workspaceRequest(t, s, "GET", "/api/documents/"+docArXiv.ID+"/note-link", "", 200))
	if !link2.Linked || link2.FilePath != noteByArXiv {
		t.Fatalf("tier 2 arxiv match failed: got %+v want %q", link2, noteByArXiv)
	}

	// Priority 3: normalized url beats title.
	docURL := insertTestDoc(t, s, Document{
		ID:    "33334444555566667777888899990000",
		Title: "Attention Is All You Need",
		Metadata: PaperMetadata{
			URL: "http://openreview.net/forum?id=abc123.pdf",
		},
	})
	link3 := decodeBody[documentNoteLinkResponse](t, workspaceRequest(t, s, "GET", "/api/documents/"+docURL.ID+"/note-link", "", 200))
	if !link3.Linked || link3.FilePath != noteByURL {
		t.Fatalf("tier 3 url match failed: got %+v want %q", link3, noteByURL)
	}

	// Priority 4: normalized title (ignoring case & punctuation).
	docTitle := insertTestDoc(t, s, Document{
		ID:    "44445555666677778888999900001111",
		Title: "attention is all you need",
	})
	link4 := decodeBody[documentNoteLinkResponse](t, workspaceRequest(t, s, "GET", "/api/documents/"+docTitle.ID+"/note-link", "", 200))
	if !link4.Linked || link4.FilePath != noteByTitle {
		t.Fatalf("tier 4 title match failed: got %+v want %q", link4, noteByTitle)
	}
}

func TestObsidianBidirectionalNoteSyncAndCreation(t *testing.T) {
	vault := makeTestVault(t, "paper")
	t.Setenv("PAPER_VAULT", vault)
	s := testServer(t)

	// 1. Read-only GET /note on unlinked paper with empty SQLite note must NOT create any file.
	paper := insertTestDoc(t, s, Document{
		ID:    "aaaa1111bbbb2222cccc3333dddd4444",
		Title: "SamplePaper: Theory and Practice in Example Models?",
		Metadata: PaperMetadata{
			Date:  "2026-03-15",
			ArXiv: "2603.99999v2",
		},
	})
	emptyNote := decodeBody[documentNote](t, workspaceRequest(t, s, "GET", "/api/documents/"+paper.ID+"/note", "", 200))
	if emptyNote.Body != "" {
		t.Fatalf("expected empty note, got %+v", emptyNote)
	}
	if matches := scanVaultPaperMarkdownFiles(vault); len(matches) != 0 {
		t.Fatalf("read-only GET created files on disk: %v", matches)
	}

	// 2. PUT /note without frontmatter auto-creates directory, figures/, and standard frontmatter.
	putResp := decodeBody[documentNote](t, workspaceRequest(t, s, "PUT", "/api/documents/"+paper.ID+"/note", jsonText(documentNote{Body: "# 核心结论\n\n很好的论文。"}), 200))
	if !strings.HasPrefix(putResp.Body, "---\n") || !strings.Contains(putResp.Body, "type: source") || !strings.Contains(putResp.Body, "# 核心结论") {
		t.Fatalf("expected generated frontmatter + body, got:\n%s", putResp.Body)
	}

	link := decodeBody[documentNoteLinkResponse](t, workspaceRequest(t, s, "GET", "/api/documents/"+paper.ID+"/note-link", "", 200))
	if !link.Linked || link.VaultPath != vault || link.WorkspaceID == "" {
		t.Fatalf("expected linked note after PUT: %+v", link)
	}
	wantRel := "wiki/sources/papers/2026/SamplePaper - Theory and Practice in Example Models-/arxiv-2603-99999-samplepaper-theory-practice-example.md"
	if link.RelativePath != wantRel {
		t.Fatalf("relativePath = %q, want %q", link.RelativePath, wantRel)
	}
	if info, err := os.Stat(filepath.Join(filepath.Dir(link.FilePath), "figures")); err != nil || !info.IsDir() {
		t.Fatalf("figures/ directory not created: %v", err)
	}

	// 3. External edit in Obsidian is immediately reflected by GET /note and synced back to SQLite.
	editedInObsidian := "---\ntype: source\nsource_type: paper\nsource_id: \"arxiv-2603-99999-samplepaper-theory-practice-example\"\ntitle: \"SamplePaper: Theory and Practice in Example Models?\"\nneoread_id: \"aaaa1111bbbb2222cccc3333dddd4444\"\nstatus: deep-read\n---\n\n# Obsidian 新版\n\n![[figures/fig_01.png|620]]\n"
	if err := os.WriteFile(link.FilePath, []byte(editedInObsidian), 0o644); err != nil {
		t.Fatal(err)
	}
	future := time.Now().Add(2 * time.Second)
	_ = os.Chtimes(link.FilePath, future, future)

	gotAfterObsidian := decodeBody[documentNote](t, workspaceRequest(t, s, "GET", "/api/documents/"+paper.ID+"/note", "", 200))
	if gotAfterObsidian.Body != editedInObsidian {
		t.Fatalf("GET /note did not pick up Obsidian edit:\ngot:\n%s\nwant:\n%s", gotAfterObsidian.Body, editedInObsidian)
	}
	cached, err := s.Store.readDocumentNote(context.Background(), paper.ID)
	if err != nil || cached.Body != editedInObsidian {
		t.Fatalf("SQLite cache not updated after reading Obsidian edit: %+v %v", cached, err)
	}

	// 4. PUT /note when body ALREADY has YAML frontmatter writes verbatim without double frontmatter.
	withFrontmatter := "---\ntype: source\nstatus: reviewed\n---\n\n# 直接写入\n"
	putWithFM := decodeBody[documentNote](t, workspaceRequest(t, s, "PUT", "/api/documents/"+paper.ID+"/note", jsonText(documentNote{Body: withFrontmatter}), 200))
	if putWithFM.Body != withFrontmatter {
		t.Fatalf("PUT with frontmatter altered content:\ngot:\n%s\nwant:\n%s", putWithFM.Body, withFrontmatter)
	}
	diskNow, err := os.ReadFile(link.FilePath)
	if err != nil || string(diskNow) != withFrontmatter {
		t.Fatalf("disk file mismatch after PUT with frontmatter: %q %v", string(diskNow), err)
	}
	if strings.Count(string(diskNow), "\n---\n") != 1 {
		t.Fatalf("detected double frontmatter:\n%s", string(diskNow))
	}

	// 5. PUT /note without frontmatter on an existing file preserves disk frontmatter.
	putBodyOnly := decodeBody[documentNote](t, workspaceRequest(t, s, "PUT", "/api/documents/"+paper.ID+"/note", jsonText(documentNote{Body: "# 仅正文更新"}), 200))
	if !strings.Contains(putBodyOnly.Body, "status: reviewed") || !strings.Contains(putBodyOnly.Body, "# 仅正文更新") {
		t.Fatalf("existing frontmatter was not preserved:\n%s", putBodyOnly.Body)
	}

	// 6. Existing non-empty SQLite note with no disk file flushes to disk on GET /note.
	paper2 := insertTestDoc(t, s, Document{
		ID:    "bbbb2222cccc3333dddd4444eeee5555",
		Title: "SamplePaper: Theory and Practice in Example Models?",
		Metadata: PaperMetadata{
			Date:  "2026-03-16",
			ArXiv: "2603.99999", // Same slug base -> tests -2 suffix when colliding on source_id!
		},
	})
	// Clear ArXiv to test unique source_id suffix without matching paper1 by arxiv/title;
	// instead give a different title that collides on source_id with another doc.
	paperCollision := insertTestDoc(t, s, Document{
		ID:    "cccc3333dddd4444eeee5555ffff6666",
		Title: "SamplePaper Theory and Practice in Example Models Extended",
		Metadata: PaperMetadata{
			Date: "2026",
		},
	})
	_ = paper2
	if _, err := s.Store.DB.Exec("INSERT INTO document_notes VALUES(?,?,?)", paperCollision.ID, "来自 SQLite 的已有笔记", now()); err != nil {
		t.Fatal(err)
	}
	flushed := decodeBody[documentNote](t, workspaceRequest(t, s, "GET", "/api/documents/"+paperCollision.ID+"/note", "", 200))
	if !strings.Contains(flushed.Body, "来自 SQLite 的已有笔记") || !strings.HasPrefix(flushed.Body, "---\n") {
		t.Fatalf("SQLite note did not flush to disk: %s", flushed.Body)
	}
	linkCollision := decodeBody[documentNoteLinkResponse](t, workspaceRequest(t, s, "GET", "/api/documents/"+paperCollision.ID+"/note-link", "", 200))
	if !linkCollision.Linked {
		t.Fatalf("expected link after SQLite flush: %+v", linkCollision)
	}
	if _, err := os.Stat(linkCollision.FilePath); err != nil {
		t.Fatalf("flushed file missing on disk: %v", err)
	}

	// 7. EPUB book must NOT auto-create files in wiki/sources/papers/
	epubBook := insertTestDoc(t, s, Document{
		ID:       "dddd4444eeee5555ffff666677778888",
		Type:     "epub",
		Library:  "books",
		Category: "book",
		Title:    "Designing Data-Intensive Applications",
	})
	workspaceRequest(t, s, "PUT", "/api/documents/"+epubBook.ID+"/note", jsonText(documentNote{Body: "EPUB book note"}), 200)
	epubLink := decodeBody[documentNoteLinkResponse](t, workspaceRequest(t, s, "GET", "/api/documents/"+epubBook.ID+"/note-link", "", 200))
	if epubLink.Linked {
		t.Fatalf("EPUB book should not auto-create paper note in vault: %+v", epubLink)
	}
	workspaceRequest(t, s, "POST", "/api/documents/"+epubBook.ID+"/note-link", `{"create":true}`, 400)
}

func TestObsidianLinkLookupDoesNotMarkAStaleNoteAsSynced(t *testing.T) {
	vault := makeTestVault(t, "paper")
	t.Setenv("PAPER_VAULT", vault)
	s := testServer(t)
	for _, method := range []string{"GET", "POST"} {
		t.Run(method, func(t *testing.T) {
			paper := insertTestDoc(t, s, Document{Title: "Linked paper " + method})
			if _, err := s.Store.DB.Exec("INSERT INTO document_notes VALUES(?,?,?)", paper.ID, "old SQLite note", now()); err != nil {
				t.Fatal(err)
			}
			dir := filepath.Join(vault, "wiki", "sources", "papers", "2026", paper.Title)
			if err := os.MkdirAll(dir, 0o755); err != nil {
				t.Fatal(err)
			}
			body := "---\nneoread_id: " + paper.ID + "\n---\n\nNewest Vault note"
			if err := os.WriteFile(filepath.Join(dir, "paper.md"), []byte(body), 0o644); err != nil {
				t.Fatal(err)
			}
			path := "/api/documents/" + paper.ID + "/note"
			link := decodeBody[documentNoteLinkResponse](t, workspaceRequest(t, s, method, path+"-link", `{"create":true}`, 200))
			if !link.Linked {
				t.Fatalf("expected a matched note: %+v", link)
			}
			note := decodeBody[documentNote](t, workspaceRequest(t, s, "GET", path, "", 200))
			if note.Body != body {
				t.Fatalf("note = %q, want %q", note.Body, body)
			}
		})
	}
}

func TestObsidianReconcilesLinkedSQLiteUpdates(t *testing.T) {
	for _, externalEdit := range []bool{false, true} {
		name := "mtime only"
		if externalEdit {
			name = "both copies edited"
		}
		t.Run(name, func(t *testing.T) {
			vault := makeTestVault(t, "paper")
			t.Setenv("PAPER_VAULT", vault)
			s := testServer(t)
			paper := insertTestDoc(t, s, Document{Title: "Linked note"})
			endpoint := "/api/documents/" + paper.ID + "/note"
			frontmatter := "---\ncustom: keep\n---\n\n"
			workspaceRequest(t, s, "PUT", endpoint, jsonText(documentNote{Body: frontmatter + "Original"}), 200)
			link := decodeBody[documentNoteLinkResponse](t, workspaceRequest(t, s, "GET", endpoint+"-link", "", 200))
			imageData := testNotePNG(t, 7)
			imagePath := addTestNoteImage(t, s, paper.ID, imageData, "png")
			imported := "Updated by an import\n\n![imported](" + imagePath + ")"
			if _, err := s.Store.DB.Exec("UPDATE document_notes SET body=?,updated_at=? WHERE document_id=?", imported, now(), paper.ID); err != nil {
				t.Fatal(err)
			}
			wantDB, wantDisk := frontmatter+imported, frontmatter+imported
			if externalEdit {
				wantDB, wantDisk = imported, frontmatter+"Edited in Obsidian"
				if err := os.WriteFile(link.FilePath, []byte(wantDisk), 0o600); err != nil {
					t.Fatal(err)
				}
			} else {
				future := time.Now().Add(time.Minute)
				if err := os.Chtimes(link.FilePath, future, future); err != nil {
					t.Fatal(err)
				}
			}
			for range 2 {
				note := decodeBody[documentNote](t, workspaceRequest(t, s, "GET", endpoint, "", 200))
				if note.Body != wantDB {
					t.Fatalf("read note = %q, want %q", note.Body, wantDB)
				}
			}
			disk, err := os.ReadFile(link.FilePath)
			if err != nil || string(disk) != wantDisk {
				t.Fatalf("vault note = %q, want %q, err=%v", disk, wantDisk, err)
			}
			image, err := os.ReadFile(filepath.Join(filepath.Dir(link.FilePath), imagePath))
			if externalEdit {
				if !errors.Is(err, os.ErrNotExist) {
					t.Fatalf("conflicted note unexpectedly published an image: %v", err)
				}
			} else if err != nil || !bytes.Equal(image, imageData) {
				t.Fatalf("reconciled note did not publish its image: %v", err)
			}
		})
	}
}

func TestObsidianSavesManagedNoteImagesBesideMarkdown(t *testing.T) {
	vault := makeTestVault(t, "paper")
	t.Setenv("PAPER_VAULT", vault)
	s := testServer(t)
	paper := insertTestDoc(t, s, Document{Title: "Note with images"})
	endpoint := "/api/documents/" + paper.ID + "/note"
	data := testNotePNG(t, 1)
	attachment := addedAttachment(t, s, paper.ID, "supplement.png", data)
	imagePath := addTestNoteImage(t, s, paper.ID, data, "png")
	codePath := addTestNoteImage(t, s, paper.ID, testNotePNG(t, 2), "png")
	body := "![Embedded][image]\n\n[image]: " + imagePath + "\n\n![Repeat](" + imagePath + ")\n\n`![Example](" + codePath + ")`"
	saved := decodeBody[documentNote](t, workspaceRequest(t, s, "PUT", endpoint, jsonText(documentNote{Body: body}), 200))
	link := decodeBody[documentNoteLinkResponse](t, workspaceRequest(t, s, "GET", endpoint+"-link", "", 200))
	noteDir := filepath.Dir(link.FilePath)
	if read := decodeBody[documentNote](t, workspaceRequest(t, s, "GET", endpoint, "", 200)); read.Body != saved.Body || !strings.HasSuffix(read.Body, body) {
		t.Fatalf("unexpected synced body: %q", read.Body)
	}
	assertFile := func(path string, want []byte) {
		t.Helper()
		if got, err := os.ReadFile(path); err != nil || !bytes.Equal(got, want) {
			t.Fatalf("unexpected file %s: %d bytes (%v)", path, len(got), err)
		}
	}
	assertFile(link.FilePath, []byte(saved.Body))
	asset := filepath.Join(noteDir, imagePath)
	assertFile(asset, data)
	for _, path := range []string{filepath.Join(vault, imagePath), filepath.Join(noteDir, codePath)} {
		if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("unexpected file %s: %v", path, err)
		}
	}
	requireTestNoteImage(t, s, imagePath, data, "image/png")
	for _, path := range []string{endpoint + "-assets?path=" + url.QueryEscape(imagePath), "/api/documents/" + paper.ID + "/attachments/" + attachment.ID + "/file"} {
		if w := request(t, s, "GET", path, nil); w.Code != 200 || !bytes.Equal(w.Body.Bytes(), data) {
			t.Fatalf("GET %s: %d (%d bytes)", path, w.Code, w.Body.Len())
		}
	}

	stamp := time.Unix(1700000000, 0)
	if err := os.Chtimes(asset, stamp, stamp); err != nil {
		t.Fatal(err)
	}
	customPath := "assets/" + strings.Repeat("a", 64) + ".png"
	customAsset := filepath.Join(noteDir, customPath)
	customData := testNotePNG(t, 3)
	if err := os.WriteFile(customAsset, customData, 0600); err != nil {
		t.Fatal(err)
	}
	putNoteImageMarkdown(t, s, paper.ID, body+"\n\n![Vault image]("+customPath+")")
	assertFile(asset, data)
	assertFile(customAsset, customData)
	if info, err := os.Stat(asset); err != nil || !info.ModTime().Equal(stamp) {
		t.Fatalf("identical managed image was rewritten: %v (%v)", info, err)
	}
}

func TestObsidianNoteImageRenameKeepsConcurrentWinner(t *testing.T) {
	assets, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer assets.Close()
	dir, err := assets.Open(".")
	if err != nil {
		t.Fatal(err)
	}
	defer dir.Close()

	const destination = "image.png"
	type result struct {
		name string
		err  error
	}
	names := []string{"one.tmp", "two.tmp"}
	for _, name := range names {
		if err := assets.WriteFile(name, []byte(name), 0600); err != nil {
			t.Fatal(err)
		}
	}
	start := make(chan struct{})
	results := make(chan result, len(names))
	for _, name := range names {
		go func() {
			<-start
			results <- result{name, renameObsidianNoteImageNoReplace(dir, name, destination)}
		}()
	}
	close(start)
	winner, loser := <-results, <-results
	if errors.Is(winner.err, errors.ErrUnsupported) && errors.Is(loser.err, errors.ErrUnsupported) {
		t.Skip("filesystem or platform does not support no-replace rename")
	}
	if loser.err == nil {
		winner, loser = loser, winner
	}
	if winner.err != nil || !errors.Is(loser.err, os.ErrExist) {
		t.Fatalf("expected one successful rename and one conflict: %+v %+v", winner, loser)
	}
	if data, err := assets.ReadFile(destination); err != nil || string(data) != winner.name {
		t.Fatalf("wrong destination bytes after concurrent rename: %q (%v)", data, err)
	}
	if data, err := assets.ReadFile(loser.name); err != nil || string(data) != loser.name {
		t.Fatalf("failed rename changed the staged file: %q (%v)", data, err)
	}
	if _, err := assets.Lstat(winner.name); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("successful rename left the staged file: %v", err)
	}
}

func TestObsidianNoteImagePublishRejectsPathsOutsideAssets(t *testing.T) {
	assets, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer assets.Close()
	if err := assets.WriteFile("stage", []byte("image bytes"), 0600); err != nil {
		t.Fatal(err)
	}
	absolute := filepath.Join(t.TempDir(), "escaped.png")
	for _, path := range []string{absolute, "../escaped.png"} {
		if err := publishNewObsidianNoteImage(assets, "stage", path); !errors.Is(err, os.ErrInvalid) {
			t.Fatalf("accepted destination outside assets: %v", err)
		}
		if err := publishNewObsidianNoteImage(assets, path, "image.png"); !errors.Is(err, os.ErrInvalid) {
			t.Fatalf("accepted source outside assets: %v", err)
		}
	}
}

func TestObsidianRejectsConflictingManagedImagePaths(t *testing.T) {
	for _, conflict := range []string{"existing file", "asset directory symlink", "image symlink"} {
		t.Run(conflict, func(t *testing.T) {
			if conflict != "existing file" && runtime.GOOS == "windows" {
				t.Skip("symbolic links require Windows Developer Mode or elevated privileges")
			}
			vault := makeTestVault(t, "paper")
			t.Setenv("PAPER_VAULT", vault)
			s := testServer(t)
			paper := insertTestDoc(t, s, Document{Title: "Protected note"})
			endpoint := "/api/documents/" + paper.ID + "/note"
			original := decodeBody[documentNote](t, workspaceRequest(t, s, "PUT", endpoint, jsonText(documentNote{Body: "Original note"}), 200))
			link := decodeBody[documentNoteLinkResponse](t, workspaceRequest(t, s, "GET", endpoint+"-link", "", 200))
			data := testNotePNG(t, 4)
			imagePath := addTestNoteImage(t, s, paper.ID, data, "png")
			asset := filepath.Join(filepath.Dir(link.FilePath), imagePath)
			assets := filepath.Dir(asset)
			protected := asset
			if conflict == "asset directory symlink" {
				dir := t.TempDir()
				protected = filepath.Join(dir, filepath.Base(asset))
				if err := os.Symlink(dir, assets); err != nil {
					t.Fatal(err)
				}
			} else if err := os.Mkdir(assets, 0755); err != nil {
				t.Fatal(err)
			}
			if conflict == "image symlink" {
				protected = filepath.Join(t.TempDir(), "outside.png")
				if err := os.Symlink(protected, asset); err != nil {
					t.Fatal(err)
				}
			}
			other := bytes.Repeat([]byte{'x'}, len(data))
			if err := os.WriteFile(protected, other, 0600); err != nil {
				t.Fatal(err)
			}
			workspaceRequest(t, s, "PUT", endpoint, jsonText(documentNote{Body: "![pasted](" + imagePath + ")"}), 500)
			if actual, err := os.ReadFile(protected); err != nil || !bytes.Equal(actual, other) {
				t.Fatalf("conflict changed existing attachment: %v", err)
			}
			if disk, err := os.ReadFile(link.FilePath); err != nil || string(disk) != original.Body {
				t.Fatalf("conflict changed Vault Markdown: %v", err)
			}
			if read := decodeBody[documentNote](t, workspaceRequest(t, s, "GET", endpoint, "", 200)); read != original {
				t.Fatalf("conflict changed the saved note: %+v", read)
			}
			requireTestNoteImage(t, s, imagePath, data, "image/png")
		})
	}
}

func TestObsidianAtomicNoteWritePreservesPermissions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix file permission bits")
	}
	for _, existingMode := range []os.FileMode{0, 0o600, 0o640} {
		path := filepath.Join(t.TempDir(), "note.md")
		wantMode := existingMode
		if existingMode == 0 {
			wantMode = 0o600
		} else {
			if err := os.WriteFile(path, []byte("original"), 0o600); err != nil {
				t.Fatal(err)
			}
			if err := os.Chmod(path, existingMode); err != nil {
				t.Fatal(err)
			}
		}
		if err := atomicWriteFile(path, []byte("updated")); err != nil {
			t.Fatal(err)
		}
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if mode := info.Mode().Perm(); mode != wantMode {
			t.Fatalf("note permissions = %o, want %o", mode, wantMode)
		}
	}
}

func TestObsidianPostNoteLinkCreateAndBindSecurity(t *testing.T) {
	vault := makeTestVault(t, "paper")
	t.Setenv("PAPER_VAULT", vault)
	s := testServer(t)

	doc := insertTestDoc(t, s, Document{
		ID:    "eeee5555ffff66667777888899990000",
		Title: "AnchorGen",
		Metadata: PaperMetadata{
			Date: "2026",
		},
	})

	// Explicit create via POST /note-link.
	created := decodeBody[documentNoteLinkResponse](t, workspaceRequest(t, s, "POST", "/api/documents/"+doc.ID+"/note-link", `{"create":true}`, 200))
	if !created.Linked || !strings.HasSuffix(created.RelativePath, "2026-anchorgen.md") {
		t.Fatalf("unexpected created note link: %+v", created)
	}
	// Repeating create is idempotent and does not create a second folder/file.
	createdAgain := decodeBody[documentNoteLinkResponse](t, workspaceRequest(t, s, "POST", "/api/documents/"+doc.ID+"/note-link", `{"create":true}`, 200))
	if createdAgain != created {
		t.Fatalf("create not idempotent: %+v vs %+v", createdAgain, created)
	}

	// Explicit bind to another .md inside vault succeeds and loads its body.
	customNote := filepath.Join(vault, "custom-note.md")
	if err := os.WriteFile(customNote, []byte("---\ntitle: Custom\n---\nBound content"), 0o644); err != nil {
		t.Fatal(err)
	}
	bound := decodeBody[documentNoteLinkResponse](t, workspaceRequest(t, s, "POST", "/api/documents/"+doc.ID+"/note-link", jsonText(map[string]string{"filePath": "custom-note.md"}), 200))
	if !bound.Linked || bound.FilePath != customNote {
		t.Fatalf("bind failed: %+v", bound)
	}

	// Reject non-.md file, outside-vault path, and symlink escaping vault.
	txtInVault := filepath.Join(vault, "plain.txt")
	_ = os.WriteFile(txtInVault, []byte("text"), 0o644)
	workspaceRequest(t, s, "POST", "/api/documents/"+doc.ID+"/note-link", jsonText(map[string]string{"filePath": txtInVault}), 400)

	outsideMD := filepath.Join(t.TempDir(), "outside.md")
	_ = os.WriteFile(outsideMD, []byte("secret"), 0o644)
	workspaceRequest(t, s, "POST", "/api/documents/"+doc.ID+"/note-link", jsonText(map[string]string{"filePath": outsideMD}), 403)

	escapeLink := filepath.Join(vault, "escape.md")
	if err := os.Symlink(outsideMD, escapeLink); err == nil {
		workspaceRequest(t, s, "POST", "/api/documents/"+doc.ID+"/note-link", jsonText(map[string]string{"filePath": escapeLink}), 403)
	}
}

func TestObsidianNoteAssetsServingAndSecurity(t *testing.T) {
	vault := makeTestVault(t, "paper")
	t.Setenv("PAPER_VAULT", vault)
	s := testServer(t)

	paper := insertTestDoc(t, s, Document{
		ID:    "ffff6666777788889999000011112222",
		Title: "Visual Policy",
		Metadata: PaperMetadata{
			Date: "2026",
		},
	})
	link := decodeBody[documentNoteLinkResponse](t, workspaceRequest(t, s, "POST", "/api/documents/"+paper.ID+"/note-link", `{"create":true}`, 200))
	paperDir := filepath.Dir(link.FilePath)

	pngBytes := []byte("\x89PNG\r\n\x1a\nfake-png-data")
	svgBytes := []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`)
	rootAssetBytes := []byte("\x89PNG\r\n\x1a\nvault-root-png")

	if err := os.WriteFile(filepath.Join(paperDir, "figures", "fig_01.png"), pngBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(paperDir, "figures", "diagram.svg"), svgBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(vault, "shared"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(vault, "shared", "logo.png"), rootAssetBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(vault, "secret.md"), []byte("private markdown"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Unauthenticated request is rejected (aligned with /api/note-images/{name}).
	unauth := httptest.NewRecorder()
	s.Handler().ServeHTTP(unauth, httptest.NewRequest("GET", "http://127.0.0.1:17840/api/documents/"+paper.ID+"/note-assets?path=figures/fig_01.png", nil))
	if unauth.Code != 401 {
		t.Fatalf("unauthenticated note-assets: got %d want 401", unauth.Code)
	}

	assetReq := func(rel string) *httptest.ResponseRecorder {
		return request(t, s, "GET", "/api/documents/"+paper.ID+"/note-assets?path="+url.QueryEscape(rel), nil)
	}

	// 1. Serves PNG relative to note directory with nosniff.
	w := assetReq("figures/fig_01.png")
	if w.Code != 200 || !bytes.Equal(w.Body.Bytes(), pngBytes) {
		t.Fatalf("PNG asset: code=%d len=%d", w.Code, w.Body.Len())
	}
	if got := w.Header().Get("Content-Type"); got != "image/png" {
		t.Fatalf("PNG Content-Type = %q", got)
	}
	if got := w.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("PNG X-Content-Type-Options = %q", got)
	}

	// 2. Serves SVG with sandbox + default-src 'none' CSP and nosniff.
	w = assetReq("figures/diagram.svg")
	if w.Code != 200 || !bytes.Equal(w.Body.Bytes(), svgBytes) {
		t.Fatalf("SVG asset: code=%d", w.Code)
	}
	if got := w.Header().Get("Content-Type"); got != "image/svg+xml" {
		t.Fatalf("SVG Content-Type = %q", got)
	}
	if got := w.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("SVG nosniff = %q", got)
	}
	csp := w.Header().Get("Content-Security-Policy")
	if !strings.Contains(csp, "sandbox") || !strings.Contains(csp, "default-src 'none'") {
		t.Fatalf("SVG CSP missing sandbox/default-src 'none': %q", csp)
	}

	// 3. Falls back to vault root when not present relative to note directory.
	w = assetReq("shared/logo.png")
	if w.Code != 200 || !bytes.Equal(w.Body.Bytes(), rootAssetBytes) {
		t.Fatalf("vault-root fallback failed: code=%d", w.Code)
	}

	// 4. Missing asset returns 404.
	if w := assetReq("figures/missing.png"); w.Code != 404 {
		t.Fatalf("missing asset: got %d want 404", w.Code)
	}

	// 5. Rejects empty path, traversal, absolute paths, null bytes, and non-media types.
	if w := assetReq(""); w.Code != 400 {
		t.Fatalf("empty path: got %d want 400", w.Code)
	}
	if w := assetReq("figures/fig_01.png\x00.png"); w.Code != 400 {
		t.Fatalf("null byte path: got %d want 400", w.Code)
	}
	for _, bad := range []string{
		"../secret.png",
		"figures/../../outside.png",
		"/etc/passwd",
		"/tmp/test.png",
		"secret.md",
		"figures/evil.html",
	} {
		if w := assetReq(bad); w.Code != 403 && w.Code != 400 {
			t.Fatalf("bad path %q: got %d want 403/400", bad, w.Code)
		}
	}

	// 6. Rejects symlinks pointing outside the vault!
	outsidePNG := filepath.Join(t.TempDir(), "outside.png")
	if err := os.WriteFile(outsidePNG, []byte("secret-outside-png"), 0o644); err != nil {
		t.Fatal(err)
	}
	symlinkPNG := filepath.Join(paperDir, "figures", "escape.png")
	if err := os.Symlink(outsidePNG, symlinkPNG); err == nil {
		if w := assetReq("figures/escape.png"); w.Code != 403 {
			t.Fatalf("symlink escape: got %d want 403", w.Code)
		}
	}
}

func TestObsidianTitleSanitizationAndSourceIDUniqueness(t *testing.T) {
	vault := makeTestVault(t, "paper")

	// Forbidden characters and >120 rune word-boundary truncation.
	got := sanitizeObsidianPaperTitle("Alpha: Beta/Gamma|Delta[1]#2^3?4*5\"6<7>8...")
	if strings.ContainsAny(got, `:/\|[]#^?*"<>`) || strings.HasSuffix(got, ".") {
		t.Fatalf("sanitized title kept forbidden chars: %q", got)
	}
	longTitle := strings.Repeat("word ", 35) // 175 chars
	truncated := sanitizeObsidianPaperTitle(longTitle)
	if len([]rune(truncated)) > 120 || strings.HasSuffix(truncated, " ") {
		t.Fatalf("long title not truncated cleanly (len=%d): %q", len([]rune(truncated)), truncated)
	}

	// Collision suffixing: -2, -3.
	firstDir := filepath.Join(vault, "wiki", "sources", "papers", "2026", "First")
	if err := os.MkdirAll(firstDir, 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(firstDir, "2026-anchor-gen.md"), []byte("---\ntitle: First\n---\n"), 0o644)
	_ = os.WriteFile(filepath.Join(firstDir, "2026-anchor-gen-2.md"), []byte("---\ntitle: Second\n---\n"), 0o644)

	_, sourceID, _ := generateObsidianNoteTarget(vault, Document{
		ID:       "12345678",
		Title:    "Anchor Gen",
		Metadata: PaperMetadata{Date: "2026"},
	})
	if sourceID != "2026-anchor-gen-3" {
		t.Fatalf("collision suffix: got %q want 2026-anchor-gen-3", sourceID)
	}
}
