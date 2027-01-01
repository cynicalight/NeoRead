package neoread

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
)

const libraryRevisionHeader = "X-NeoRead-Library-Revision"

var errLibraryPreferencesChanged = errors.New("书库设置已更新，请重试")

// Derive the revision from the stored JSON so edits made by tag renames,
// imports and older clients are visible without maintaining a second key.
func libraryRevision(value string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(value)))
}

// Check and write in the same transaction, including folder migrations.
// Clients predating the revision header may still save unconditionally.
func saveLibrarySnapshot(tx *sql.Tx, value, expected string) error {
	if expected != "" {
		var current string
		if err := tx.QueryRow(`SELECT COALESCE((SELECT value FROM settings WHERE key='preferences:library'),'{}')`).Scan(&current); err != nil {
			return err
		}
		if libraryRevision(current) != expected {
			return errLibraryPreferencesChanged
		}
	}
	_, err := tx.Exec("INSERT INTO settings VALUES('preferences:library',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", value)
	return err
}

func (s *Server) saveLibraryPreferences(w http.ResponseWriter, r *http.Request, data []byte) {
	tx, err := s.Store.DB.Begin()
	if err != nil {
		fail(w, 500, "偏好保存失败")
		return
	}
	defer tx.Rollback()
	err = saveLibrarySnapshot(tx, string(data), r.Header.Get(libraryRevisionHeader))
	if errors.Is(err, errLibraryPreferencesChanged) {
		fail(w, 409, err.Error())
		return
	}
	if err != nil || tx.Commit() != nil {
		fail(w, 500, "偏好保存失败")
		return
	}
	w.Header().Set(libraryRevisionHeader, libraryRevision(string(data)))
	respond(w, 200, json.RawMessage(data))
}
