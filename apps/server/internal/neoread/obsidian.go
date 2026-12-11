package neoread

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"go.yaml.in/yaml/v3"
)

const obsidianNoteLinkSchema = `
CREATE TABLE IF NOT EXISTS document_note_links(
	document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
	vault_path  TEXT NOT NULL,
	file_path   TEXT NOT NULL,
	file_mtime  INTEGER NOT NULL DEFAULT 0,
	file_sha256 TEXT NOT NULL DEFAULT '',
	updated_at  TEXT NOT NULL
);`

func (s *Store) installObsidianNoteSchema() error {
	_, err := s.DB.Exec(obsidianNoteLinkSchema)
	return err
}

// obsidianConfigPath returns the path to paper-to-obsidian's vault config file.
// Tests override this in TestMain so the suite never touches the user's vault.
var obsidianConfigPath = defaultObsidianConfigPath

func defaultObsidianConfigPath() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, ".config", "paper-to-obsidian", "config.json")
}

func expandHomePath(p string) string {
	p = strings.TrimSpace(p)
	if p == "" {
		return ""
	}
	if p == "~" || strings.HasPrefix(p, "~/") || strings.HasPrefix(p, `~\`) {
		home, err := os.UserHomeDir()
		if err != nil || home == "" {
			return p
		}
		if p == "~" {
			return home
		}
		return filepath.Join(home, p[2:])
	}
	return p
}

// isValidObsidianVault verifies path is an existing directory containing a
// .obsidian directory and returns its symlink-resolved canonical path.
func isValidObsidianVault(raw string) (string, bool) {
	expanded := expandHomePath(raw)
	if expanded == "" || !filepath.IsAbs(expanded) {
		return "", false
	}
	canonical, err := filepath.EvalSymlinks(expanded)
	if err != nil {
		return "", false
	}
	info, err := os.Stat(canonical)
	if err != nil || !info.IsDir() {
		return "", false
	}
	marker, err := os.Stat(filepath.Join(canonical, ".obsidian"))
	if err != nil || !marker.IsDir() {
		return "", false
	}
	return canonical, true
}

// resolveObsidianVault resolves the active Obsidian vault path in order:
// 1. The isolated desktop profile's vault, when a profile is configured
// 2. PAPER_VAULT environment variable
// 3. ~/.config/paper-to-obsidian/config.json {"vault": "..."}
// Returns "" when no valid vault is configured.
func resolveObsidianVault() string {
	if profile := os.Getenv("NEOREAD_ISOLATED_PROFILE"); profile != "" {
		root, err := filepath.EvalSymlinks(profile)
		if err != nil {
			return ""
		}
		path := filepath.Join(root, "vault")
		if vault, ok := isValidObsidianVault(path); ok && vault == path {
			return vault
		}
		return ""
	}
	if env := os.Getenv("PAPER_VAULT"); env != "" {
		if canonical, ok := isValidObsidianVault(env); ok {
			return canonical
		}
	}
	cfgPath := obsidianConfigPath()
	if cfgPath == "" {
		return ""
	}
	data, err := os.ReadFile(cfgPath)
	if err != nil {
		return ""
	}
	var cfg struct {
		Vault string `json:"vault"`
	}
	if json.Unmarshal(data, &cfg) != nil || cfg.Vault == "" {
		return ""
	}
	if canonical, ok := isValidObsidianVault(cfg.Vault); ok {
		return canonical
	}
	return ""
}

func obsidianWorkspaceLabel(vaultPath string) string {
	base := filepath.Base(vaultPath)
	if base == "" || base == "." || base == string(filepath.Separator) {
		return "Obsidian"
	}
	return "Obsidian · " + base
}

// ensureObsidianWorkspace idempotently registers the configured Obsidian vault
// as NeoRead's default chat workspace, deduplicating by EvalSymlinks.
// Returns ("", "", nil) when no valid Obsidian vault is configured.
func (s *Server) ensureObsidianWorkspace(ctx context.Context) (workspaceID string, vaultPath string, err error) {
	vaultPath = resolveObsidianVault()
	if vaultPath == "" {
		return "", "", nil
	}
	workspace, err := s.Store.ensureObsidianChatWorkspace(ctx, vaultPath)
	if err != nil {
		s.diagnosticEvent(slog.LevelWarn, "obsidian.workspace.register_failed", "requestId", requestID(ctx), "errorCode", "storage")
		return "", vaultPath, err
	}
	return workspace.ID, vaultPath, nil
}

func (s *Store) ensureObsidianChatWorkspace(ctx context.Context, canonicalVault string) (chatWorkspace, error) {
	var workspace chatWorkspace
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return workspace, err
	}
	defer tx.Rollback()

	rows, err := tx.QueryContext(ctx, "SELECT id,directory,is_default FROM chat_workspace_registry ORDER BY rowid")
	if err != nil {
		return workspace, err
	}
	type existingRow struct {
		id        string
		directory string
		isDefault bool
	}
	var existing []existingRow
	for rows.Next() {
		var r existingRow
		if scanErr := rows.Scan(&r.id, &r.directory, &r.isDefault); scanErr != nil {
			rows.Close()
			return workspace, scanErr
		}
		existing = append(existing, r)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return workspace, err
	}
	rows.Close()

	matchedID := ""
	matchedIsDefault := false
	for _, row := range existing {
		if row.directory == canonicalVault {
			matchedID = row.id
			matchedIsDefault = row.isDefault
			break
		}
		if resolved, evalErr := filepath.EvalSymlinks(row.directory); evalErr == nil && resolved == canonicalVault {
			matchedID = row.id
			matchedIsDefault = row.isDefault
			break
		}
	}

	label := obsidianWorkspaceLabel(canonicalVault)
	if matchedID != "" {
		if !matchedIsDefault {
			if _, err := tx.ExecContext(ctx, "UPDATE chat_workspace_registry SET is_default=0 WHERE is_default=1 AND id!=?", matchedID); err != nil {
				return workspace, err
			}
			if _, err := tx.ExecContext(ctx, "UPDATE chat_workspace_registry SET is_default=1 WHERE id=?", matchedID); err != nil {
				return workspace, err
			}
		}
		if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO chat_workspace_names(workspace_id,name) VALUES(?,?)", matchedID, label); err != nil {
			return workspace, err
		}
		if err := workspace.scan(tx.QueryRowContext(ctx, chatWorkspaceSelect+" WHERE r.id=?", matchedID)); err != nil {
			return workspace, err
		}
		return workspace, tx.Commit()
	}

	if _, err := tx.ExecContext(ctx, "UPDATE chat_workspace_registry SET is_default=0 WHERE is_default=1"); err != nil {
		return workspace, err
	}
	newID := id()
	if _, err := tx.ExecContext(ctx, "INSERT INTO chat_workspace_registry(id,directory,is_default) VALUES(?,?,1)", newID, canonicalVault); err != nil {
		return workspace, err
	}
	if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO chat_workspace_names(workspace_id,name) VALUES(?,?)", newID, label); err != nil {
		return workspace, err
	}
	if err := workspace.scan(tx.QueryRowContext(ctx, chatWorkspaceSelect+" WHERE r.id=?", newID)); err != nil {
		return workspace, err
	}
	return workspace, tx.Commit()
}

type documentNoteLink struct {
	DocumentID string
	VaultPath  string
	FilePath   string
	FileMtime  int64
	FileSHA256 string
	UpdatedAt  string
}

func (s *Store) readDocumentNoteLink(ctx context.Context, documentID string) (documentNoteLink, bool, error) {
	var link documentNoteLink
	err := s.DB.QueryRowContext(ctx,
		"SELECT document_id,vault_path,file_path,file_mtime,file_sha256,updated_at FROM document_note_links WHERE document_id=?",
		documentID,
	).Scan(&link.DocumentID, &link.VaultPath, &link.FilePath, &link.FileMtime, &link.FileSHA256, &link.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return documentNoteLink{}, false, nil
	}
	if err != nil {
		return documentNoteLink{}, false, err
	}
	return link, true, nil
}

func (s *Store) saveDocumentNoteLink(ctx context.Context, link documentNoteLink) error {
	_, err := s.DB.ExecContext(ctx, `INSERT INTO document_note_links(document_id,vault_path,file_path,file_mtime,file_sha256,updated_at)
		VALUES(?,?,?,?,?,?)
		ON CONFLICT(document_id) DO UPDATE SET
			vault_path=excluded.vault_path,
			file_path=excluded.file_path,
			file_mtime=excluded.file_mtime,
			file_sha256=excluded.file_sha256,
			updated_at=excluded.updated_at`,
		link.DocumentID, link.VaultPath, link.FilePath, link.FileMtime, link.FileSHA256, link.UpdatedAt,
	)
	return err
}

func isObsidianPaper(d Document) bool {
	return d.Library == "papers" || (d.Type == "pdf" && d.Category == "paper")
}

// resolvePathWithinVault verifies that target resolves via EvalSymlinks to a
// path strictly inside canonicalVault (never equal to canonicalVault itself).
func resolvePathWithinVault(canonicalVault, target string) (string, bool) {
	if canonicalVault == "" || target == "" || strings.ContainsRune(target, '\x00') {
		return "", false
	}
	resolved, err := filepath.EvalSymlinks(target)
	if err != nil {
		return "", false
	}
	rel, err := filepath.Rel(canonicalVault, resolved)
	if err != nil || rel == "." || !filepath.IsLocal(rel) {
		return "", false
	}
	return resolved, true
}

// checkNewPathWithinVault verifies that a target path to be created inside
// canonicalVault cannot escape via symlinks on any existing ancestor.
func checkNewPathWithinVault(canonicalVault, target string) bool {
	if canonicalVault == "" || target == "" || strings.ContainsRune(target, '\x00') {
		return false
	}
	cleanTarget := filepath.Clean(target)
	rel, err := filepath.Rel(canonicalVault, cleanTarget)
	if err != nil || rel == "." || !filepath.IsLocal(rel) {
		return false
	}
	cur := cleanTarget
	for {
		if _, statErr := os.Lstat(cur); statErr == nil {
			if cur == canonicalVault {
				return true
			}
			_, ok := resolvePathWithinVault(canonicalVault, cur)
			return ok
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return false
		}
		cur = parent
	}
}

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func atomicWriteFile(path string, data []byte) error {
	dir := filepath.Dir(path)
	temp, err := os.CreateTemp(dir, ".neoread-note-*.tmp")
	if err != nil {
		return err
	}
	tempName := temp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tempName)
		}
	}()
	if _, err := temp.Write(data); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Sync(); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tempName, 0o644); err != nil {
		return err
	}
	if err := os.Rename(tempName, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}

// --- Frontmatter parsing, normalization, matching, and creation ---

type parsedFrontmatter struct {
	SourceID  string
	Title     string
	ArXiv     string
	URL       string
	NeoReadID string
}

// splitYAMLFrontmatter extracts the YAML frontmatter block (including leading
// and closing --- lines) and inner YAML text if s begins with valid frontmatter.
func splitYAMLFrontmatter(s string) (fullBlock string, yamlInner string, rest string, ok bool) {
	trimmed := strings.TrimPrefix(s, "\xef\xbb\xbf")
	var openLen int
	switch {
	case strings.HasPrefix(trimmed, "---\n"):
		openLen = 4
	case strings.HasPrefix(trimmed, "---\r\n"):
		openLen = 5
	default:
		return "", "", s, false
	}
	afterOpen := trimmed[openLen:]
	offset := 0
	for offset <= len(afterOpen) {
		lineEnd := strings.IndexByte(afterOpen[offset:], '\n')
		var line string
		var nextOffset int
		if lineEnd < 0 {
			line = afterOpen[offset:]
			nextOffset = len(afterOpen)
		} else {
			line = afterOpen[offset : offset+lineEnd]
			nextOffset = offset + lineEnd + 1
		}
		cleanLine := strings.TrimRight(line, " \t\r")
		if cleanLine == "---" || cleanLine == "..." {
			yamlInner = afterOpen[:offset]
			fullBlock = strings.TrimRight(trimmed[:openLen+nextOffset], "\r\n")
			rest = afterOpen[nextOffset:]
			return fullBlock, yamlInner, rest, true
		}
		if lineEnd < 0 {
			break
		}
		offset = nextOffset
	}
	return "", "", s, false
}

func hasYAMLFrontmatter(s string) bool {
	_, _, _, ok := splitYAMLFrontmatter(s)
	return ok
}

func parseObsidianFrontmatterFile(path string) (parsedFrontmatter, bool) {
	f, err := os.Open(path)
	if err != nil {
		return parsedFrontmatter{}, false
	}
	defer f.Close()
	buf, err := io.ReadAll(io.LimitReader(f, 64<<10))
	if err != nil {
		return parsedFrontmatter{}, false
	}
	_, yamlInner, _, ok := splitYAMLFrontmatter(string(buf))
	if !ok {
		return parsedFrontmatter{}, false
	}
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(yamlInner), &doc); err != nil || len(doc.Content) == 0 {
		return parsedFrontmatter{}, false
	}
	mapping := doc.Content[0]
	if mapping.Kind != yaml.MappingNode {
		return parsedFrontmatter{}, false
	}
	var out parsedFrontmatter
	for i := 0; i+1 < len(mapping.Content); i += 2 {
		k := strings.TrimSpace(mapping.Content[i].Value)
		v := mapping.Content[i+1]
		if v.Kind != yaml.ScalarNode {
			continue
		}
		val := strings.TrimSpace(v.Value)
		switch k {
		case "source_id":
			out.SourceID = val
		case "title":
			out.Title = val
		case "arxiv":
			out.ArXiv = val
		case "url":
			out.URL = val
		case "neoread_id":
			out.NeoReadID = val
		}
	}
	return out, true
}

var (
	obsidianArXivVersionSuffix = regexp.MustCompile(`(?i)v\d+$`)
	obsidianArXivIDPattern     = regexp.MustCompile(`^(\d{4}\.\d{4,5}|[a-z\-]+(\.[a-z]{2})?/\d{7})$`)
	obsidianYearPrefixPattern  = regexp.MustCompile(`^(\d{4})`)
	obsidianNewArXivYear       = regexp.MustCompile(`^(\d{2})\d{2}\.\d{4,5}$`)
)

func normalizeObsidianArXiv(raw string) string {
	v := strings.TrimSpace(raw)
	if v == "" {
		return ""
	}
	lower := strings.ToLower(v)
	if idx := strings.Index(lower, "arxiv.org/"); idx >= 0 {
		v = v[idx+len("arxiv.org/"):]
		v = strings.SplitN(v, "?", 2)[0]
		v = strings.SplitN(v, "#", 2)[0]
		v = strings.TrimRight(v, "/")
		lowerV := strings.ToLower(v)
		for _, prefix := range []string{"abs/", "pdf/", "html/"} {
			if strings.HasPrefix(lowerV, prefix) {
				v = v[len(prefix):]
				break
			}
		}
		v = strings.TrimSuffix(strings.ToLower(v), ".pdf")
	} else {
		v = strings.ToLower(v)
		v = strings.TrimPrefix(v, "arxiv:")
		v = strings.TrimSpace(v)
		v = strings.TrimSuffix(v, ".pdf")
	}
	v = strings.TrimRight(v, "/")
	v = obsidianArXivVersionSuffix.ReplaceAllString(v, "")
	if !obsidianArXivIDPattern.MatchString(v) {
		return ""
	}
	return v
}

func normalizeObsidianURL(raw string) string {
	v := strings.TrimSpace(raw)
	if v == "" {
		return ""
	}
	v = strings.ToLower(v)
	v = strings.TrimPrefix(v, "https://")
	v = strings.TrimPrefix(v, "http://")
	v = strings.TrimPrefix(v, "www.")
	v = strings.SplitN(v, "#", 2)[0]
	v = strings.TrimRight(v, "/")
	v = strings.TrimSuffix(v, ".pdf")
	v = strings.TrimRight(v, "/")
	// Treat arxiv abs/pdf/html and version suffixes on the same paper as equal.
	if arxiv := normalizeObsidianArXiv(raw); arxiv != "" && strings.Contains(v, "arxiv.org/") {
		return "arxiv.org/abs/" + arxiv
	}
	return v
}

func normalizeObsidianTitle(raw string) string {
	var b strings.Builder
	lastSpace := true
	for _, r := range strings.ToLower(strings.TrimSpace(raw)) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
			lastSpace = false
		} else if !lastSpace {
			b.WriteByte(' ')
			lastSpace = true
		}
	}
	return strings.TrimSpace(b.String())
}

func matchNeoReadID(docID, fmID string) bool {
	docID = strings.ToLower(strings.TrimSpace(docID))
	fmID = strings.ToLower(strings.TrimSpace(fmID))
	if docID == "" || fmID == "" {
		return false
	}
	if docID == fmID {
		return true
	}
	if len(fmID) >= 8 && strings.HasPrefix(docID, fmID) {
		return true
	}
	if len(docID) >= 8 && strings.HasPrefix(fmID, docID) {
		return true
	}
	return false
}

func isSkippedObsidianNoteFile(path string) bool {
	base := strings.ToLower(filepath.Base(path))
	return base == "index.md" || base == "log.md" || base == "readme.md"
}

func scanVaultPaperMarkdownFiles(canonicalVault string) []string {
	pattern := filepath.Join(canonicalVault, "wiki", "sources", "papers", "*", "*", "*.md")
	matches, err := filepath.Glob(pattern)
	if err != nil || len(matches) == 0 {
		return nil
	}
	sort.Strings(matches)
	out := make([]string, 0, len(matches))
	for _, candidate := range matches {
		if isSkippedObsidianNoteFile(candidate) {
			continue
		}
		resolved, ok := resolvePathWithinVault(canonicalVault, candidate)
		if !ok {
			continue
		}
		info, statErr := os.Stat(resolved)
		if statErr != nil || !info.Mode().IsRegular() {
			continue
		}
		out = append(out, resolved)
	}
	return out
}

func documentArXivID(d Document) string {
	if id := normalizeObsidianArXiv(d.Metadata.ArXiv); id != "" {
		return id
	}
	if id := normalizeObsidianArXiv(d.Metadata.URL); id != "" {
		return id
	}
	return ""
}

func frontmatterArXivID(fm parsedFrontmatter) string {
	if id := normalizeObsidianArXiv(fm.ArXiv); id != "" {
		return id
	}
	if id := normalizeObsidianArXiv(fm.URL); id != "" {
		return id
	}
	return ""
}

// findMatchingObsidianNote scans <vault>/wiki/sources/papers/*/*/*.md and
// returns the highest-priority match by:
// 1. neoread_id (exact or >=8 prefix)
// 2. normalized arxiv ID
// 3. normalized url
// 4. normalized title
func findMatchingObsidianNote(canonicalVault string, d Document) string {
	files := scanVaultPaperMarkdownFiles(canonicalVault)
	if len(files) == 0 {
		return ""
	}
	docArXiv := documentArXivID(d)
	docURL := normalizeObsidianURL(d.Metadata.URL)
	docTitle := normalizeObsidianTitle(d.Title)

	bestTier := 99
	bestPath := ""
	for _, path := range files {
		fm, ok := parseObsidianFrontmatterFile(path)
		if !ok {
			continue
		}
		tier := 99
		switch {
		case matchNeoReadID(d.ID, fm.NeoReadID):
			tier = 1
		case docArXiv != "" && frontmatterArXivID(fm) == docArXiv:
			tier = 2
		case docURL != "" && normalizeObsidianURL(fm.URL) == docURL:
			tier = 3
		case docTitle != "" && normalizeObsidianTitle(fm.Title) == docTitle:
			tier = 4
		}
		if tier < bestTier {
			bestTier = tier
			bestPath = path
			if bestTier == 1 {
				break
			}
		}
	}
	return bestPath
}

// resolveExistingObsidianNote finds an already-linked or matching .md file in
// canonicalVault without creating any files or modifying existing frontmatter.
func (s *Server) resolveExistingObsidianNote(ctx context.Context, canonicalVault string, d Document) (filePath string, storedLink documentNoteLink, hasLink bool, err error) {
	link, ok, err := s.Store.readDocumentNoteLink(ctx, d.ID)
	if err != nil {
		return "", documentNoteLink{}, false, err
	}
	if ok && link.FilePath != "" {
		if resolved, within := resolvePathWithinVault(canonicalVault, link.FilePath); within {
			if info, statErr := os.Stat(resolved); statErr == nil && info.Mode().IsRegular() && strings.EqualFold(filepath.Ext(resolved), ".md") {
				return resolved, link, true, nil
			}
		}
	}
	if !isObsidianPaper(d) {
		return "", link, ok, nil
	}
	matched := findMatchingObsidianNote(canonicalVault, d)
	if matched == "" {
		return "", link, ok, nil
	}
	return matched, link, ok, nil
}

func inferObsidianPaperYear(d Document) string {
	if m := obsidianYearPrefixPattern.FindStringSubmatch(strings.TrimSpace(d.Metadata.Date)); len(m) == 2 {
		return m[1]
	}
	if arxiv := documentArXivID(d); arxiv != "" {
		if m := obsidianNewArXivYear.FindStringSubmatch(arxiv); len(m) == 2 {
			return "20" + m[1]
		}
	}
	return time.Now().Format("2006")
}

func sanitizeObsidianPaperTitle(raw string) string {
	var b strings.Builder
	for _, r := range raw {
		switch r {
		case ':':
			b.WriteString(" -")
		case '/', '\\', '|', '[', ']', '#', '^', '?', '*', '"', '<', '>':
			b.WriteByte('-')
		default:
			if unicode.IsControl(r) || unicode.IsSpace(r) {
				b.WriteByte(' ')
			} else {
				b.WriteRune(r)
			}
		}
	}
	collapsed := strings.Join(strings.Fields(b.String()), " ")
	collapsed = strings.TrimLeft(collapsed, ". ")
	collapsed = strings.TrimRight(collapsed, ". ")
	runes := []rune(collapsed)
	if len(runes) > 120 {
		cut := 120
		for i := 120; i >= 40; i-- {
			if runes[i-1] == ' ' {
				cut = i - 1
				break
			}
		}
		collapsed = strings.TrimRight(string(runes[:cut]), ". ")
	}
	if collapsed == "" || collapsed == "." || collapsed == ".." {
		return "Untitled Paper"
	}
	return collapsed
}

var obsidianStopwords = map[string]bool{
	"a": true, "an": true, "the": true, "of": true, "for": true,
	"and": true, "on": true, "in": true, "with": true, "via": true,
	"using": true, "towards": true, "toward": true, "to": true,
	"from": true, "by": true, "at": true, "as": true, "is": true, "are": true,
}

var asciiWordPattern = regexp.MustCompile(`[a-z0-9]+`)

func obsidianShortSlug(title, fallbackID string) string {
	words := asciiWordPattern.FindAllString(strings.ToLower(title), -1)
	selected := make([]string, 0, 4)
	totalLen := 0
	for _, w := range words {
		if obsidianStopwords[w] {
			continue
		}
		addLen := len(w)
		if len(selected) > 0 {
			addLen++
		}
		if len(selected) > 0 && totalLen+addLen > 40 {
			break
		}
		if len(selected) == 0 && len(w) > 40 {
			w = w[:40]
			addLen = 40
		}
		selected = append(selected, w)
		totalLen += addLen
		if len(selected) == 4 {
			break
		}
	}
	if len(selected) > 0 {
		return strings.Join(selected, "-")
	}
	fallback := strings.ToLower(strings.TrimSpace(fallbackID))
	if len(fallback) > 8 {
		fallback = fallback[:8]
	}
	fallback = asciiWordPattern.FindString(fallback)
	if fallback == "" {
		return "paper"
	}
	return fallback
}

func existingObsidianSourceIDs(canonicalVault string) map[string]bool {
	used := map[string]bool{}
	for _, path := range scanVaultPaperMarkdownFiles(canonicalVault) {
		stem := strings.TrimSuffix(filepath.Base(path), filepath.Ext(path))
		used[strings.ToLower(stem)] = true
	}
	return used
}

func generateObsidianNoteTarget(canonicalVault string, d Document) (paperDir, sourceID, filePath string) {
	year := inferObsidianPaperYear(d)
	sanitizedTitle := sanitizeObsidianPaperTitle(d.Title)
	short := obsidianShortSlug(d.Title, d.ID)
	arxiv := documentArXivID(d)

	var baseID string
	if arxiv != "" {
		slugArXiv := strings.NewReplacer(".", "-", "/", "-").Replace(arxiv)
		baseID = "arxiv-" + slugArXiv + "-" + short
	} else {
		baseID = year + "-" + short
	}

	used := existingObsidianSourceIDs(canonicalVault)
	sourceID = baseID
	for suffix := 2; used[strings.ToLower(sourceID)]; suffix++ {
		sourceID = baseID + "-" + strconv.Itoa(suffix)
	}

	paperDir = filepath.Join(canonicalVault, "wiki", "sources", "papers", year, sanitizedTitle)
	filePath = filepath.Join(paperDir, sourceID+".md")
	return paperDir, sourceID, filePath
}

func yamlQuote(s string) string {
	// Encode scalar cleanly via yaml.Marshal so quotes, colons and newlines stay valid.
	b, err := yaml.Marshal(s)
	if err != nil {
		return strconv.Quote(s)
	}
	trimmed := strings.TrimSpace(string(b))
	if strings.HasPrefix(trimmed, `"`) || strings.HasPrefix(trimmed, `'`) {
		return trimmed
	}
	return strconv.Quote(s)
}

