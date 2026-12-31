package neoread

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
)

// Moving to the trash keeps every file and record; only purge removes data.
func (s *Store) TrashedDocuments(library string) ([]Document, error) {
	rows, err := s.DB.Query(`SELECT `+documentColumns+` FROM documents WHERE deleted_at!='' AND library=? ORDER BY deleted_at DESC`, library)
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

func (s *Server) trashDocument(w http.ResponseWriter, r *http.Request) {
	s.importMu.Lock()
	defer s.importMu.Unlock()
	d, status, message := s.moveToTrash(r.Context(), r.PathValue("id"))
	if status != 0 {
		fail(w, status, message)
		return
	}
	respond(w, 200, d)
}

// moveToTrash marks a document deleted and stops its background work. The
// caller holds importMu. A non-zero status is an HTTP error for message.
func (s *Server) moveToTrash(ctx context.Context, id string) (Document, int, string) {
	s.documentMu.Lock()
	if s.deletingDocuments[id] {
		s.documentMu.Unlock()
		return Document{}, 409, "文档正在删除"
	}
	d, err := s.Store.Document(id)
	if errors.Is(err, sql.ErrNoRows) {
		s.documentMu.Unlock()
		return Document{}, 404, "文档不存在"
	}
	if err != nil {
		s.documentMu.Unlock()
		return Document{}, 500, "无法读取文档"
	}
	if d.DeletedAt != "" {
		s.documentMu.Unlock()
		return d, 0, ""
	}
	interrupted := false
	if p, e := s.Store.processing(id); e == nil {
		interrupted = p.Status == "running" || (p.Translating != nil && p.Translating.Status == "running")
	}
	// Marking first rejects new work; running work is then cancelled and joined.
	if _, err = s.Store.DB.Exec("UPDATE documents SET deleted_at=? WHERE id=?", now(), id); err != nil {
		s.documentMu.Unlock()
		return Document{}, 500, "无法移到回收站"
	}
	cleanup := s.snapshotTrashWork(id, interrupted)
	s.documentMu.Unlock()
	if !s.stopTrashWork(ctx, []trashWork{cleanup}) {
		return Document{}, 408, "已移到回收站，后台任务仍在停止"
	}
	if d, err = s.Store.Document(id); err != nil {
		return Document{}, 500, "无法读取文档"
	}
	return d, 0, ""
}

type trashWork struct {
	id          string
	interrupted bool
	tasks       []*documentTask
}

// The caller holds documentMu and must not cancel these tasks before the
// document's move to the trash is committed.
func (s *Server) snapshotTrashWork(id string, interrupted bool) trashWork {
	work := trashWork{id: id, interrupted: interrupted}
	for task := range s.documentTasks[id] {
		work.tasks = append(work.tasks, task)
	}
	return work
}

// The caller holds importMu but not documentMu: tasks need documentMu to exit.
func (s *Server) stopTrashWork(ctx context.Context, work []trashWork) bool {
	// Even if the request is cancelled, signal every task for the committed move.
	for _, item := range work {
		for _, task := range item.tasks {
			task.cancel()
		}
	}
	complete := true
nextDocument:
	for _, item := range work {
		for _, task := range item.tasks {
			select {
			case <-task.done:
				continue
			default:
			}
			select {
			case <-task.done:
			case <-ctx.Done():
				// Restore handles a document whose processing is still marked running.
				complete = false
				continue nextDocument
			}
		}
		if item.interrupted {
			s.requeueInterrupted(item.id, "已暂停，恢复后继续")
		}
	}
	return complete
}

// requeueInterrupted returns work stopped by the trash to the queue.
func (s *Server) requeueInterrupted(id, detail string) {
	s.processingMu.Lock()
	defer s.processingMu.Unlock()
	p, err := s.Store.processing(id)
	if err != nil || p.Status == "complete" {
		return
	}
	p.Status, p.Detail = "queued", detail
	p.recoverStages, p.resetStages = true, true
	_ = s.Store.saveProcessing(p)
}

func (s *Server) restoreDocument(w http.ResponseWriter, r *http.Request) {
	s.importMu.Lock()
	defer s.importMu.Unlock()
	d, err := s.restore(r.PathValue("id"))
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 404, "文档不存在")
		return
	}
	if err != nil {
		fail(w, 500, "无法恢复文档")
		return
	}
	respond(w, 200, d)
}

// restore is idempotent; the caller holds importMu.
func (s *Server) restore(id string) (Document, error) {
	d, err := s.Store.Document(id)
	if err != nil || d.DeletedAt == "" {
		return d, err
	}
	if _, err = s.Store.DB.Exec("UPDATE documents SET deleted_at='' WHERE id=?", id); err != nil {
		return d, err
	}
	// A task that was starting when the document moved to the trash may have left "running".
	if p, e := s.Store.processing(id); e == nil && (p.Status == "running" || (p.Translating != nil && p.Translating.Status == "running")) {
		s.requeueInterrupted(id, "继续上次的处理")
	}
	return s.Store.Document(id)
}

func (s *Server) trashList(w http.ResponseWriter, r *http.Request) {
	library := r.URL.Query().Get("library")
	if !validLibrary(library) {
		fail(w, 400, "未知书库")
		return
	}
	docs, err := s.Store.TrashedDocuments(library)
	if err != nil {
		fail(w, 500, "无法读取回收站")
		return
	}
	respond(w, 200, docs)
}

// A session can span many documents. Only remove the questions, answers and
// run journals whose own snapshot names this document, never the session.
func removeFocusedTurns(ctx context.Context, tx *sql.Tx, documentID string) error {
	if _, err := tx.ExecContext(ctx, "DELETE FROM chat_runs WHERE json_extract(body,'$.documentId')=?", documentID); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "DELETE FROM messages WHERE document_id=?", documentID)
	return err
}

func (s *Server) emptyTrash(w http.ResponseWriter, r *http.Request) {
	library := r.URL.Query().Get("library")
	if !validLibrary(library) {
		fail(w, 400, "未知书库")
		return
	}
	s.importMu.Lock()
	defer s.importMu.Unlock()
	defer s.Store.drainAttachmentCleanup()
	docs, err := s.Store.TrashedDocuments(library)
	if err != nil {
		fail(w, 500, "无法读取回收站")
		return
	}
	removed := 0
	for _, d := range docs {
		if status, message := s.purgeDocumentWithChat(r.Context(), d.ID, r.URL.Query().Get("clearChat") == "true", true); message != "" {
			respond(w, status, map[string]any{"error": message, "removed": removed})
			return
		}
		removed++
	}
	respond(w, 200, map[string]int{"removed": removed})
}
