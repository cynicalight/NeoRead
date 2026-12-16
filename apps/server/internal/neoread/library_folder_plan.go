package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"
)

const (
	maxFolderPlanCreates     = 20
	maxFolderPlanAssignments = 50
)

type libraryFolderSummary struct {
	Path          string `json:"path"`
	DocumentCount int    `json:"documentCount"`
}

type libraryFolderAssignment struct {
	DocumentID string `json:"documentId"`
	To         string `json:"to"`
	From       string `json:"from,omitempty"`
}

type libraryFolderPlanInput struct {
	Library     string                    `json:"library"`
	Create      []string                  `json:"create"`
	Assignments []libraryFolderAssignment `json:"assignments"`
}

type libraryFolderPlanAssignment struct {
	libraryFolderAssignment
	Title  string   `json:"title"`
	Before []string `json:"before"`
}

type libraryFolderPlan struct {
	Library          string                        `json:"library"`
	Create           []string                      `json:"create"`
	Assignments      []libraryFolderPlanAssignment `json:"assignments"`
	DeleteFolders    []libraryFolderSummary        `json:"deleteFolders,omitempty"`
	TrashPapers      []libraryPaperDeletion        `json:"trashPapers,omitempty"`
	DeletionSnapshot string                        `json:"deletionSnapshot,omitempty"`
	AppliedAt        string                        `json:"appliedAt,omitempty"`
}

type libraryFolderEntry struct {
	libraryFolderSummary
	lastDocument int
}

type libraryFolderCatalog struct {
	prefs   []string
	entries []libraryFolderEntry
	byKey   map[string]int
}

// Use the same Unicode equivalence as strings.EqualFold for catalog lookups.
func libraryFolderKey(path string) string {
	return strings.Map(func(r rune) rune {
		key := r
		for next := unicode.SimpleFold(r); next != r; next = unicode.SimpleFold(next) {
			key = min(key, next)
		}
		return key
	}, path)
}

func (c *libraryFolderCatalog) path(path string) string {
	if i, ok := c.byKey[libraryFolderKey(path)]; ok {
		return c.entries[i].Path
	}
	return ""
}

// Add each ancestor, giving saved preferences and the first observed parent
// priority for spelling. A document contributes once to each distinct ancestor.
func (c *libraryFolderCatalog) add(path string, document int) string {
	canonical := ""
	for start := 0; ; {
		end := len(path)
		if sep := strings.IndexByte(path[start:], '/'); sep >= 0 {
			end = start + sep
		}
		key := libraryFolderKey(path[:end])
		i, found := c.byKey[key]
		if !found {
			if start != 0 {
				canonical += "/" + path[start:end]
			} else {
				canonical = path[:end]
			}
			i = len(c.entries)
			c.byKey[key] = i
			c.entries = append(c.entries, libraryFolderEntry{libraryFolderSummary: libraryFolderSummary{Path: canonical}})
		}
		entry := &c.entries[i]
		canonical = entry.Path
		if document != 0 && entry.lastDocument != document {
			entry.lastDocument = document
			entry.DocumentCount++
		}
		if end == len(path) {
			return canonical
		}
		start = end + 1
	}
}