func buildStandardObsidianFrontmatter(d Document, sourceID string) string {
	today := time.Now().Format("2006-01-02")
	year := inferObsidianPaperYear(d)
	arxiv := documentArXivID(d)
	paperURL := strings.TrimSpace(d.Metadata.URL)
	if paperURL == "" && arxiv != "" {
		paperURL = "https://arxiv.org/abs/" + arxiv
	}
	var b bytes.Buffer
	b.WriteString("---\n")
	b.WriteString("type: source\n")
	b.WriteString("source_type: paper\n")
	fmt.Fprintf(&b, "source_id: %s\n", yamlQuote(sourceID))
	fmt.Fprintf(&b, "title: %s\n", yamlQuote(d.Title))
	fmt.Fprintf(&b, "year: %s\n", year)
	fmt.Fprintf(&b, "arxiv: %s\n", yamlQuote(arxiv))
	fmt.Fprintf(&b, "url: %s\n", yamlQuote(paperURL))
	fmt.Fprintf(&b, "neoread_id: %s\n", yamlQuote(d.ID))
	fmt.Fprintf(&b, "date_created: %s\n", today)
	fmt.Fprintf(&b, "date_modified: %s\n", today)
	b.WriteString("status: stub\n")
	b.WriteString("explored: false\n")
	b.WriteString("confidence: low\n")
	b.WriteString("---")
	return b.String()
}

