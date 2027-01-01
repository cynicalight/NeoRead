package neoread

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/mail"
	"os"
	"strings"
	"unicode"
	"unicode/utf8"

	"rsc.io/pdf"
)

// Classification confirmation is independent of the transport safety bound.
const (
	maxImportBytes = 2 << 30 // Transport/download safety bound, not a paper classification limit.
	// Papers both longer and larger than this ask whether to import as a
	// book, translated by chapter.
	largePaperPages = 100
)

// A variable so tests can use small files.
var largePaperBytes int64 = 100 << 20

// largePaper reports whether a PDF needs confirmation before entering the
// papers library. Without a readable page count, size alone decides.
func largePaper(pages int, size int64) bool {
	if pages <= 0 {
		return size > largePaperBytes
	}
	return pages > largePaperPages && size > largePaperBytes
}

func validLibrary(library string) bool { return library == "books" || library == "papers" }

func validImportFolder(folder string) bool {
	if utf8.RuneCountInString(folder) > 40 || strings.ContainsFunc(folder, unicode.IsControl) {
		return false
	}
	for _, part := range strings.Split(folder, "/") {
		if part == "" || part != strings.TrimSpace(part) {
			return false
		}
	}
	return true
}

type categoryReader interface {
	QueryRow(query string, args ...any) *sql.Row
}

func importCategoryTags(db categoryReader, library, folder, smartID string) ([]string, error) {
	if smartID != "" && library != "papers" ||
		folder != "" && (!validImportFolder(folder) || smartID != "") {
		return nil, errors.New("目标分类无效")
	}
	if smartID == "" {
		return []string{}, nil
	}
	var raw string
	if err := db.QueryRow("SELECT value FROM settings WHERE key='preferences:library'").Scan(&raw); err != nil {
		return nil, errors.New("无法读取智能标签分类，请重新选择")
	}
	var prefs struct {
		Papers struct {
			SmartCategories []struct {
				ID   string          `json:"id"`
				Tags json.RawMessage `json:"tags"`
			} `json:"smartCategories"`
		} `json:"papers"`
	}
	if json.Unmarshal([]byte(raw), &prefs) == nil {
		for _, category := range prefs.Papers.SmartCategories {
			if category.ID != smartID {
				continue
			}
			tags, err := normalizeTags(category.Tags)
			if err != nil || len(tags) == 0 {
				return nil, errors.New("智能标签分类的标签无效，请重新设置")
			}
			return tags, nil
		}
	}
	return nil, errors.New("智能标签分类已不存在，请重新选择")
}

// pdfPageCount reads the page tree without rendering. Malformed or unsupported
// encrypted files report an error instead of a guess.
func pdfPageCount(path string) (pages int, err error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return 0, err
	}
	defer func() {
		// The parser panics on some malformed objects.
		if recover() != nil {
			pages, err = 0, errors.New("malformed PDF")
		}
	}()
	r, err := pdf.NewReader(f, info.Size())
	if err != nil {
		return 0, err
	}
	pages = r.NumPage()
	if pages < 1 {
		return 0, errors.New("PDF has no pages")
	}
	return pages, nil
}

// paperLimit restricts the paper library to PDFs; size/page thresholds ask for confirmation.
func paperLimit(kind string, size int64, path string) string {
	if kind != "pdf" {
		return "论文库只支持 PDF"
	}

	return ""
}

// "guide" records the finished onboarding and the last release notes shown.
// "fonts" caches installed font family names read by the renderer, so the
// font pickers need not query the system again after a restart.
var preferenceKeys = map[string]bool{"library": true, "guide": true, "shortcuts": true, "fonts": true, "chat-prompts": true, "footnote-templates": true}

