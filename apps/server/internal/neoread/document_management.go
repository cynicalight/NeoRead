package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"
)

func metadataText(raw json.RawMessage, limit int, empty bool) (string, error) {
	var value string
	if string(raw) == "null" || json.Unmarshal(raw, &value) != nil {
		return "", errors.New("invalid text")
	}
	value = strings.TrimSpace(value)
	if (!empty && value == "") || utf8.RuneCountInString(value) > limit || strings.ContainsFunc(value, unicode.IsControl) {
		return "", errors.New("invalid text")
	}
	return value, nil
}

type documentTask struct {
	cancel context.CancelFunc
	done   chan struct{}
}

// Register before reading/writing document files. Deletion cancels and joins all
// registered work, and prevents a queued task from starting during cleanup.
func (s *Server) beginDocumentTask(parent context.Context, id string) (context.Context, func(), error) {
	return s.beginLibraryTask(parent, id, true, "", nil)
}

func (s *Server) beginChatTask(parent context.Context, documentID string) (context.Context, func(), error) {
	return s.beginLibraryTask(parent, documentID, documentID != "", "", nil)
}

// A later turn can reuse opaque model context from earlier turns. Join it on
// purge too, or a final checkpoint write could resurrect the deleted context.
// Historical links are cancellation keys, not an access check on the next turn.
func (s *Server) beginSessionChatTask(parent context.Context, focus, sessionID string, scope []string) (context.Context, func(), error) {
	return s.beginLibraryTask(parent, focus, focus != "", sessionID, scope)
}

func (s *Server) beginLibraryTask(parent context.Context, id string, documentBound bool, sessionID string, scope []string) (context.Context, func(), error) {
	s.documentMu.Lock()
	defer s.documentMu.Unlock()
	if s.documentClosed || s.deletingDocuments[id] {
		return nil, nil, errors.New("document is being deleted")
	}
	if documentBound {
		d, err := s.Store.Document(id)
		if err != nil {
			return nil, nil, err
		}
		if d.DeletedAt != "" {
			return nil, nil, errors.New("document is in the trash")
		}
	}
	keys := []string{id}
	if sessionID != "" {
		rows, err := s.Store.DB.QueryContext(parent, "SELECT document_id FROM chat_session_documents WHERE session_id=? AND document_id<>?", sessionID, id)
		if err != nil {
			return nil, nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var related string
			if err := rows.Scan(&related); err != nil {
				return nil, nil, err
			}
			keys = append(keys, related)
		}
		if err := rows.Err(); err != nil {
			return nil, nil, err
		}
		keys = append(keys, scope...)
		for _, key := range keys[1:] {
			if s.deletingDocuments[key] {
				return nil, nil, errors.New("document is being deleted")
			}
		}
	}
	if s.documentTasks == nil {
		s.documentTasks = make(map[string]map[*documentTask]struct{})
	}
	ctx, cancel := context.WithCancel(parent)
	task := &documentTask{cancel, make(chan struct{})}
	for _, key := range keys {
		if s.documentTasks[key] == nil {
			s.documentTasks[key] = make(map[*documentTask]struct{})
		}
		s.documentTasks[key][task] = struct{}{}
	}
	return ctx, func() {
		cancel()
		s.documentMu.Lock()
		defer s.documentMu.Unlock()
		for _, key := range keys {
			delete(s.documentTasks[key], task)
			if len(s.documentTasks[key]) == 0 {
				delete(s.documentTasks, key)
			}
		}
		close(task.done)
	}, nil
}

func (s *Server) deleteDocument(w http.ResponseWriter, r *http.Request) {
	s.deleteOneDocument(w, r, false)
}

func (s *Server) deleteTrashedDocument(w http.ResponseWriter, r *http.Request) {
	s.deleteOneDocument(w, r, true)
}

func (s *Server) deleteOneDocument(w http.ResponseWriter, r *http.Request, requireTrashed bool) {
	// IDs are content hashes: serialize cleanup with reimporting the same file.
	s.importMu.Lock()
	defer s.importMu.Unlock()
	defer s.Store.drainAttachmentCleanup()
	if status, message := s.purgeDocumentWithChat(r.Context(), r.PathValue("id"), r.URL.Query().Get("clearChat") == "true", requireTrashed); message != "" {
		fail(w, status, message)
		return
	}
	w.WriteHeader(204)
}

// purgeDocument permanently removes a document and its library-owned files.
// The caller holds importMu. It returns a status and message on failure.
func (s *Server) purgeDocument(ctx context.Context, id string) (int, string) {
	return s.purgeDocumentWithChat(ctx, id, false, false)
}

func (s *Server) purgeDocumentWithChat(ctx context.Context, id string, clearChat, requireTrashed bool) (int, string) {
	const restored = "文档已不在回收站，未删除"
	s.documentMu.Lock()
	if s.deletingDocuments[id] {
		s.documentMu.Unlock()
		return 409, "文档正在删除"
	}
	d, err := s.Store.Document(id)
	if errors.Is(err, sql.ErrNoRows) {
		s.documentMu.Unlock()
		return 204, ""
	}
	if err != nil {
		s.documentMu.Unlock()
		return 500, "无法读取文档"
	}
	if requireTrashed && d.DeletedAt == "" {
		s.documentMu.Unlock()
		return 409, restored
	}
	if s.deletingDocuments == nil {
		s.deletingDocuments = make(map[string]bool)
	}
	s.deletingDocuments[id] = true
	tasks := []*documentTask{}
	for task := range s.documentTasks[id] {
		task.cancel()
		tasks = append(tasks, task)
	}
	s.documentMu.Unlock()
	defer func() { s.documentMu.Lock(); delete(s.deletingDocuments, id); s.documentMu.Unlock() }()
	for _, task := range tasks {
		select {
		case <-task.done:
		case <-ctx.Done():
			return 408, "等待后台任务停止超时，请重试"
		}
	}
	tx, err := s.Store.DB.Begin()
	if err != nil {
		return 500, "无法删除文档"
	}
	defer tx.Rollback()
	// Work may have finished after the initial check. Verify the precondition
	// in the same transaction as every destructive write.
	if requireTrashed {
		var trashed bool
		err = tx.QueryRowContext(ctx, `SELECT deleted_at != '' FROM documents WHERE id=?`, id).Scan(&trashed)
		if errors.Is(err, sql.ErrNoRows) {
			return 204, ""
		}
		if err != nil {
			return 500, "无法读取文档"
		}
		if !trashed {
			return 409, restored
		}
	}
	// FTS virtual tables have no foreign-key cascade.
	if _, err = tx.Exec("DELETE FROM search_index WHERE document_id=?", id); err == nil {
		_, err = tx.Exec("DELETE FROM document_passages_fts WHERE document_id=?", id)
	}
	if err == nil && clearChat {
		err = removeFocusedTurns(ctx, tx, id)
	}
	if err == nil {
		_, err = tx.Exec("DELETE FROM documents WHERE id=?", id)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		return 500, "删除失败，文档已保留"
	}
	s.clearDocumentWorkGrants(id)
	s.workWorkers.closeDocument(id)
	// Only library-owned copies are removed; the imported source is untouched.
	for _, path := range []string{s.Store.File(d), filepath.Join(s.Store.Root, "cache", id)} {
		if err = os.RemoveAll(path); err != nil {
			log.Printf("document %s deleted; cleanup failed: %v", id, err)
		}
	}
	return 204, ""
}