func readLibraryFolderCatalog(ctx context.Context, tx *sql.Tx, library string, scope []string, count bool) (libraryFolderCatalog, error) {
	c := libraryFolderCatalog{byKey: make(map[string]int)}
	path := "$." + library
	var rootType, libraryType string
	var raw sql.NullString
	err := tx.QueryRowContext(ctx, `SELECT json_type(value),coalesce(json_type(value,?1),''),json_extract(value,?1||'.categories')
		FROM settings WHERE key='preferences:library'`, path).Scan(&rootType, &libraryType, &raw)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return c, err
	}
	if err == nil && (rootType != "object" || libraryType != "" && libraryType != "object") {
		return c, errors.New("invalid saved library preferences")
	}
	if raw.Valid {
		if err := json.Unmarshal([]byte(raw.String), &c.prefs); err != nil {
			return c, err
		}
		for _, folder := range c.prefs {
			if validImportFolder(folder) {
				c.add(folder, 0)
			}
		}
	}

	query := `SELECT folders FROM documents WHERE library=? AND deleted_at='' AND folders<>'[]'`
	args := []any{library}
	if len(scope) != 0 {
		ids, err := json.Marshal(scope)
		if err != nil {
			return c, err
		}
		query += ` AND id IN (SELECT value FROM json_each(?))`
		args = append(args, string(ids))
	}
	rows, err := tx.QueryContext(ctx, query+` ORDER BY rowid`, args...)
	if err != nil {
		return c, err
	}
	defer rows.Close()
	document := 0
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			return c, err
		}
		var folders []string
		if err := json.Unmarshal(raw, &folders); err != nil {
			return c, err
		}
		if count {
			document++
		}
		for _, folder := range folders {
			if validImportFolder(folder) {
				c.add(folder, document)
			}
		}
	}
	return c, rows.Err()
}

func (s *Store) listLibraryFolders(ctx context.Context, library string, scope []string) ([]libraryFolderSummary, error) {
	if !validLibrary(library) {
		return nil, invalidLibraryArgs("invalid_library", "请选择图书库或论文库。")
	}
	readFailed := libraryFailure("read_folders", "folder_catalog_read_failed", "无法读取书库文件夹。")
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, readFailed
	}
	defer tx.Rollback()
	catalog, err := readLibraryFolderCatalog(ctx, tx, library, scope, true)
	if err != nil {
		return nil, readFailed
	}
	out := []libraryFolderSummary{}
	if len(scope) == 0 {
		out = make([]libraryFolderSummary, 0, len(catalog.entries))
	}
	for _, entry := range catalog.entries {
		// Use saved spelling for visible paths, but do not expose unselected
		// folders, including saved empty folders.
		if len(scope) == 0 || entry.DocumentCount != 0 {
			out = append(out, entry.libraryFolderSummary)
		}
	}
	return out, nil
}

func validFolderPlanPath(path string) bool {
	if !validImportFolder(path) || strings.ContainsRune(path, '\\') {
		return false
	}
	for part := range strings.SplitSeq(path, "/") {
		if part == "." || part == ".." {
			return false
		}
	}
	return true
}

func libraryFolderParent(path string) string {
	if i := strings.LastIndexByte(path, '/'); i >= 0 {
		return path[:i]
	}
	return ""
}

func readLibraryFolderMemberships(ctx context.Context, tx *sql.Tx, library, id string) (string, []string, error) {
	var title string
	var raw []byte
	if err := tx.QueryRowContext(ctx, `SELECT title,folders FROM documents WHERE id=? AND library=? AND deleted_at=''`, id, library).Scan(&title, &raw); err != nil {
		return "", nil, err
	}
	var folders []string
	if err := json.Unmarshal(raw, &folders); err != nil {
		return "", nil, err
	}
	if folders == nil {
		folders = []string{}
	}
	return title, folders, nil
}

func libraryFolderMembershipIndex(folders []string, path string) int {
	return slices.IndexFunc(folders, func(folder string) bool { return strings.EqualFold(folder, path) })
}

