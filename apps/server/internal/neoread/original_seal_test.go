package neoread

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// writeOriginal replaces a read-only original in tests that simulate a
// changed file.
func writeOriginal(path string, data []byte) error {
	if err := os.Chmod(path, 0o600); err != nil {
		return err
	}
	return os.WriteFile(path, data, 0o600)
}

func TestSealOriginalsSealsFilesButNotLinkTargets(t *testing.T) {
	s := testServer(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	add := func(name string) Document {
		sum := sha256.Sum256([]byte(name))
		d := Document{ID: hex.EncodeToString(sum[:16]), Type: "pdf"}
		_, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library) VALUES(?,'pdf','t','',1,'2026','','papers')`, d.ID)
		check(err)
		return d
	}
	stored, linked := add("stored"), add("linked")
	check(os.WriteFile(s.Store.File(stored), []byte("%PDF stored"), 0o600))
	other := filepath.Join(t.TempDir(), "other.pdf")
	check(os.WriteFile(other, []byte("%PDF other"), 0o600))
	check(os.Symlink(other, s.Store.File(linked)))

	s.sealOriginals(t.Context())

	info, err := os.Stat(s.Store.File(stored))
	check(err)
	if info.Mode().Perm()&0o222 != 0 {
		t.Fatalf("original left writable: %v", info.Mode())
	}
	if info, err = os.Stat(other); err != nil || info.Mode().Perm()&0o222 == 0 {
		t.Fatalf("link target was sealed: %v %v", info, err)
	}
	// Deleting a document still removes its read-only original.
	if status, msg := s.purgeDocument(t.Context(), stored.ID); status != 204 {
		t.Fatalf("delete returned %d %s", status, msg)
	}
	if _, err = os.Stat(s.Store.File(stored)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("sealed original not removed: %v", err)
	}
}
