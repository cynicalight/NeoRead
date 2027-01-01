//go:build darwin || linux

package neoread

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
)

func TestImportUsesTagsRenamedWhileHashing(t *testing.T) {
	s := testServer(t)
	const original = `{"papers":{"smartCategories":[{"id":"review","tags":["Draft"]}]}}`
	if w := request(t, s, "PUT", "/api/preferences/library", strings.NewReader(original)); w.Code != http.StatusOK {
		t.Fatal(w.Body.String())
	}
	existing := uploadToFolder(t, s, "existing.pdf", testPDF(1), "papers", "", "review")
	if existing.Code != http.StatusCreated {
		t.Fatal(existing.Body.String())
	}
	existingID := decodeBody[Document](t, existing.Body.Bytes()).ID

	// Pause the staged file's first read after category validation. Later PDF
	// checks open the same path again and see the complete regular file.
	staged := filepath.Join(t.TempDir(), "upload")
	if err := syscall.Mkfifo(staged, 0600); err != nil {
		t.Fatal(err)
	}
	var doc Document
	var status int
	var importErr error
	done := make(chan struct{})
	go func() {
		defer close(done)
		doc, status, importErr = s.importFileToCategory(t.Context(), staged, "paper.pdf", "papers", false, "", "review")
	}()
	var writer *os.File
	waitFor(t, func() bool {
		var err error
		writer, err = os.OpenFile(staged, os.O_WRONLY|syscall.O_NONBLOCK, 0)
		if err != nil && !errors.Is(err, syscall.ENXIO) {
			t.Fatal(err)
		}
		return err == nil
	})
	defer func() {
		os.Remove(staged)
		writer.Close()
		<-done
	}()
	if err := os.Remove(staged); err != nil {
		t.Fatal(err)
	}
	pdf := testPDF(2)
	if err := os.WriteFile(staged, pdf, 0600); err != nil {
		t.Fatal(err)
	}
	rename := fmt.Sprintf(`{"from":"Draft","to":"Final","expectedDocumentIds":[%q],"preferences":{"smartCategories":[{"id":"review","tags":["Final"]}]}}`, existingID)
	if w := request(t, s, "POST", "/api/libraries/papers/tags", strings.NewReader(rename)); w.Code != http.StatusOK {
		t.Fatal(w.Body.String())
	}
	if _, err := writer.Write(pdf); err != nil {
		t.Fatal(err)
	}
	writer.Close()
	<-done
	if importErr != nil || status != http.StatusCreated {
		t.Fatalf("import: %d %v", status, importErr)
	}
	saved, err := s.Store.Document(doc.ID)
	if err != nil || !slices.Equal(saved.Tags, []string{"Final"}) {
		t.Fatalf("persisted tags = %v, want [Final]: %v", saved.Tags, err)
	}
}