func (s *Store) planLibraryFolders(ctx context.Context, in libraryFolderPlanInput, scope []string) (*libraryFolderPlan, error) {
	if !validLibrary(in.Library) {
		return nil, invalidLibraryArgs("invalid_library", "请选择图书库或论文库。")
	}
	if len(in.Create) > maxFolderPlanCreates || len(in.Assignments) > maxFolderPlanAssignments {
		return nil, invalidLibraryArgs("folder_plan_too_large", "一次最多新建 20 个文件夹、归类 50 份文档。")
	}
	for _, path := range in.Create {
		if !validFolderPlanPath(path) {
			return nil, invalidLibraryArgs("invalid_folder_path", "文件夹路径无效，请用斜杠分隔各级名称，总长不超过 40 个字符。")
		}
	}
	seen := make(map[string]bool, len(in.Assignments))
	for _, a := range in.Assignments {
		if a.DocumentID == "" || !validFolderPlanPath(a.To) || a.From != "" && !validFolderPlanPath(a.From) {
			return nil, invalidLibraryArgs("invalid_folder_assignment", "请提供准确的文档 ID 和有效的文件夹路径。")
		}
		if seen[a.DocumentID] {
			return nil, invalidLibraryArgs("duplicate_folder_assignment", "同一份文档只能归类一次。")
		}
		seen[a.DocumentID] = true
		if len(scope) != 0 && !slices.Contains(scope, a.DocumentID) {
			return nil, libraryDocumentNotFound()
		}
	}

	readFailed := libraryFailure("read_folders", "folder_catalog_read_failed", "无法读取书库文件夹。")
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, readFailed
	}
	defer tx.Rollback()
	catalog, err := readLibraryFolderCatalog(ctx, tx, in.Library, nil, false)
	if err != nil {
		return nil, readFailed
	}
	plan := &libraryFolderPlan{Library: in.Library, Create: []string{}, Assignments: []libraryFolderPlanAssignment{}}
	// Resolve parents first, regardless of the order of the requested creates.
	pending := slices.Clone(in.Create)
	slices.SortStableFunc(pending, func(a, b string) int { return strings.Count(a, "/") - strings.Count(b, "/") })
	for _, path := range pending {
		if catalog.path(path) != "" {
			continue
		}
		if parent := libraryFolderParent(path); parent != "" && catalog.path(parent) == "" {
			return nil, invalidLibraryArgs("folder_parent_not_found", "上级文件夹不存在，请把它也列入新建计划。")
		}
		plan.Create = append(plan.Create, catalog.add(path, 0))
	}
	for _, a := range in.Assignments {
		to := catalog.path(a.To)
		if to == "" {
			return nil, invalidLibraryArgs("folder_destination_not_found", "目标文件夹不存在，请先列出文件夹或将它列入新建计划。")
		}
		title, before, err := readLibraryFolderMemberships(ctx, tx, in.Library, a.DocumentID)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, libraryDocumentNotFound()
		}
		if err != nil {
			return nil, libraryFailure("resolve_document", "document_lookup_failed", "无法从书库读取文档资料。")
		}
		from := ""
		if a.From != "" {
			if libraryFolderMembershipIndex(before, a.From) < 0 {
				return nil, invalidLibraryArgs("folder_source_not_member", "文档不直接属于指定的来源文件夹。")
			}
			from = catalog.path(a.From)
		}
		atDestination := libraryFolderMembershipIndex(before, to) >= 0
		if strings.EqualFold(from, to) || from == "" && atDestination {
			continue
		}
		if from == "" && len(before) >= 30 {
			return nil, invalidLibraryArgs("folder_membership_limit", "每份文档最多可以归入 30 个文件夹。")
		}
		plan.Assignments = append(plan.Assignments, libraryFolderPlanAssignment{
			libraryFolderAssignment: libraryFolderAssignment{DocumentID: a.DocumentID, To: to, From: from}, Title: title, Before: before,
		})
	}
	if len(plan.Create)+len(plan.Assignments) == 0 {
		return nil, invalidLibraryArgs("folder_plan_no_changes", "没有需要新建的文件夹或调整的文档。")
	}
	return plan, nil
}

type libraryFolderPlanConflict string

func (e libraryFolderPlanConflict) Error() string { return string(e) }