func composeObsidianMarkdown(d Document, sourceID, existingDiskContent, incomingBody string) string {
	if hasYAMLFrontmatter(incomingBody) {
		return incomingBody
	}
	var frontmatter string
	if existingBlock, _, _, ok := splitYAMLFrontmatter(existingDiskContent); ok {
		frontmatter = existingBlock
	} else {
		frontmatter = buildStandardObsidianFrontmatter(d, sourceID)
	}
	body := strings.TrimLeft(incomingBody, "\r\n")
	if body == "" {
		return frontmatter + "\n"
	}
	return frontmatter + "\n\n" + body
}

// --- Bidirectional sync integration for GET/PUT /api/documents/{id}/note ---

func (s *Server) readDocumentNoteSynced(ctx context.Context, documentID string) (documentNote, error) {
	vaultPath := resolveObsidianVault()
	if vaultPath == "" {
		return s.Store.readDocumentNote(ctx, documentID)
	}

	s.obsidianMu.Lock()
	defer s.obsidianMu.Unlock()

	dbNote, err := s.Store.readDocumentNote(ctx, documentID)
	if err != nil {
		return documentNote{}, err
	}
	doc, docErr := s.Store.Document(documentID)
	if docErr != nil || doc.DeletedAt != "" {
		return dbNote, nil
	}

	diskPath, storedLink, hasLink, err := s.resolveExistingObsidianNote(ctx, vaultPath, doc)
	if err != nil {
		s.diagnosticEvent(slog.LevelWarn, "obsidian.note.sync_failed", "requestId", requestID(ctx), "documentId", documentID, "phase", "resolve", "errorCode", "storage")
		return dbNote, nil
	}

	if diskPath != "" {
		info, statErr := os.Stat(diskPath)
		raw, readErr := os.ReadFile(diskPath)
		if statErr != nil || readErr != nil {
			s.diagnosticEvent(slog.LevelWarn, "obsidian.note.sync_failed", "requestId", requestID(ctx), "documentId", documentID, "phase", "read_disk", "errorCode", "filesystem")
			return dbNote, nil
		}
		diskBody := string(raw)
		diskMtime := info.ModTime().UnixNano()
		diskHash := sha256Hex(raw)

		linkMatches := hasLink && storedLink.VaultPath == vaultPath && storedLink.FilePath == diskPath
		diskChanged := !linkMatches || diskHash != storedLink.FileSHA256 || diskMtime != storedLink.FileMtime
		if diskChanged || (dbNote.Body == "" && diskBody != "") {
			stamp := now()
			if _, execErr := s.Store.DB.ExecContext(ctx,
				"INSERT INTO document_notes VALUES(?,?,?) ON CONFLICT(document_id) DO UPDATE SET body=excluded.body,updated_at=excluded.updated_at",
				documentID, diskBody, stamp,
			); execErr != nil {
				return documentNote{}, execErr
			}
			_ = s.Store.saveDocumentNoteLink(ctx, documentNoteLink{
				DocumentID: documentID,
				VaultPath:  vaultPath,
				FilePath:   diskPath,
				FileMtime:  diskMtime,
				FileSHA256: diskHash,
				UpdatedAt:  stamp,
			})
			return documentNote{Body: diskBody, UpdatedAt: stamp}, nil
		}
		return dbNote, nil
	}

	// Disk has no note yet: never create an empty shell on read, but flush an
	// existing non-empty SQLite paper note to disk and establish the link.
	if strings.TrimSpace(dbNote.Body) == "" || !isObsidianPaper(doc) {
		return dbNote, nil
	}
	synced, _, syncErr := s.writeObsidianNoteLocked(ctx, vaultPath, doc, "", dbNote.Body)
	if syncErr != nil {
		s.diagnosticEvent(slog.LevelWarn, "obsidian.note.sync_failed", "requestId", requestID(ctx), "documentId", documentID, "phase", "initial_flush", "errorCode", "filesystem")
		return dbNote, nil
	}
	return synced, nil
}

