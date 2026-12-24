package neoread

import (
	"database/sql"
	"errors"
	"net/http"
)

const maxRelations = 100

// relationPair orders two document IDs the way document_relations stores them.
func relationPair(x, y string) (string, string) {
	if x < y {
		return x, y
	}
	return y, x
}

// relateDocuments links two documents as related; the link shows on both.
func (s *Server) relateDocuments(w http.ResponseWriter, r *http.Request) {
	id, other := r.PathValue("id"), r.PathValue("other")
	if id == other {
		fail(w, 400, "不能关联自己")
		return
	}
	// Keep both limit checks and the insert in the same SQLite transaction.
	tx, err := s.Store.DB.BeginTx(r.Context(), nil)
	if err != nil {
		fail(w, 500, "关联保存失败")
		return
	}
	defer tx.Rollback()
	var active int
	if err = tx.QueryRow("SELECT COUNT(*) FROM documents WHERE id IN (?,?) AND deleted_at=''", id, other).Scan(&active); err == nil {
		if active != 2 {
			fail(w, 404, "文档不存在")
			return
		}
		err = insertRelation(tx, id, other)
	}
	if errors.Is(err, errRelationLimit) {
		fail(w, 400, err.Error())
		return
	}
	if err != nil || tx.Commit() != nil {
		fail(w, 500, "关联保存失败")
		return
	}
	s.respondDocument(w, id)
}

var errRelationLimit = errors.New("每篇最多关联 100 篇")

// Duplicates are idempotent even at the limit. Trashed links still count.
func insertRelation(tx *sql.Tx, id, other string) error {
	a, b := relationPair(id, other)
	var existing bool
	var left, right int
	err := tx.QueryRow(`SELECT
		EXISTS(SELECT 1 FROM document_relations WHERE a=?1 AND b=?2),
		(SELECT COUNT(*) FROM document_relations WHERE a=?1 OR b=?1),
		(SELECT COUNT(*) FROM document_relations WHERE a=?2 OR b=?2)`, a, b).Scan(&existing, &left, &right)
	if err != nil || existing {
		return err
	}
	if left >= maxRelations || right >= maxRelations {
		return errRelationLimit
	}
	_, err = tx.Exec("INSERT INTO document_relations VALUES(?,?,?)", a, b, now())
	return err
}

func (s *Server) unrelateDocuments(w http.ResponseWriter, r *http.Request) {
	a, b := relationPair(r.PathValue("id"), r.PathValue("other"))
	if _, err := s.Store.DB.Exec("DELETE FROM document_relations WHERE a=? AND b=?", a, b); err != nil {
		fail(w, 500, "关联删除失败")
		return
	}
	s.respondDocument(w, r.PathValue("id"))
}

func (s *Server) respondDocument(w http.ResponseWriter, id string) {
	d, err := s.Store.Document(id)
	if err != nil {
		fail(w, 404, "文档不存在")
		return
	}
	respond(w, 200, d)
}