func (s *Server) applyStoredLibraryFolderPlan(ctx context.Context, session, message string) (*libraryFolderPlan, bool, error) {
	// Serialize with trash, restore, and new document work until the batch is committed.
	s.importMu.Lock()
	defer s.importMu.Unlock()
	s.documentMu.Lock()
	var cleanup func()
	defer func() {
		s.documentMu.Unlock()
		if cleanup != nil {
			cleanup()
		}
	}()
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback()

	var raw []byte
	if err := tx.QueryRowContext(ctx, `SELECT json_extract(m.body,'$.workbenchFolderPlan')
		FROM messages m JOIN chat_sessions c ON c.id=? AND c.document_id IS NULL
		WHERE m.id=? AND m.document_id IS NULL AND json_extract(m.body,'$.sessionId')=c.id
		AND json_extract(m.body,'$.role')='assistant' AND json_type(m.body,'$.workbenchFolderPlan')='object'`, session, message).Scan(&raw); err != nil {
		return nil, false, err
	}
	var plan libraryFolderPlan
	if err := json.Unmarshal(raw, &plan); err != nil {
		return nil, false, err
	}
	folderDeletion, paperDeletion := len(plan.DeleteFolders) != 0, len(plan.TrashPapers) != 0
	folderChanges := len(plan.Create)+len(plan.Assignments) != 0
	if !validLibrary(plan.Library) || plan.Create == nil || plan.Assignments == nil ||
		len(plan.Create) > maxFolderPlanCreates || len(plan.Assignments) > maxFolderPlanAssignments ||
		len(plan.DeleteFolders) > maxFolderPlanDeletions || len(plan.TrashPapers) > maxLibraryPaperDeletions ||
		folderDeletion && (paperDeletion || folderChanges) || paperDeletion && (folderChanges || plan.Library != "papers") ||
		!folderDeletion && !paperDeletion && !folderChanges || folderDeletion != (plan.DeletionSnapshot != "") {
		return nil, false, errors.New("invalid saved library plan")
	}
	if plan.AppliedAt != "" {
		return &plan, true, nil
	}

	var afterCommit func()
	switch {
	case folderDeletion:
		err = applyLibraryFolderDeletions(ctx, tx, plan.Library, plan.DeleteFolders, plan.DeletionSnapshot)
	case paperDeletion:
		afterCommit, err = s.applyLibraryPaperDeletions(ctx, tx, plan.TrashPapers)
	default:
		err = applyLibraryFolderChanges(ctx, tx, &plan)
	}
	if err != nil {
		return nil, false, err
	}
	plan.AppliedAt = now()
	if _, err = tx.ExecContext(ctx, `UPDATE messages SET body=json_set(body,'$.workbenchFolderPlan.appliedAt',?) WHERE id=?`, plan.AppliedAt, message); err != nil {
		return nil, false, err
	}
	if err := tx.Commit(); err != nil {
		return nil, false, err
	}
	cleanup = afterCommit
	return &plan, false, nil
}