func (s *Server) saveDocumentNoteSynced(ctx context.Context, doc Document, incomingBody string) (documentNote, error) {
	vaultPath := resolveObsidianVault()
	if vaultPath == "" || doc.DeletedAt != "" {
		stamp := now()
		if _, err := s.Store.DB.ExecContext(ctx,
			"INSERT INTO document_notes VALUES(?,?,?) ON CONFLICT(document_id) DO UPDATE SET body=excluded.body,updated_at=excluded.updated_at",
			doc.ID, incomingBody, stamp,
		); err != nil {
			return documentNote{}, err
		}
		return documentNote{Body: incomingBody, UpdatedAt: stamp}, nil
	}

	s.obsidianMu.Lock()
	defer s.obsidianMu.Unlock()

	diskPath, _, _, err := s.resolveExistingObsidianNote(ctx, vaultPath, doc)
	if err != nil {
		return documentNote{}, err
	}

	// Do not create a vault paper note for non-paper docs (e.g. EPUB books) unless
	// explicitly linked, and do not create an empty shell for blank notes.
	if diskPath == "" && (!isObsidianPaper(doc) || strings.TrimSpace(incomingBody) == "") {
		stamp := now()
		if _, err := s.Store.DB.ExecContext(ctx,
			"INSERT INTO document_notes VALUES(?,?,?) ON CONFLICT(document_id) DO UPDATE SET body=excluded.body,updated_at=excluded.updated_at",
			doc.ID, incomingBody, stamp,
		); err != nil {
			return documentNote{}, err
		}
		return documentNote{Body: incomingBody, UpdatedAt: stamp}, nil
	}

	synced, _, err := s.writeObsidianNoteLocked(ctx, vaultPath, doc, diskPath, incomingBody)
	return synced, err
}

