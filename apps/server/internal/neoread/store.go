package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	_ "modernc.org/sqlite"
	"os"
	"path/filepath"
	"sync"
	"time"
)

type Document struct {
	Category             string   `json:"category"`
	CategorySource       string   `json:"categorySource"`
	ClassificationStatus string   `json:"classificationStatus"`
	ClassificationError  string   `json:"classificationError"`
	Tags                 []string `json:"tags"`
	// Folders are the paper library's categories; "a/b" is nested in "a".
	Folders           []string      `json:"folders"`
	Library           string        `json:"library"`
	DeletedAt         string        `json:"deletedAt,omitempty"`
	Metadata          PaperMetadata `json:"metadata"`
	ReadingStatus     string        `json:"readingStatus"`
	NoteCount         int           `json:"noteCount"`
	HighlightCount    int           `json:"highlightCount"`
	OpenQuestionCount int           `json:"openQuestionCount"`
	AttachmentCount   int           `json:"attachmentCount"`
	// Related lists documents the user linked to this one, in both directions.
	Related      []string        `json:"related"`
	ID           string          `json:"id"`
	Type         string          `json:"type"`
	Title        string          `json:"title"`
	Author       string          `json:"author"`
	Size         int64           `json:"size"`
	CreatedAt    string          `json:"createdAt"`
	LastOpenedAt string          `json:"lastOpenedAt"`
	Favorite     bool            `json:"favorite"`
	Progress     json.RawMessage `json:"progress,omitempty"`
	Percentage   float64         `json:"percentage"`
}
type Annotation struct {
	ID         string          `json:"id"`
	DocumentID string          `json:"documentId"`
	Kind       string          `json:"kind"`
	Location   json.RawMessage `json:"location"`
	Quote      string          `json:"quote"`
	Note       string          `json:"note"`
	Color      string          `json:"color"`
	CreatedAt  string          `json:"createdAt"`
	// AnswerID links a question to the chat message that answers it.
	AnswerID string `json:"answerId,omitempty"`
	Resolved bool   `json:"resolved,omitempty"`
	// Tags are the reader's own labels for filtering annotations.
	Tags []string `json:"tags,omitempty"`
}
type Message struct {
	LibraryScopeKey string             `json:"libraryScopeKey,omitempty"`
	Mentions        []ChatMention      `json:"mentions,omitempty"`
	Proposals       []ActionProposal   `json:"proposals,omitempty"`
	Usage           *ChatTurnUsage     `json:"usage,omitempty"`
	WebSearch       bool               `json:"webSearch,omitempty"`
	Skill           string             `json:"skill,omitempty"`
	Tools           []ToolActivity     `json:"tools,omitempty"`
	WorkTimeline    []WorkTimelinePart `json:"workTimeline,omitempty"`
	WebSources      []WebSource        `json:"webSources,omitempty"`
	SessionID       string             `json:"sessionId,omitempty"`
	Reasoning       string             `json:"reasoning,omitempty"`
	ReadingLocation json.RawMessage    `json:"readingLocation,omitempty"`
	Attachments     []ImageAttachment  `json:"attachments,omitempty"`
	Context         string             `json:"context,omitempty"`
	References      json.RawMessage    `json:"references,omitempty"`
	ID              string             `json:"id"`
	DocumentID      string             `json:"documentId"`
	Role            string             `json:"role"`
	Content         string             `json:"content"`
	CreatedAt       string             `json:"createdAt"`
}
type Store struct {
	processingWriteMu sync.Mutex
	epubBlocksMu      sync.Mutex
	epubBlocksCache   map[string]epubChapterBlocksCache
	DB                *sql.DB
	Root              string
}