func (s *Server) preferences(w http.ResponseWriter, r *http.Request) {
	key := r.PathValue("key")
	if !preferenceKeys[key] {
		fail(w, 404, "未知偏好")
		return
	}
	var value string
	err := s.Store.DB.QueryRow("SELECT value FROM settings WHERE key=?", "preferences:"+key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		value = "{}"
	} else if err != nil {
		fail(w, 500, "无法读取偏好")
		return
	}
	if key == "library" {
		w.Header().Set(libraryRevisionHeader, libraryRevision(value))
	}
	respond(w, 200, json.RawMessage(value))
}
func (s *Server) savePreferences(w http.ResponseWriter, r *http.Request) {
	key := r.PathValue("key")
	if !preferenceKeys[key] {
		fail(w, 404, "未知偏好")
		return
	}
	var v map[string]any
	if !decode(w, r, &v) {
		return
	}
	if key == "library" {
		if raw, exists := v["crossrefEmail"]; exists {
			email, ok := raw.(string)
			email = strings.TrimSpace(email)
			if !ok || len(email) > 254 {
				fail(w, 400, "请填写有效的 Crossref 联系邮箱")
				return
			}
			if email != "" {
				address, err := mail.ParseAddress(email)
				if err != nil || address.Address != email {
					fail(w, 400, "请填写有效的 Crossref 联系邮箱")
					return
				}
			}
			v["crossrefEmail"] = email
		}
	}
	limit := 64 << 10
	if key == "chat-prompts" {
		if msg := validChatPromptPreferences(v); msg != "" {
			fail(w, 400, msg)
			return
		}
		limit = 1 << 20
	}
	if key == "fonts" {
		if msg := validFontPreferences(v); msg != "" {
			fail(w, 400, msg)
			return
		}
		limit = 512 << 10
	}
	b, _ := json.Marshal(v)
	if len(b) > limit {
		fail(w, 400, "偏好内容过大")
		return
	}
	if key == "library" {
		s.saveLibraryPreferences(w, r, b)
		return
	}
	if _, err := s.Store.DB.Exec("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", "preferences:"+key, string(b)); err != nil {
		fail(w, 500, "偏好保存失败")
		return
	}
	respond(w, 200, json.RawMessage(b))
}

func validFontPreferences(v map[string]any) string {
	raw, exists := v["families"]
	if !exists {
		return ""
	}
	families, ok := raw.([]any)
	if !ok || len(families) > 10000 {
		return "字体列表格式无效"
	}
	for _, family := range families {
		name, ok := family.(string)
		if !ok || name == "" || len(name) > 256 {
			return "字体列表格式无效"
		}
	}
	return ""
}

// changeLabels renames (to != "") or removes a tag or folder on every document
// in a library, including the trash, in one transaction. Folders nest by "/",
// so subfolders follow; tags are flat.
// errInvalidTag is a rename that would produce an invalid tag on some document.
type errInvalidTag struct{ error }

var errTagMembershipChanged = errors.New("使用这个标签的论文有变化，请核对列表后再确认")
var errPaperTagCollision = errors.New("已经有这个标签了，请换个名字")
var errFolderCollision = errors.New("目标位置已有同名分类")
var errFolderPreferencesTooLarge = errors.New("偏好内容过大")

// tagSuffix reports whether tag is name or nested under it, and the remainder.
func tagSuffix(tag, name string) (string, bool) {
	if strings.EqualFold(tag, name) {
		return "", true
	}
	if len(tag) > len(name) && tag[len(name)] == '/' && strings.EqualFold(tag[:len(name)], name) {
		return tag[len(name):], true
	}
	return "", false
}

// Read the rules inside the document transaction. An older client may send a
// stale papers snapshot, or none at all. Preserve fields this version doesn't know.
func renamedSmartCategories(tx *sql.Tx, fromKey, toKey, to string) (json.RawMessage, error) {
	var raw sql.NullString
	err := tx.QueryRow(`SELECT json_extract(value,'$.papers.smartCategories') FROM settings WHERE key='preferences:library'`).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil || !raw.Valid {
		return nil, err
	}
	var rules []map[string]json.RawMessage
	if err := json.Unmarshal([]byte(raw.String), &rules); err != nil {
		return nil, err
	}
	changed := false
	for _, rule := range rules {
		if rule["tags"] == nil {
			continue
		}
		var tags []string
		if err := json.Unmarshal(rule["tags"], &tags); err != nil {
			return nil, err
		}
		next := tags[:0]
		matched, replaced := false, false
		for _, tag := range tags {
			key := strings.ToLower(tag)
			if key != fromKey && key != toKey {
				next = append(next, tag)
				continue
			}
			matched = matched || key == fromKey
			if !replaced {
				next = append(next, to)
				replaced = true
			}
		}
		if matched {
			rule["tags"], _ = json.Marshal(next)
			changed = true
		}
	}
	if !changed {
		return nil, nil
	}
	return json.Marshal(rules)
}