// writeObsidianNoteLocked writes incomingBody to existingDiskPath (or creates a
// new paper note directory + figures/ + <source-id>.md), updates SQLite cache
// and document_note_links, and returns the persisted note and canonical path.
// Caller holds s.obsidianMu.
func (s *Server) writeObsidianNoteLocked(ctx context.Context, canonicalVault string, doc Document, existingDiskPath, incomingBody string) (documentNote, string, error) {
	var targetPath, sourceID, existingContent string
	if existingDiskPath != "" {
		resolved, ok := resolvePathWithinVault(canonicalVault, existingDiskPath)
		if !ok {
			return documentNote{}, "", errors.New("obsidian note path escapes vault")
		}
		targetPath = resolved
		sourceID = strings.TrimSuffix(filepath.Base(targetPath), filepath.Ext(targetPath))
		if raw, err := os.ReadFile(targetPath); err == nil {
			existingContent = string(raw)
		}
	} else {
		paperDir, genID, genPath := generateObsidianNoteTarget(canonicalVault, doc)
		if !checkNewPathWithinVault(canonicalVault, genPath) {
			return documentNote{}, "", errors.New("generated obsidian note path escapes vault")
		}
		if err := os.MkdirAll(filepath.Join(paperDir, "figures"), 0o755); err != nil {
			return documentNote{}, "", err
		}
		if _, ok := resolvePathWithinVault(canonicalVault, paperDir); !ok {
			return documentNote{}, "", errors.New("created obsidian note directory escapes vault")
		}
		targetPath = genPath
		sourceID = genID
	}

	content := composeObsidianMarkdown(doc, sourceID, existingContent, incomingBody)
	data := []byte(content)
	if err := atomicWriteFile(targetPath, data); err != nil {
		return documentNote{}, "", err
	}
	canonicalTarget, ok := resolvePathWithinVault(canonicalVault, targetPath)
	if !ok {
		return documentNote{}, "", errors.New("written obsidian note path escapes vault")
	}
	info, err := os.Stat(canonicalTarget)
	if err != nil {
		return documentNote{}, "", err
	}
	mtime := info.ModTime().UnixNano()
	hash := sha256Hex(data)
	stamp := now()

	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return documentNote{}, "", err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx,
		"INSERT INTO document_notes VALUES(?,?,?) ON CONFLICT(document_id) DO UPDATE SET body=excluded.body,updated_at=excluded.updated_at",
		doc.ID, content, stamp,
	); err != nil {
		return documentNote{}, "", err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO document_note_links(document_id,vault_path,file_path,file_mtime,file_sha256,updated_at)
		VALUES(?,?,?,?,?,?)
		ON CONFLICT(document_id) DO UPDATE SET
			vault_path=excluded.vault_path,
			file_path=excluded.file_path,
			file_mtime=excluded.file_mtime,
			file_sha256=excluded.file_sha256,
			updated_at=excluded.updated_at`,
		doc.ID, canonicalVault, canonicalTarget, mtime, hash, stamp,
	); err != nil {
		return documentNote{}, "", err
	}
	if err := tx.Commit(); err != nil {
		return documentNote{}, "", err
	}
	return documentNote{Body: content, UpdatedAt: stamp}, canonicalTarget, nil
}

// --- HTTP Handlers: note-link & note-assets ---

type documentNoteLinkResponse struct {
	Linked       bool   `json:"linked"`
	VaultPath    string `json:"vaultPath"`
	FilePath     string `json:"filePath"`
	RelativePath string `json:"relativePath"`
	WorkspaceID  string `json:"workspaceId"`
}

func (s *Server) documentNoteLink(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	docID := r.PathValue("id")
	doc, err := s.Store.Document(docID)
	if err != nil || doc.DeletedAt != "" {
		fail(w, 404, "文档不存在")
		return
	}
	workspaceID, vaultPath, _ := s.ensureObsidianWorkspace(ctx)
	if vaultPath == "" {
		respond(w, 200, documentNoteLinkResponse{Linked: false})
		return
	}

	s.obsidianMu.Lock()
	defer s.obsidianMu.Unlock()

	diskPath, storedLink, hasLink, err := s.resolveExistingObsidianNote(ctx, vaultPath, doc)
	if err != nil {
		s.diagnosticEvent(slog.LevelError, "obsidian.note.link_lookup_failed", "requestId", requestID(ctx), "documentId", docID, "errorCode", "storage")
		fail(w, 500, "无法读取笔记关联状态")
		return
	}
	if diskPath == "" {
		respond(w, 200, documentNoteLinkResponse{
			Linked:      false,
			VaultPath:   vaultPath,
			WorkspaceID: workspaceID,
		})
		return
	}

	// Remember newly discovered links without modifying the existing .md file.
	if !hasLink || storedLink.VaultPath != vaultPath || storedLink.FilePath != diskPath {
		if info, statErr := os.Stat(diskPath); statErr == nil {
			if raw, readErr := os.ReadFile(diskPath); readErr == nil {
				_ = s.Store.saveDocumentNoteLink(ctx, documentNoteLink{
					DocumentID: docID,
					VaultPath:  vaultPath,
					FilePath:   diskPath,
					FileMtime:  info.ModTime().UnixNano(),
					FileSHA256: sha256Hex(raw),
					UpdatedAt:  now(),
				})
			}
		}
	}

	rel, err := filepath.Rel(vaultPath, diskPath)
	if err != nil || !filepath.IsLocal(rel) {
		respond(w, 200, documentNoteLinkResponse{
			Linked:      false,
			VaultPath:   vaultPath,
			WorkspaceID: workspaceID,
		})
		return
	}
	respond(w, 200, documentNoteLinkResponse{
		Linked:       true,
		VaultPath:    vaultPath,
		FilePath:     diskPath,
		RelativePath: filepath.ToSlash(rel),
		WorkspaceID:  workspaceID,
	})
}

func (s *Server) createOrBindDocumentNoteLink(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	docID := r.PathValue("id")
	doc, err := s.Store.Document(docID)
	if err != nil || doc.DeletedAt != "" {
		fail(w, 404, "文档不存在")
		return
	}
	var req struct {
		Create   bool   `json:"create"`
		FilePath string `json:"filePath"`
	}
	if !decode(w, r, &req) {
		return
	}
	req.FilePath = strings.TrimSpace(req.FilePath)
	if !req.Create && req.FilePath == "" {
		fail(w, 400, "请指定 create 或 filePath")
		return
	}

	workspaceID, vaultPath, _ := s.ensureObsidianWorkspace(ctx)
	if vaultPath == "" {
		fail(w, 409, "未配置有效的 Obsidian Vault")
		return
	}

	s.obsidianMu.Lock()
	defer s.obsidianMu.Unlock()

	if req.FilePath != "" {
		if strings.ContainsRune(req.FilePath, '\x00') {
			fail(w, 400, "无效的笔记路径")
			return
		}
		candidate := req.FilePath
		if !filepath.IsAbs(candidate) {
			candidate = filepath.Join(vaultPath, filepath.FromSlash(candidate))
		}
		if !strings.EqualFold(filepath.Ext(candidate), ".md") {
			fail(w, 400, "仅支持关联 .md 文件")
			return
		}
		if _, lstatErr := os.Lstat(candidate); errors.Is(lstatErr, os.ErrNotExist) {
			fail(w, 404, "目标笔记文件不存在")
			return
		}
		resolved, ok := resolvePathWithinVault(vaultPath, candidate)
		if !ok {
			s.diagnosticEvent(slog.LevelWarn, "obsidian.note_link.rejected", "requestId", requestID(ctx), "documentId", docID, "reasonCode", "outside_vault")
			fail(w, 403, "笔记路径必须位于 Obsidian Vault 目录内")
			return
		}
		if !strings.EqualFold(filepath.Ext(resolved), ".md") {
			fail(w, 400, "仅支持关联 .md 文件")
			return
		}
		info, statErr := os.Stat(resolved)
		if statErr != nil || !info.Mode().IsRegular() {
			fail(w, 404, "目标笔记文件不存在")
			return
		}
		raw, readErr := os.ReadFile(resolved)
		if readErr != nil {
			fail(w, 500, "无法读取目标笔记文件")
			return
		}
		stamp := now()
		tx, txErr := s.Store.DB.BeginTx(ctx, nil)
		if txErr != nil {
			fail(w, 500, "无法保存笔记关联")
			return
		}
		defer tx.Rollback()
		if _, err := tx.ExecContext(ctx,
			"INSERT INTO document_notes VALUES(?,?,?) ON CONFLICT(document_id) DO UPDATE SET body=excluded.body,updated_at=excluded.updated_at",
			docID, string(raw), stamp,
		); err != nil {
			fail(w, 500, "无法保存笔记缓存")
			return
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO document_note_links(document_id,vault_path,file_path,file_mtime,file_sha256,updated_at)
			VALUES(?,?,?,?,?,?)
			ON CONFLICT(document_id) DO UPDATE SET
				vault_path=excluded.vault_path,
				file_path=excluded.file_path,
				file_mtime=excluded.file_mtime,
				file_sha256=excluded.file_sha256,
				updated_at=excluded.updated_at`,
			docID, vaultPath, resolved, info.ModTime().UnixNano(), sha256Hex(raw), stamp,
		); err != nil {
			fail(w, 500, "无法保存笔记关联")
			return
		}
		if err := tx.Commit(); err != nil {
			fail(w, 500, "无法保存笔记关联")
			return
		}
		rel, _ := filepath.Rel(vaultPath, resolved)
		respond(w, 200, documentNoteLinkResponse{
			Linked:       true,
			VaultPath:    vaultPath,
			FilePath:     resolved,
			RelativePath: filepath.ToSlash(rel),
			WorkspaceID:  workspaceID,
		})
		return
	}

	// req.Create == true: return existing match/link if present; else create for papers.
	existingPath, _, _, err := s.resolveExistingObsidianNote(ctx, vaultPath, doc)
	if err != nil {
		fail(w, 500, "无法检查已有笔记")
		return
	}
	if existingPath != "" {
		if info, statErr := os.Stat(existingPath); statErr == nil {
			if raw, readErr := os.ReadFile(existingPath); readErr == nil {
				_ = s.Store.saveDocumentNoteLink(ctx, documentNoteLink{
					DocumentID: docID,
					VaultPath:  vaultPath,
					FilePath:   existingPath,
					FileMtime:  info.ModTime().UnixNano(),
					FileSHA256: sha256Hex(raw),
					UpdatedAt:  now(),
				})
			}
		}
		rel, _ := filepath.Rel(vaultPath, existingPath)
		respond(w, 200, documentNoteLinkResponse{
			Linked:       true,
			VaultPath:    vaultPath,
			FilePath:     existingPath,
			RelativePath: filepath.ToSlash(rel),
			WorkspaceID:  workspaceID,
		})
		return
	}
	if !isObsidianPaper(doc) {
		fail(w, 400, "仅论文文档支持自动创建 Obsidian 论文笔记")
		return
	}
	dbNote, err := s.Store.readDocumentNote(ctx, docID)
	if err != nil {
		fail(w, 500, "无法读取已有笔记")
		return
	}
	_, createdPath, err := s.writeObsidianNoteLocked(ctx, vaultPath, doc, "", dbNote.Body)
	if err != nil {
		s.diagnosticEvent(slog.LevelError, "obsidian.note.create_failed", "requestId", requestID(ctx), "documentId", docID, "errorCode", "filesystem")
		fail(w, 500, "无法创建 Obsidian 笔记文件")
		return
	}
	rel, _ := filepath.Rel(vaultPath, createdPath)
	respond(w, 200, documentNoteLinkResponse{
		Linked:       true,
		VaultPath:    vaultPath,
		FilePath:     createdPath,
		RelativePath: filepath.ToSlash(rel),
		WorkspaceID:  workspaceID,
	})
}

