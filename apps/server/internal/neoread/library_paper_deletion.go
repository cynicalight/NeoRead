package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
)

const maxLibraryPaperDeletions = 50

type libraryPaperDeletion struct {
	DocumentID string `json:"documentId"`
	Title      string `json:"title"`
	CreatedAt  string `json:"createdAt"`
}

func (s *Store) planLibraryPaperDeletions(ctx context.Context, ids, scope []string) ([]libraryPaperDeletion, error) {
	if len(ids) == 0 || len(ids) > maxLibraryPaperDeletions {
		return nil, invalidLibraryArgs("invalid_paper_deletion_count", "请提供 1 至 50 个准确的论文 ID。")
	}
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		if id == "" || len(scope) != 0 && !slices.Contains(scope, id) {
			return nil, libraryDocumentNotFound()
		}
		if seen[id] {
			return nil, invalidLibraryArgs("duplicate_paper_deletion", "同一篇论文只能列入回收站计划一次。")
		}
		seen[id] = true
	}

	readFailed := libraryFailure("resolve_document", "document_lookup_failed", "无法从书库读取文档资料。")
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, readFailed
	}
	defer tx.Rollback()
	papers := make([]libraryPaperDeletion, 0, len(ids))
	for _, id := range ids {
		paper := libraryPaperDeletion{DocumentID: id}
		err := tx.QueryRowContext(ctx, `SELECT title,created_at FROM documents WHERE id=? AND library='papers' AND deleted_at=''`, id).
			Scan(&paper.Title, &paper.CreatedAt)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, libraryDocumentNotFound()
		}
		if err != nil {
			return nil, readFailed
		}
		papers = append(papers, paper)
	}
	return papers, nil
}

// The caller holds importMu and documentMu. Invoke the callback only after
// commit succeeds, with documentMu released and importMu still held.
func (s *Server) applyLibraryPaperDeletions(ctx context.Context, tx *sql.Tx, papers []libraryPaperDeletion) (func(), error) {
	const conflict = libraryFolderPlanConflict("paper_deletion_changed")
	const library = "papers"
	work := make([]trashWork, 0, len(papers))
	affected := libraryFolderCatalog{byKey: make(map[string]int)}
	for _, paper := range papers {
		id := paper.DocumentID
		if s.deletingDocuments[id] {
			return nil, conflict
		}
		var title, createdAt string
		var processing, memberships []byte
		err := tx.QueryRowContext(ctx, `SELECT d.title,d.created_at,p.body,d.folders FROM documents d
			LEFT JOIN document_processing p ON p.document_id=d.id
			WHERE d.id=? AND d.library=? AND d.deleted_at=''`, id, library).Scan(&title, &createdAt, &processing, &memberships)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, conflict
		}
		if err != nil {
			return nil, err
		}
		if title != paper.Title || createdAt != paper.CreatedAt {
			return nil, conflict
		}
		var folders []string
		if err := json.Unmarshal(memberships, &folders); err != nil {
			return nil, err
		}
		for _, folder := range folders {
			if validImportFolder(folder) {
				affected.add(folder, 0)
			}
		}
		var p Processing
		interrupted := len(processing) != 0 && json.Unmarshal(processing, &p) == nil &&
			(p.Status == "running" || p.Translating != nil && p.Translating.Status == "running")
		work = append(work, s.snapshotTrashWork(id, interrupted))
	}
	var before libraryFolderCatalog
	if len(affected.entries) != 0 {
		var err error
		before, err = readLibraryFolderCatalog(ctx, tx, library, nil, false)
		if err != nil {
			return nil, err
		}
	}
	deletedAt := now()
	for _, paper := range papers {
		if _, err := tx.ExecContext(ctx, `UPDATE documents SET deleted_at=? WHERE id=?`, deletedAt, paper.DocumentID); err != nil {
			return nil, err
		}
	}
	if len(affected.entries) != 0 {
		// The catalog ignores trashed papers. Persist only the inferred paths
		// that would otherwise disappear, retaining their pre-Trash spelling.
		after, err := readLibraryFolderCatalog(ctx, tx, library, nil, false)
		if err != nil {
			return nil, err
		}
		categories := after.prefs
		for _, entry := range affected.entries {
			if after.path(entry.Path) == "" {
				categories = append(categories, before.path(entry.Path))
			}
		}
		if len(categories) != len(after.prefs) {
			if err := saveLibraryFolderPlanCreates(ctx, tx, library, categories); err != nil {
				return nil, err
			}
		}
	}
	return func() { s.stopTrashWork(ctx, work) }, nil
}