func (s *Store) changeLabels(library, column, from, to string, preferences json.RawMessage, expected map[string]string, revision *string) (int, error) {
	nested := column == "folders"
	paperTag := library == "papers" && !nested
	// Paper tags match by the key normalizeTags de-duplicates with.
	fromKey, toKey := strings.ToLower(from), strings.ToLower(to)
	// A confirmed paper tag change keeps other labels verbatim and never merges tags.
	confirmed := expected != nil
	tx, err := s.DB.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	rows, err := tx.Query("SELECT id,created_at,"+column+" FROM documents WHERE library=?", library)
	if err != nil {
		return 0, err
	}
	type change struct{ id, createdAt, tags string }
	changes := []change{}
	for rows.Next() {
		var id, createdAt, raw string
		var tags []string
		if err = rows.Scan(&id, &createdAt, &raw); err != nil || json.Unmarshal([]byte(raw), &tags) != nil {
			rows.Close()
			return 0, errors.New("标签数据损坏")
		}
		next, hit := []string{}, false
		for _, tag := range tags {
			if paperTag {
				key := strings.ToLower(tag)
				if confirmed && to != "" && key == toKey && toKey != fromKey {
					rows.Close()
					return 0, errPaperTagCollision
				}
				if key == fromKey {
					if to != "" && !hit {
						next = append(next, to)
					}
					hit = true
					continue
				}
				next = append(next, tag)
				continue
			}
			// Folders inside from are moving; any other tag at to is a collision.
			if _, moving := tagSuffix(tag, from); preferences != nil && to != "" && !moving {
				if _, occupied := tagSuffix(tag, to); occupied {
					rows.Close()
					return 0, errFolderCollision
				}
			}
			if rest, ok := tagSuffix(tag, from); ok && (nested || rest == "") {
				hit = true
				if to == "" {
					continue
				}
				tag = to + rest
			}
			next = append(next, tag)
		}
		if !hit {
			continue
		}
		b, _ := json.Marshal(next)
		if !confirmed && !(paperTag && to == "") {
			normalized, e := normalizeTags(b)
			if e != nil {
				rows.Close()
				return 0, errInvalidTag{e}
			}
			b, _ = json.Marshal(normalized)
		}
		changes = append(changes, change{id, createdAt, string(b)})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	if confirmed {
		if len(expected) != len(changes) {
			return 0, errTagMembershipChanged
		}
		for _, c := range changes {
			createdAt, ok := expected[c.id]
			if !ok || (createdAt != "" && createdAt != c.createdAt) {
				return 0, errTagMembershipChanged
			}
		}
	}
	for _, c := range changes {
		if _, err = tx.Exec("UPDATE documents SET "+column+"=? WHERE id=?", c.tags, c.id); err != nil {
			return 0, err
		}
	}
	path := "$." + library
	if paperTag && to != "" {
		path = "$.papers.smartCategories"
		preferences, err = renamedSmartCategories(tx, fromKey, toKey, to)
		if err != nil {
			return 0, err
		}
	}
	if preferences != nil {
		var value string
		err = tx.QueryRow(`SELECT json_set(COALESCE((SELECT value FROM settings WHERE key='preferences:library'),'{}'),?,json(?))`, path, string(preferences)).Scan(&value)
		if err != nil {
			return 0, err
		}
		if len(value) > 64<<10 {
			return 0, errFolderPreferencesTooLarge
		}
		if err = saveLibrarySnapshot(tx, value, *revision); err != nil {
			return 0, err
		}
		*revision = libraryRevision(value)
	}
	return len(changes), tx.Commit()
}

// changeLibraryLabels serves the tag and folder rename/remove endpoints.
func (s *Server) changeLibraryLabels(column string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) { s.changeLibraryLabel(w, r, column) }
}