func noteAssetContentType(path string) (string, bool) {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".png":
		return "image/png", true
	case ".jpg", ".jpeg":
		return "image/jpeg", true
	case ".webp":
		return "image/webp", true
	case ".gif":
		return "image/gif", true
	case ".svg":
		return "image/svg+xml", true
	case ".pdf":
		return "application/pdf", true
	default:
		return "", false
	}
}

func validateRelativeNoteAssetPath(raw string) (string, int, string) {
	if strings.TrimSpace(raw) == "" {
		return "", 400, "缺少资源路径"
	}
	if strings.ContainsRune(raw, '\x00') || !utf8.ValidString(raw) {
		return "", 400, "无效资源路径"
	}
	if filepath.IsAbs(raw) || strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, `\`) {
		return "", 403, "不允许访问绝对路径"
	}
	normalized := strings.ReplaceAll(raw, `\`, "/")
	for _, seg := range strings.Split(normalized, "/") {
		if seg == ".." {
			return "", 403, "不允许路径穿越"
		}
	}
	cleaned := filepath.Clean(filepath.FromSlash(normalized))
	if !filepath.IsLocal(cleaned) || cleaned == "." {
		return "", 403, "不允许越界资源路径"
	}
	if _, ok := noteAssetContentType(cleaned); !ok {
		return "", 403, "不支持的资源文件类型"
	}
	return cleaned, 200, ""
}

func (s *Server) documentNoteAsset(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	docID := r.PathValue("id")
	doc, err := s.Store.Document(docID)
	if err != nil || doc.DeletedAt != "" {
		fail(w, 404, "文档不存在")
		return
	}
	cleanRel, status, msg := validateRelativeNoteAssetPath(r.URL.Query().Get("path"))
	if status != 200 {
		s.diagnosticEvent(slog.LevelWarn, "obsidian.note_asset.rejected", "requestId", requestID(ctx), "documentId", docID, "reasonCode", "invalid_path")
		fail(w, status, msg)
		return
	}
	vaultPath := resolveObsidianVault()
	if vaultPath == "" {
		fail(w, 404, "未配置 Obsidian Vault")
		return
	}

	// Build candidate paths: note directory first, then vault root.
	var candidates []string
	s.obsidianMu.Lock()
	notePath, _, _, _ := s.resolveExistingObsidianNote(ctx, vaultPath, doc)
	s.obsidianMu.Unlock()
	if notePath != "" {
		candidates = append(candidates, filepath.Join(filepath.Dir(notePath), cleanRel))
	}
	candidates = append(candidates, filepath.Join(vaultPath, cleanRel))

	var resolvedTarget string
	for _, candidate := range candidates {
		if _, lstatErr := os.Lstat(candidate); lstatErr != nil {
			if errors.Is(lstatErr, os.ErrNotExist) {
				continue
			}
			s.diagnosticEvent(slog.LevelWarn, "obsidian.note_asset.rejected", "requestId", requestID(ctx), "documentId", docID, "reasonCode", "stat_failed")
			fail(w, 403, "无法访问资源路径")
			return
		}
		resolved, ok := resolvePathWithinVault(vaultPath, candidate)
		if !ok {
			s.diagnosticEvent(slog.LevelWarn, "obsidian.note_asset.rejected", "requestId", requestID(ctx), "documentId", docID, "reasonCode", "symlink_escape")
			fail(w, 403, "资源路径越出 Obsidian Vault 范围")
			return
		}
		resolvedTarget = resolved
		break
	}
	if resolvedTarget == "" {
		fail(w, 404, "笔记资源不存在")
		return
	}
	contentType, ok := noteAssetContentType(resolvedTarget)
	if !ok {
		s.diagnosticEvent(slog.LevelWarn, "obsidian.note_asset.rejected", "requestId", requestID(ctx), "documentId", docID, "reasonCode", "disallowed_extension")
		fail(w, 403, "不支持的资源文件类型")
		return
	}
	info, err := os.Stat(resolvedTarget)
	if err != nil || !info.Mode().IsRegular() {
		fail(w, 404, "笔记资源不存在")
		return
	}
	f, err := os.Open(resolvedTarget)
	if err != nil {
		fail(w, 500, "无法读取笔记资源")
		return
	}
	defer f.Close()

	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if strings.EqualFold(filepath.Ext(resolvedTarget), ".svg") {
		w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'")
	}
	http.ServeContent(w, r, filepath.Base(resolvedTarget), info.ModTime(), f)
}