func OpenStore(root string) (*Store, error) {
	for _, dir := range []string{"books", "papers", "attachments", "cache", "ai-work"} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0700); err != nil {
			return nil, err
		}
	}
	if err := normalizeLibraryFilename(root); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", filepath.Join(root, "neoread.sqlite"))
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	_, err = db.Exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY,type TEXT NOT NULL,title TEXT NOT NULL,author TEXT NOT NULL,size INTEGER NOT NULL,created_at TEXT NOT NULL,last_opened_at TEXT NOT NULL,favorite INTEGER NOT NULL DEFAULT 0,progress TEXT,percentage REAL NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS endnote_imports(source_id TEXT NOT NULL,document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,source_hash TEXT NOT NULL,body TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(source_id,document_id));
 CREATE TABLE IF NOT EXISTS zotero_imports(source_id TEXT NOT NULL,document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,body TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(source_id,document_id));
 CREATE TABLE IF NOT EXISTS zotero_note_imports(source_id TEXT NOT NULL,document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,PRIMARY KEY(source_id,document_id));
 DROP TABLE IF EXISTS document_integrity;
 CREATE TABLE IF NOT EXISTS document_navigation(document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,revision INTEGER NOT NULL,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS annotations(id TEXT PRIMARY KEY,document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,body TEXT NOT NULL,created_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS document_processing(document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,phase TEXT NOT NULL,status TEXT NOT NULL,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS translations(document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,block_id TEXT NOT NULL,source_hash TEXT NOT NULL,status TEXT NOT NULL,body TEXT NOT NULL,priority INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(document_id,block_id,source_hash));
 CREATE TABLE IF NOT EXISTS translation_previous(document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,block_id TEXT NOT NULL,source_hash TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(document_id,block_id,source_hash));
 CREATE TABLE IF NOT EXISTS annotation_recovery(document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,checked INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS translation_restarts(document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,options TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS processing_usage(id TEXT PRIMARY KEY,document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS chat_usage_coverage(document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,history_complete INTEGER NOT NULL);
 INSERT OR IGNORE INTO chat_usage_coverage(document_id,history_complete) SELECT id,NOT EXISTS(SELECT 1 FROM messages WHERE document_id=documents.id) FROM documents;
 CREATE TABLE IF NOT EXISTS processing_intervals(id TEXT PRIMARY KEY,document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,stage TEXT NOT NULL,started_at TEXT NOT NULL,finished_at TEXT);
 CREATE TABLE IF NOT EXISTS tag_boards(id TEXT PRIMARY KEY,name TEXT NOT NULL,tags TEXT NOT NULL,match TEXT NOT NULL CHECK(match IN ('all','any')));
 CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS ocr_scan_notices(document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,state INTEGER NOT NULL CHECK(state IN (0,1,2)));
 CREATE TABLE IF NOT EXISTS journal_rank_cache(name TEXT NOT NULL,key_hash TEXT NOT NULL,body TEXT NOT NULL,checked_at TEXT NOT NULL,PRIMARY KEY(name,key_hash));
 CREATE TABLE IF NOT EXISTS document_notes(document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,body TEXT NOT NULL,updated_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS document_relations(a TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,b TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,created_at TEXT NOT NULL,PRIMARY KEY(a,b),CHECK(a<b));
 CREATE TABLE IF NOT EXISTS paper_attachments(id TEXT PRIMARY KEY,document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,kind TEXT NOT NULL CHECK(kind IN ('file','link')),title TEXT NOT NULL,filename TEXT NOT NULL DEFAULT '',media_type TEXT NOT NULL DEFAULT '',size INTEGER NOT NULL DEFAULT 0,sha256 TEXT NOT NULL DEFAULT '',url TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL);
 CREATE UNIQUE INDEX IF NOT EXISTS paper_attachment_file ON paper_attachments(document_id,sha256) WHERE kind='file';
 CREATE UNIQUE INDEX IF NOT EXISTS paper_attachment_link ON paper_attachments(document_id,url) WHERE kind='link';
 CREATE INDEX IF NOT EXISTS paper_attachment_hash ON paper_attachments(sha256) WHERE kind='file';
 CREATE INDEX IF NOT EXISTS paper_attachment_owner ON paper_attachments(document_id);
 CREATE TABLE IF NOT EXISTS connector_snapshots(document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,source_url TEXT NOT NULL,body TEXT NOT NULL,created_at TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS document_relations_b ON document_relations(b);
 CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(document_id UNINDEXED,href UNINDEXED,content,tokenize='unicode61');
 CREATE TABLE IF NOT EXISTS document_corpora(document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,fingerprint TEXT NOT NULL,revision TEXT NOT NULL,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS document_corpus_jobs(document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,status TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS book_layout_jobs(document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,status TEXT NOT NULL,pages_done INTEGER NOT NULL DEFAULT 0,pages_total INTEGER NOT NULL DEFAULT 0,priority TEXT NOT NULL DEFAULT '');
 CREATE VIRTUAL TABLE IF NOT EXISTS document_passages_fts USING fts5(document_id UNINDEXED,revision UNINDEXED,block_id UNINDEXED,content,tokenize='unicode61');
 CREATE TABLE IF NOT EXISTS document_overview_drafts(document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,job_id TEXT NOT NULL,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS document_overviews(document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS document_overview_jobs(document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,job_id TEXT NOT NULL,status TEXT NOT NULL,error TEXT NOT NULL DEFAULT '');
 CREATE VIRTUAL TABLE IF NOT EXISTS document_overviews_fts USING fts5(document_id UNINDEXED,revision UNINDEXED,content,tokenize='unicode61');
 CREATE TRIGGER IF NOT EXISTS document_overview_delete AFTER DELETE ON document_overviews BEGIN DELETE FROM document_overviews_fts WHERE document_id=old.document_id; END;
 CREATE TABLE IF NOT EXISTS document_conversations(document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,provider TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(document_id,provider));
 CREATE TABLE IF NOT EXISTS chat_sessions(id TEXT PRIMARY KEY,document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,title TEXT NOT NULL,provider TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS chat_work_permissions(session_id TEXT PRIMARY KEY REFERENCES chat_sessions(id) ON DELETE CASCADE,permission TEXT NOT NULL CHECK(permission IN ('read-only','workspace-write','full-access')));
 CREATE TABLE IF NOT EXISTS chat_workspaces(session_id TEXT PRIMARY KEY REFERENCES chat_sessions(id) ON DELETE CASCADE,directory TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS chat_workspace_registry(id TEXT PRIMARY KEY,directory TEXT NOT NULL UNIQUE,is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0,1)));
 CREATE UNIQUE INDEX IF NOT EXISTS chat_workspaces_default ON chat_workspace_registry(is_default) WHERE is_default=1;
 INSERT OR IGNORE INTO chat_workspace_registry(id,directory) SELECT lower(hex(randomblob(16))),directory FROM chat_workspaces WHERE directory NOT IN (SELECT directory FROM chat_workspace_registry) GROUP BY directory;
 CREATE INDEX IF NOT EXISTS chat_sessions_document ON chat_sessions(document_id);
 CREATE INDEX IF NOT EXISTS messages_session ON messages(document_id,json_extract(body,'$.sessionId'));
 CREATE TABLE IF NOT EXISTS chat_runs(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,body TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS chat_runs_session ON chat_runs(session_id);
 CREATE TABLE IF NOT EXISTS library_chat_sessions(id TEXT PRIMARY KEY,title TEXT NOT NULL,provider TEXT NOT NULL,scope_json TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS library_chat_creations(session_id TEXT PRIMARY KEY REFERENCES library_chat_sessions(id) ON DELETE CASCADE,token TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS library_chat_messages(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES library_chat_sessions(id) ON DELETE CASCADE,body TEXT NOT NULL,created_at TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS library_chat_messages_session ON library_chat_messages(session_id);
 CREATE TRIGGER IF NOT EXISTS clear_library_question_answers BEFORE DELETE ON library_chat_sessions BEGIN
 UPDATE annotations SET body=json_remove(body,'$.answerId') WHERE body->>'$.answerId' IN
 (SELECT id FROM library_chat_messages WHERE session_id=OLD.id AND body->>'$.role'='assistant'); END;
 CREATE TABLE IF NOT EXISTS library_chat_runs(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES library_chat_sessions(id) ON DELETE CASCADE,body TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS library_chat_runs_session ON library_chat_runs(session_id);
 CREATE TABLE IF NOT EXISTS library_chat_conversations(session_id TEXT NOT NULL REFERENCES library_chat_sessions(id) ON DELETE CASCADE,connection_key TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(session_id,connection_key));
 CREATE TABLE IF NOT EXISTS chat_agent_runs(id TEXT PRIMARY KEY,document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,body TEXT NOT NULL);`)
	if err != nil {
		db.Close()
		return nil, err
	}
	store := &Store{DB: db, Root: root}
	if err = store.installChatProposalIndex(); err != nil {
		db.Close()
		return nil, err
	}
	if err = store.installNoteImageSchema(); err != nil {
		db.Close()
		return nil, err
	}
	if err = store.migrateOrganization(); err != nil {
		db.Close()
		return nil, err
	}
	if err = store.migrateEPUBLocations(); err != nil {
		db.Close()
		return nil, err
	}
	// A process restart cannot resume an in-flight provider call. Preserve the
	// transcript; the UI may explicitly retry the unanswered question.
	if _, err = db.Exec(`UPDATE chat_runs SET body=json_set(body,'$.status',CASE WHEN EXISTS(SELECT 1 FROM messages m WHERE m.document_id=json_extract(chat_runs.body,'$.documentId') AND json_extract(m.body,'$.sessionId')=chat_runs.session_id AND m.rowid>(SELECT rowid FROM messages WHERE id=json_extract(chat_runs.body,'$.userMessageId')) AND json_extract(m.body,'$.role')='assistant') THEN 'completed' ELSE 'interrupted' END,'$.error','应用已重启，请同步会话记录') WHERE json_extract(body,'$.status')='running'`); err != nil {
		db.Close()
		return nil, err
	}
	if _, err = db.Exec(`UPDATE library_chat_runs AS r SET body=json_set(body,'$.status',CASE WHEN EXISTS(
 SELECT 1 FROM library_chat_messages m JOIN library_chat_messages u ON u.id=r.body->>'$.userMessageId'
 WHERE m.session_id=r.session_id AND u.session_id=m.session_id AND m.rowid>u.rowid AND m.body->>'$.role'='assistant')
 THEN 'completed' ELSE 'interrupted' END,'$.error','应用已重启，请同步会话记录') WHERE body->>'$.status'='running'`); err != nil {
		db.Close()
		return nil, err
	}
	return store, nil
}
func now() string { return time.Now().UTC().Format(time.RFC3339Nano) }

const documentColumns = `id,type,title,author,size,created_at,last_opened_at,favorite,COALESCE(progress,''),percentage,category,category_source,classification_status,classification_error,tags,folders,library,deleted_at,metadata,reading_status,` +
	`(SELECT count(*) FROM annotations a WHERE a.document_id=documents.id AND json_extract(a.body,'$.kind')='note'),` +
	`(SELECT count(*) FROM annotations a WHERE a.document_id=documents.id AND json_extract(a.body,'$.kind') IN ('highlight','underline')),` +
	`(SELECT count(*) FROM annotations a WHERE a.document_id=documents.id AND json_extract(a.body,'$.kind')='question' AND COALESCE(json_extract(a.body,'$.answerId'),'')='' AND NOT COALESCE(json_extract(a.body,'$.resolved'),0)),` +
	`(SELECT json_group_array(CASE WHEN r.a=documents.id THEN r.b ELSE r.a END) FROM document_relations r WHERE r.a=documents.id OR r.b=documents.id),` +
	`(SELECT count(*) FROM paper_attachments a WHERE a.document_id=documents.id)`

type rowScanner interface{ Scan(...any) error }

func scanDocument(row rowScanner) (Document, error) {
	var d Document
	var progress, tags, folders, metadata, related string
	err := row.Scan(&d.ID, &d.Type, &d.Title, &d.Author, &d.Size, &d.CreatedAt, &d.LastOpenedAt, &d.Favorite, &progress, &d.Percentage, &d.Category, &d.CategorySource, &d.ClassificationStatus, &d.ClassificationError, &tags, &folders, &d.Library, &d.DeletedAt, &metadata, &d.ReadingStatus, &d.NoteCount, &d.HighlightCount, &d.OpenQuestionCount, &related, &d.AttachmentCount)
	if err == nil {
		err = json.Unmarshal([]byte(tags), &d.Tags)
	}
	if err == nil {
		err = json.Unmarshal([]byte(folders), &d.Folders)
	}
	if err == nil {
		err = json.Unmarshal([]byte(related), &d.Related)
	}
	if err == nil {
		err = json.Unmarshal([]byte(metadata), &d.Metadata)
	}
	if progress != "" {
		d.Progress = json.RawMessage(progress)
	}
	return d, err
}
func (s *Store) Documents() ([]Document, error) {
	rows, err := s.DB.Query(`SELECT ` + documentColumns + ` FROM documents WHERE deleted_at='' ORDER BY last_opened_at DESC,created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	docs := []Document{}
	for rows.Next() {
		d, err := scanDocument(rows)
		if err != nil {
			return nil, err
		}
		docs = append(docs, d)
	}
	return docs, rows.Err()
}
func (s *Store) Document(id string) (Document, error) {
	return s.documentContext(context.Background(), id)
}
func (s *Store) documentContext(ctx context.Context, id string) (Document, error) {
	return scanDocument(s.DB.QueryRowContext(ctx, `SELECT `+documentColumns+` FROM documents WHERE id=?`, id))
}
func (s *Store) File(d Document) string {
	dir := "books"
	if d.Type == "pdf" {
		dir = "papers"
	}
	return filepath.Join(s.Root, dir, d.ID+"."+d.Type)
}