func applyLibraryFolderChanges(ctx context.Context, tx *sql.Tx, plan *libraryFolderPlan) error {
	catalog, err := readLibraryFolderCatalog(ctx, tx, plan.Library, nil, false)
	if err != nil {
		return err
	}
	for _, path := range plan.Create {
		if catalog.path(path) != "" {
			return libraryFolderPlanConflict("folder_already_exists")
		}
		if parent := libraryFolderParent(path); parent != "" && catalog.path(parent) != parent {
			return libraryFolderPlanConflict("folder_parent_changed")
		}
		catalog.add(path, 0)
	}
	for _, a := range plan.Assignments {
		if catalog.path(a.To) != a.To {
			return libraryFolderPlanConflict("folder_destination_changed")
		}
		_, current, err := readLibraryFolderMemberships(ctx, tx, plan.Library, a.DocumentID)
		if errors.Is(err, sql.ErrNoRows) {
			return libraryFolderPlanConflict("document_unavailable")
		}
		if err != nil {
			return err
		}
		if !slices.Equal(current, a.Before) {
			return libraryFolderPlanConflict("document_memberships_changed")
		}
		if a.From == "" {
			current = append(current, a.To)
		} else {
			atDestination := libraryFolderMembershipIndex(current, a.To) >= 0
			current = slices.DeleteFunc(current, func(path string) bool { return strings.EqualFold(path, a.From) })
			if !atDestination {
				current = append(current, a.To)
			}
		}
		folders, err := json.Marshal(current)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE documents SET folders=? WHERE id=?`, string(folders), a.DocumentID); err != nil {
			return err
		}
	}
	if len(plan.Create) != 0 {
		return saveLibraryFolderPlanCreates(ctx, tx, plan.Library, append(catalog.prefs, plan.Create...))
	}
	return nil
}

func saveLibraryFolderPlanCreates(ctx context.Context, tx *sql.Tx, library string, categories []string) error {
	folders, err := json.Marshal(categories)
	if err != nil {
		return err
	}
	var prefs string
	if err := tx.QueryRowContext(ctx, `SELECT json_set(coalesce((SELECT value FROM settings WHERE key='preferences:library'),'{}'),?,json(?))`,
		"$."+library+".categories", string(folders)).Scan(&prefs); err != nil {
		return err
	}
	if len(prefs) > 64<<10 {
		return errFolderPreferencesTooLarge
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO settings VALUES('preferences:library',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, prefs)
	return err
}

func (s *Server) applyLibraryFolderPlan(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	ctx := r.Context()
	session, message := r.PathValue("session"), r.PathValue("message")
	var conflicting libraryFolderPlanConflict
	var plan *libraryFolderPlan
	var replayed bool
	var err error
	var extra [1]byte
	_, bodyErr := io.ReadFull(r.Body, extra[:])
	if bodyErr == io.EOF && session != "" && message != "" {
		plan, replayed, err = s.applyStoredLibraryFolderPlan(ctx, session, message)
	}

	level, status, outcome, reason, code, notice := slog.LevelInfo, http.StatusOK, "success", "", "", ""
	switch {
	case bodyErr != io.EOF || session == "" || message == "":
		status, outcome, reason, code, notice = http.StatusBadRequest, "rejected", "invalid_request", "invalid_arguments", "确认请求不应包含书库变更内容。"
	case errors.Is(err, sql.ErrNoRows):
		status, outcome, reason, code, notice = http.StatusNotFound, "rejected", "plan_not_found", "not_found", "找不到这条消息的书库变更方案。"
	case errors.As(err, &conflicting):
		status, outcome, reason, code, notice = http.StatusConflict, "conflict", string(conflicting), "stale_plan", "书库状态已变化，本次未应用任何更改，请重新拟定方案。"
	case errors.Is(err, errFolderPreferencesTooLarge):
		status, outcome, reason, code, notice = http.StatusConflict, "conflict", "folder_preferences_too_large", "storage_limit", "书库文件夹设置已达大小上限，无法添加。"
	case err != nil:
		level, status, outcome, reason, code, notice = slog.LevelError, http.StatusInternalServerError, "failed", "transaction_failed", "storage", "无法应用书库变更方案，未保存任何更改。"
		if ctx.Err() != nil {
			level, outcome, reason, code = slog.LevelInfo, "cancelled", "request_cancelled", "cancelled"
		}
	case replayed:
		outcome = "already_applied"
	}
	fields := []any{"requestId", requestID(ctx), "outcome", outcome, "reasonCode", reason, "errorCode", code, "durationMs", time.Since(started).Milliseconds()}
	if chatMessageIDPattern.MatchString(session) {
		fields = append(fields, "sessionId", session)
	}
	if plan != nil {
		fields = append(fields, "library", plan.Library, "createdCount", len(plan.Create), "assignmentCount", len(plan.Assignments), "deletedFolderCount", len(plan.DeleteFolders), "trashedPaperCount", len(plan.TrashPapers))
	}
	s.diagnosticEvent(level, "chat.folder_plan.apply", fields...)
	if status != http.StatusOK {
		fail(w, status, notice)
		return
	}
	respond(w, status, plan)
}