func (s *Server) changeLibraryLabel(w http.ResponseWriter, r *http.Request, column string) {
	library := r.PathValue("library")
	if !validLibrary(library) {
		fail(w, 404, "未知书库")
		return
	}
	var v struct {
		From                string          `json:"from"`
		To                  *string         `json:"to"`
		Preferences         json.RawMessage `json:"preferences"`
		ExpectedDocumentIDs []string        `json:"expectedDocumentIds"`
		ExpectedDocuments   json.RawMessage `json:"expectedDocuments"`
	}
	if !decode(w, r, &v) {
		return
	}
	from := strings.TrimSpace(v.From)
	to := ""
	if v.To != nil {
		b, _ := json.Marshal([]string{*v.To})
		names, err := normalizeTags(b)
		if err != nil {
			fail(w, 400, err.Error())
			return
		}
		to = names[0]
	}
	if from == "" {
		fail(w, 400, "请指定名称")
		return
	}
	var expected map[string]string
	if v.ExpectedDocuments != nil {
		// Explicit null, incomplete identities and mixed formats must never
		// fall back to an ID-only or unconfirmed change.
		var documents []struct {
			ID        string `json:"id"`
			CreatedAt string `json:"createdAt"`
		}
		if v.ExpectedDocumentIDs != nil || json.Unmarshal(v.ExpectedDocuments, &documents) != nil || len(documents) == 0 {
			fail(w, 400, "无效的论文名单")
			return
		}
		expected = make(map[string]string, len(documents))
		for _, doc := range documents {
			if doc.ID == "" || doc.CreatedAt == "" || expected[doc.ID] != "" {
				fail(w, 400, "无效的论文名单")
				return
			}
			expected[doc.ID] = doc.CreatedAt
		}
	} else if v.ExpectedDocumentIDs != nil {
		// Only legacy confirmations may omit creation times.
		expected = make(map[string]string, len(v.ExpectedDocumentIDs))
		for _, id := range v.ExpectedDocumentIDs {
			expected[id] = ""
		}
	}
	if expected != nil && (library != "papers" || column != "tags") {
		fail(w, 400, "无效的论文名单")
		return
	}
	// A move may only change case, but never nest a folder inside itself; an empty to deletes.
	_, recursive := tagSuffix(to, from)
	recursive = recursive && !strings.EqualFold(to, from)
	if v.Preferences != nil && column == "folders" && (recursive || !validImportFolder(from) || (to != "" && !validImportFolder(to)) || v.Preferences[0] != '{') {
		fail(w, 400, "无效的分类移动")
		return
	}
	// Validate the legacy request shape, but never persist its client-side snapshot.
	if v.Preferences != nil && column == "tags" && (expected == nil || to == "" || v.Preferences[0] != '{') {
		fail(w, 400, "无效的论文标签改名")
		return
	}
	var revision string
	if column == "folders" && v.Preferences != nil {
		revision = r.Header.Get(libraryRevisionHeader)
	}
	count, err := s.Store.changeLabels(library, column, from, to, v.Preferences, expected, &revision)
	if errors.Is(err, errFolderCollision) || errors.Is(err, errLibraryPreferencesChanged) {
		fail(w, 409, err.Error())
		return
	}
	if errors.Is(err, errFolderPreferencesTooLarge) {
		fail(w, 400, err.Error())
		return
	}
	if errors.Is(err, errTagMembershipChanged) || errors.Is(err, errPaperTagCollision) {
		fail(w, 409, err.Error())
		return
	}
	var invalid errInvalidTag
	if errors.As(err, &invalid) {
		fail(w, 400, "改名后的名称须为 1–40 个字符（分类含上级分类）")
		return
	}
	if err != nil {
		fail(w, 500, "保存失败")
		return
	}
	if column == "folders" && v.Preferences != nil {
		w.Header().Set(libraryRevisionHeader, revision)
	}
	respond(w, 200, map[string]int{"changed": count})
}
