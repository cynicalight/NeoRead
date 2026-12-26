package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
)

// Origins are historical identifiers, not foreign keys: deleting a session or
// automation must not delete its artifacts or the selected citation metadata.
const workbenchArtifactSchema = `
CREATE TABLE IF NOT EXISTS workbench_artifacts(
 id TEXT PRIMARY KEY, session_id TEXT NOT NULL, message_id TEXT NOT NULL, created_at TEXT NOT NULL,
 answer_snapshot INTEGER NOT NULL, metadata TEXT NOT NULL, content TEXT NOT NULL, resources TEXT NOT NULL,
 relative_path TEXT NOT NULL, modified_at TEXT NOT NULL, sha256 TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS workbench_artifacts_recent ON workbench_artifacts(created_at DESC,id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS workbench_artifacts_answer ON workbench_artifacts(session_id,message_id) WHERE answer_snapshot=1;
CREATE TABLE IF NOT EXISTS workbench_artifact_copies(
 artifact_id TEXT PRIMARY KEY REFERENCES workbench_artifacts(id), content BLOB NOT NULL
);`

type workbenchArtifactOrigin struct {
	ChatRunID       string `json:"chatRunId,omitempty"`
	AutomationID    string `json:"automationId,omitempty"`
	AutomationRunID string `json:"automationRunId,omitempty"`
	WorkspaceID     string `json:"workspaceId,omitempty"`
	WorkspaceName   string `json:"workspaceName,omitempty"`
}

type workbenchArtifactMessage struct {
	Message
	Origin *workbenchArtifactOrigin `json:"artifactOrigin,omitempty"`
}

type workbenchArtifact struct {
	workbenchArtifactOrigin
	ID           string `json:"id"`
	Title        string `json:"title"`
	Kind         string `json:"kind"`
	Source       string `json:"source"`
	CreatedAt    string `json:"createdAt"`
	SessionID    string `json:"sessionId"`
	SessionTitle string `json:"sessionTitle,omitempty"`
	MessageID    string `json:"messageId,omitempty"`
	Filename     string `json:"filename,omitempty"`
	MediaType    string `json:"mediaType,omitempty"`
	Size         *int64 `json:"size,omitempty"`
}

type workbenchArtifactDetail struct {
	workbenchArtifact
	Content   string            `json:"content,omitempty"`
	Revision  string            `json:"revision,omitempty"`
	Resources []LibraryResource `json:"resources,omitempty"`
	Available bool              `json:"available"`
	Changed   bool              `json:"changed,omitempty"`
	SavedCopy bool              `json:"savedCopy,omitempty"`
}

type workbenchArtifactDraft struct {
	title, content string
	publish        bool
	file           *workbenchFileDraft
}

type workbenchFileDraft struct {
	Title        string `json:"title"`
	RelativePath string `json:"relativePath"`
	Filename     string `json:"filename"`
	MediaType    string `json:"mediaType"`
	Size         int64  `json:"size"`
	ModifiedAt   string `json:"modifiedAt"`
	SHA256       string `json:"sha256"`
}

func (d *workbenchFileDraft) stored() storedWorkbenchArtifact {
	a := storedWorkbenchArtifact{relativePath: d.RelativePath, modifiedAt: d.ModifiedAt, sha256: d.SHA256}
	a.workbenchArtifact = workbenchArtifact{
		Title: d.Title, Kind: "file", Source: "agent", Filename: d.Filename, MediaType: d.MediaType, Size: &d.Size,
	}
	return a
}

type storedWorkbenchArtifact struct {
	workbenchArtifactDetail
	relativePath, modifiedAt string
	sha256                   string
}

func scanWorkbenchArtifact(row rowScanner) (storedWorkbenchArtifact, error) {
	var a storedWorkbenchArtifact
	var metadata, resources []byte
	if err := row.Scan(&metadata, &a.Content, &resources, &a.relativePath, &a.modifiedAt, &a.sha256, &a.SavedCopy); err != nil {
		return a, err
	}
	if err := json.Unmarshal(metadata, &a.workbenchArtifact); err != nil {
		return a, err
	}
	return a, json.Unmarshal(resources, &a.Resources)
}

const workbenchArtifactSelect = `SELECT a.metadata,a.content,a.resources,a.relative_path,a.modified_at,a.sha256,c.artifact_id IS NOT NULL
 FROM workbench_artifacts a LEFT JOIN workbench_artifact_copies c ON c.artifact_id=a.id`

