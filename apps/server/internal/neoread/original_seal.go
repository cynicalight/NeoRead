package neoread

import (
	"context"
	"log/slog"
	"os"
)

// A document ID is the SHA-256 prefix of the bytes that were imported. After
// that it only names the document: nothing compares an original with its ID
// again, and one edited outside NeoRead stays usable as it is.

// sealOriginal stores an original read-only so editors such as Preview or
// Acrobat do not save over it by accident. It is not a lock: users can change
// the mode. Removal is unaffected; Go's os.Remove clears the Windows
// read-only attribute before deleting.
func (s *Server) sealOriginal(path string) {
	st, err := os.Lstat(path)
	if err != nil || !st.Mode().IsRegular() || st.Mode().Perm()&0o222 == 0 {
		return
	}
	if err = os.Chmod(path, 0o444); err != nil {
		s.diagnosticEvent(slog.LevelWarn, "original.seal_failed", "errorCode", errorKind(err))
	}
}

// sealOriginals runs once per start for originals stored before sealing
// existed or written by a path that does not seal.
func (s *Server) sealOriginals(ctx context.Context) {
	rows, err := s.Store.DB.QueryContext(ctx, "SELECT id,type FROM documents")
	if err != nil {
		if ctx.Err() == nil {
			s.diagnosticEvent(slog.LevelWarn, "original.seal_failed", "errorCode", errorKind(err))
		}
		return
	}
	var docs []Document
	for rows.Next() {
		var d Document
		if err = rows.Scan(&d.ID, &d.Type); err != nil {
			break
		}
		docs = append(docs, d)
	}
	rows.Close()
	if err == nil {
		err = rows.Err()
	}
	if err != nil {
		if ctx.Err() == nil {
			s.diagnosticEvent(slog.LevelWarn, "original.seal_failed", "errorCode", errorKind(err))
		}
		return
	}
	for _, d := range docs {
		if ctx.Err() != nil {
			return
		}
		s.sealOriginal(s.Store.File(d))
	}
}