func (s *Store) readWorkbenchArtifact(ctx context.Context, artifactID string) (storedWorkbenchArtifact, error) {
	return scanWorkbenchArtifact(s.DB.QueryRowContext(ctx, workbenchArtifactSelect+" WHERE a.id=?", artifactID))
}

func (s *Server) listWorkbenchArtifacts(w http.ResponseWriter, r *http.Request) {
	// Follow renames by origin ID, never by the conversation's current workspace.
	// Keep the stored names when the original records are gone.
	rows, err := s.Store.DB.QueryContext(r.Context(), `SELECT a.metadata,coalesce(c.title,''),coalesce(n.name,'')
	 FROM workbench_artifacts a
	 LEFT JOIN chat_sessions c ON c.id=a.session_id
	 LEFT JOIN chat_workspace_names n ON n.workspace_id=json_extract(a.metadata,'$.workspaceId')
	 ORDER BY a.created_at DESC,a.id DESC`)
	if err != nil {
		fail(w, 500, "无法读取成果列表")
		return
	}
	defer rows.Close()
	items := []workbenchArtifact{}
	for rows.Next() {
		var raw []byte
		var a workbenchArtifact
		var title, workspaceName string
		if rows.Scan(&raw, &title, &workspaceName) != nil || json.Unmarshal(raw, &a) != nil {
			fail(w, 500, "无法读取成果列表")
			return
		}
		if title != "" {
			a.SessionTitle = title
		}
		if workspaceName != "" {
			a.WorkspaceName = workspaceName
		}
		items = append(items, a)
	}
	if rows.Err() != nil {
		fail(w, 500, "无法读取成果列表")
		return
	}
	respond(w, 200, items)
}

func (s *Server) deleteWorkbenchReport(w http.ResponseWriter, r *http.Request) {
	result, err := s.Store.DB.ExecContext(r.Context(),
		`DELETE FROM workbench_artifacts WHERE id=? AND json_extract(metadata,'$.kind')='markdown'`, r.PathValue("artifact"))
	if err != nil {
		s.diagnosticEvent(slog.LevelError, "workbench.artifact.delete_failed", "requestId", requestID(r.Context()), "errorCode", "storage")
		fail(w, 500, "无法删除报告")
		return
	}
	if count, _ := result.RowsAffected(); count == 0 {
		fail(w, 404, "报告不存在")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) getWorkbenchArtifact(w http.ResponseWriter, r *http.Request) {
	a, err := s.Store.readWorkbenchArtifact(r.Context(), r.PathValue("artifact"))
	if err != nil {
		failWorkbenchArtifact(w, err)
		return
	}
	if a.Kind == "file" && !a.SavedCopy {
		f, err := s.Store.openWorkbenchArtifactFile(r.Context(), a, true)
		switch {
		case err == nil:
			f.Close()
			a.Available = true
		case errors.Is(err, errWorkbenchArtifactChanged):
			a.Changed = true
		case !errors.Is(err, errWorkbenchArtifactMissing):
			failWorkbenchArtifact(w, err)
			return
		}
	} else {
		a.Available = true
	}
	if a.Kind == "markdown" {
		a.Revision = sourceKey(a.Content)
	}
	respond(w, 200, a.workbenchArtifactDetail)
}

var workbenchReportRevision = regexp.MustCompile(`^[a-f0-9]{64}$`)

var (
	errWorkbenchArtifactNotEditable = errors.New("只能编辑已保存的 Markdown 报告，不能编辑文件成果或其副本")
	errWorkbenchArtifactStale       = errors.New("此报告已被更新。请保留你的修改，重新打开报告后再编辑")
)

func (s *Server) updateWorkbenchArtifact(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Content  string `json:"content"`
		Revision string `json:"revision"`
	}
	// Saved reports can exceed the shared JSON request limit.
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if d.Decode(&in) != nil || d.Decode(new(json.RawMessage)) != io.EOF {
		fail(w, 400, "无效的请求内容")
		return
	}
	if strings.TrimSpace(in.Content) == "" || !workbenchReportRevision.MatchString(in.Revision) {
		fail(w, 400, "报告内容不能为空，且必须提供有效版本")
		return
	}
	a, err := s.Store.updateWorkbenchArtifactContent(r.Context(), r.PathValue("artifact"), in.Content, in.Revision)
	switch {
	case err == nil:
		respond(w, 200, a)
	case errors.Is(err, sql.ErrNoRows):
		failWorkbenchArtifact(w, err)
	case errors.Is(err, errWorkbenchArtifactNotEditable):
		fail(w, 409, err.Error())
	case errors.Is(err, errWorkbenchArtifactStale):
		failWithCode(w, 409, err.Error(), "stale_artifact")
	default:
		s.diagnosticEvent(slog.LevelError, "workbench.artifact.update_failed", "requestId", requestID(r.Context()), "errorCode", "storage")
		fail(w, 500, "无法保存报告修改")
	}
}

func (s *Store) updateWorkbenchArtifactContent(ctx context.Context, artifactID, content, revision string) (workbenchArtifactDetail, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return workbenchArtifactDetail{}, err
	}
	defer tx.Rollback()
	a, err := scanWorkbenchArtifact(tx.QueryRowContext(ctx, workbenchArtifactSelect+" WHERE a.id=?", artifactID))
	if err != nil {
		return workbenchArtifactDetail{}, err
	}
	if a.Kind != "markdown" {
		return workbenchArtifactDetail{}, errWorkbenchArtifactNotEditable
	}
	if sourceKey(a.Content) != revision {
		return workbenchArtifactDetail{}, errWorkbenchArtifactStale
	}
	if _, err := tx.ExecContext(ctx, "UPDATE workbench_artifacts SET content=? WHERE id=?", content, artifactID); err != nil {
		return workbenchArtifactDetail{}, err
	}
	if err := tx.Commit(); err != nil {
		return workbenchArtifactDetail{}, err
	}
	a.Content, a.Revision, a.Available = content, sourceKey(content), true
	return a.workbenchArtifactDetail, nil
}

var errWorkbenchReportSuperseded = errors.New("workbench report draft superseded")

func (s *Server) saveWorkbenchArtifact(w http.ResponseWriter, r *http.Request) {
	var in struct {
		SessionID string `json:"sessionId"`
		MessageID string `json:"messageId"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.SessionID == "" || in.MessageID == "" {
		fail(w, 400, "请选择要确认的报告草稿")
		return
	}
	a, err := s.Store.publishWorkbenchReport(r.Context(), in.SessionID, in.MessageID)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 404, "找不到已完成的工作台报告草稿")
		return
	}
	if errors.Is(err, errWorkbenchReportSuperseded) {
		fail(w, 409, "此报告草稿已被更新，请确认最新版本")
		return
	}
	if err != nil {
		s.diagnosticEvent(slog.LevelError, "workbench.artifact.save_failed", "requestId", requestID(r.Context()), "errorCode", "storage")
		fail(w, 500, "无法保存报告")
		return
	}
	respond(w, 200, a)
}

func (s *Store) publishWorkbenchReport(ctx context.Context, sessionID, messageID string) (workbenchArtifactDetail, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return workbenchArtifactDetail{}, err
	}
	defer tx.Rollback()
	a, err := scanWorkbenchArtifact(tx.QueryRowContext(ctx, workbenchArtifactSelect+" WHERE a.session_id=? AND a.message_id=? AND a.answer_snapshot=1", sessionID, messageID))
	if err == nil {
		a.Available = true
		return a.workbenchArtifactDetail, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return workbenchArtifactDetail{}, err
	}
	var raw []byte
	var superseded bool
	// Only a later persisted assistant draft supersedes a proposal. Ordinary
	// chat messages and drafts in other conversations leave it reviewable.
	if err := tx.QueryRowContext(ctx, `SELECT m.body, EXISTS(
	 SELECT 1 FROM messages n WHERE json_extract(n.body,'$.sessionId')=c.id
	 AND n.rowid>m.rowid AND json_extract(n.body,'$.role')='assistant' AND json_type(n.body,'$.workbenchReportDraft')='object'
	 ) FROM messages m JOIN chat_sessions c ON c.id=?
	 WHERE m.id=? AND json_extract(m.body,'$.sessionId')=c.id
	 AND json_extract(m.body,'$.role')='assistant' AND json_type(m.body,'$.workbenchReportDraft')='object'`,
		sessionID, messageID).Scan(&raw, &superseded); err != nil {
		return workbenchArtifactDetail{}, err
	}
	if superseded {
		return workbenchArtifactDetail{}, errWorkbenchReportSuperseded
	}
	var m workbenchArtifactMessage
	if err := json.Unmarshal(raw, &m); err != nil {
		return workbenchArtifactDetail{}, err
	}
	origin := workbenchArtifactOrigin{}
	if m.Origin != nil {
		origin = *m.Origin
	}
	draft := m.WorkbenchReportDraft
	a.workbenchArtifactDetail = newWorkbenchReport(m.Message, origin, "manual", draft.Title, draft.Content, draft.Resources)
	if err := insertWorkbenchArtifact(ctx, tx, &a, true); err != nil {
		return workbenchArtifactDetail{}, err
	}
	return a.workbenchArtifactDetail, tx.Commit()
}

func (c *chatInput) workbenchAnswerOrigin(ctx context.Context, tx *sql.Tx) (*workbenchArtifactOrigin, error) {
	origin := &workbenchArtifactOrigin{ChatRunID: c.piRunID, AutomationID: c.AutomationID, AutomationRunID: c.AutomationRunID}
	if c.WorkDirectory != "" {
		var workspace chatWorkspace
		err := workspace.scan(tx.QueryRowContext(ctx, chatWorkspaceSelect+" WHERE r.directory=?", c.WorkDirectory))
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		origin.WorkspaceID, origin.WorkspaceName = workspace.ID, workspace.Name
	}
	return origin, nil
}

func saveCompletedWorkbenchArtifacts(ctx context.Context, tx *sql.Tx, chat *chatInput, message Message, origin workbenchArtifactOrigin) error {
	for _, draft := range chat.artifactDrafts {
		if draft.file == nil {
			continue // The latest Markdown draft is handled once below.
		}
		if origin.WorkspaceID == "" {
			return errWorkbenchArtifactMissing
		}
		a := draft.file.stored()
		a.workbenchArtifactOrigin, a.ID = origin, id()
		a.CreatedAt, a.SessionID, a.MessageID = message.CreatedAt, message.SessionID, message.ID
		if err := insertWorkbenchArtifact(ctx, tx, &a, false); err != nil {
			return err
		}
	}
	if origin.AutomationID != "" {
		refs := completedWorkbenchArtifactRefs(chat.replayHistory(chat.History), message, message.Content)
		a := storedWorkbenchArtifact{workbenchArtifactDetail: newWorkbenchReport(message, origin, "automation", workbenchReportTitle(message.Content), message.Content, refs)}
		return insertWorkbenchArtifact(ctx, tx, &a, true)
	}
	if report := message.WorkbenchReportDraft; report != nil && report.Published {
		a := storedWorkbenchArtifact{workbenchArtifactDetail: newWorkbenchReport(message, origin, "agent", report.Title, report.Content, report.Resources)}
		return insertWorkbenchArtifact(ctx, tx, &a, true)
	}
	return nil
}

func newWorkbenchReport(message Message, origin workbenchArtifactOrigin, source, title, content string, refs []LibraryResource) workbenchArtifactDetail {
	return workbenchArtifactDetail{
		workbenchArtifact: workbenchArtifact{
			workbenchArtifactOrigin: origin, ID: id(), Title: title, Kind: "markdown", Source: source,
			CreatedAt: now(), SessionID: message.SessionID, MessageID: message.ID,
		},
		Content: content, Resources: refs, Available: true,
	}
}

func insertWorkbenchArtifact(ctx context.Context, tx *sql.Tx, a *storedWorkbenchArtifact, snapshot bool) error {
	if snapshot {
		err := tx.QueryRowContext(ctx, "SELECT title FROM chat_sessions WHERE id=?", a.SessionID).Scan(&a.SessionTitle)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO workbench_artifacts(id,session_id,message_id,created_at,answer_snapshot,metadata,content,resources,relative_path,modified_at,sha256)
	 VALUES(?,?,?,?,?,?,?,?,?,?,?)`, a.ID, a.SessionID, a.MessageID, a.CreatedAt, snapshot, jsonText(a.workbenchArtifact), a.Content, jsonText(a.Resources), a.relativePath, a.modifiedAt, a.sha256)
	return err
}

func workbenchReportTitle(content string) string {
	for line := range strings.SplitSeq(content, "\n") {
		if title := sessionTitle(strings.TrimSpace(strings.TrimLeft(strings.TrimSpace(line), "#"))); title != "" {
			return title
		}
	}
	return "工作台报告"
}

var workbenchArtifactCitation = regexp.MustCompile(`\[R[1-9][0-9]{0,18}\]`)

type workbenchArtifactRefs struct {
	ids       []string
	byID      map[string]LibraryResource
	remaining int
}

func newWorkbenchArtifactRefs(content string) workbenchArtifactRefs {
	var refs workbenchArtifactRefs
	for {
		match := workbenchArtifactCitation.FindStringIndex(content)
		if match == nil {
			break
		}
		id := content[match[0]+1 : match[1]-1]
		content = content[match[1]:]
		if refs.byID == nil {
			refs.byID = make(map[string]LibraryResource)
		}
		if _, exists := refs.byID[id]; !exists {
			refs.ids = append(refs.ids, id)
			refs.byID[id] = LibraryResource{}
			refs.remaining++
		}
	}
	return refs
}

func (r *workbenchArtifactRefs) add(resources []LibraryResource) {
	for _, item := range resources {
		if previous, wanted := r.byID[item.ID]; wanted && previous.ID == "" {
			r.byID[item.ID] = item
			r.remaining--
		}
	}
}

func (r *workbenchArtifactRefs) selected() []LibraryResource {
	var refs []LibraryResource
	for _, id := range r.ids {
		if item := r.byID[id]; item.ID != "" {
			refs = append(refs, item)
		}
	}
	return refs
}

func (report *workbenchReportDraft) collectResources(chat *chatInput, message Message) error {
	history := chat.replayHistory(chat.History)
	report.Resources = completedWorkbenchArtifactRefs(history, message, report.Content)
	latest := latestReportMessage(history)
	if chat.Agent == nil && latest < 0 {
		return nil
	}
	sources, err := documentCitationSources(report.Content)
	if err != nil || len(sources) == 0 {
		return err
	}
	// Keep local IDs out of the session's R registry. A fresh read takes
	// precedence over the same label in a previous document.
	if chat.Agent != nil {
		report.addDocumentSources(chat, sources)
	}
	if latest < 0 {
		return nil
	}
	// Only the latest visible draft is supplied for revisions. Inherit only
	// citations still present, never an older draft's unrelated S numbers.
	missing := make(map[string]bool, len(sources))
	for _, source := range sources {
		missing[source] = true
	}
	for _, ref := range report.Resources {
		delete(missing, ref.ID)
	}
	allowed := map[string]bool{}
	for _, ref := range history[latest].WorkbenchReportDraft.Resources {
		if !missing[ref.ID] {
			continue
		}
		if _, checked := allowed[ref.DocumentID]; !checked {
			doc, err := chat.server.Store.Document(ref.DocumentID)
			allowed[ref.DocumentID] = err == nil && doc.DeletedAt == "" && chat.libraryDocumentInScope(doc)
		}
		if allowed[ref.DocumentID] {
			report.Resources = append(report.Resources, ref)
		}
	}
	return nil
}

func (report *workbenchReportDraft) addDocumentSources(chat *chatInput, sources []string) {
	chat.Agent.visitCitations(report.Content, sources, func(source string, ev documentEvidence) {
		var loc struct {
			Type string `json:"type"`
			Page int    `json:"page"`
			Href string `json:"href"`
		}
		if json.Unmarshal(ev.Location, &loc) != nil {
			return
		}
		var ref LibraryResource
		if image := ev.PageImage; image != nil {
			ref = libraryPassageResource(chat.DocumentID, chat.Title, "pdf", corpusResourcePrefix+"page:"+image.Revision, "", image.Page, image.Hash)
		} else {
			ref = libraryPassageResource(chat.DocumentID, chat.Title, loc.Type, corpusResourcePrefix+ev.BlockID, loc.Href, loc.Page, libraryContentHash(ev.Text))
			if loc.Type == "epub" {
				ref.Label = loc.Href
			}
		}
		ref.ID = source
		report.Resources = append(report.Resources, ref)
	})
}

func completedWorkbenchArtifactRefs(history []Message, message Message, content string) []LibraryResource {
	refs := newWorkbenchArtifactRefs(content)
	add := func(tools []ToolActivity) {
		for _, tool := range tools {
			if tool.Status == "completed" {
				refs.add(tool.Resources)
			}
		}
	}
	add(message.Tools)
	for i := len(history) - 1; refs.remaining > 0 && i >= 0; i-- {
		if m := history[i]; m.Role == "assistant" {
			add(m.Tools)
		}
	}
	return refs.selected()
}
