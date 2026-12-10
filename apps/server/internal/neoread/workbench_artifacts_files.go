package neoread

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"
)

const workbenchArtifactCopyLimit = 16 << 20

var (
	errWorkbenchArtifactMissing  = errors.New("成果文件已不可用")
	errWorkbenchArtifactChanged  = errors.New("工作区中的原文件已变化")
	errWorkbenchArtifactNotFile  = errors.New("此成果不是文件")
	errWorkbenchArtifactTooLarge = errors.New("文件超过 16 MiB，无法保存本地副本")
)

func failWorkbenchArtifact(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, sql.ErrNoRows):
		fail(w, 404, "成果不存在")
	case errors.Is(err, errWorkbenchArtifactMissing):
		fail(w, 404, errWorkbenchArtifactMissing.Error())
	case errors.Is(err, errWorkbenchArtifactChanged):
		fail(w, 409, errWorkbenchArtifactChanged.Error())
	case errors.Is(err, errWorkbenchArtifactNotFile):
		fail(w, 409, errWorkbenchArtifactNotFile.Error())
	case errors.Is(err, errWorkbenchArtifactTooLarge):
		fail(w, 413, errWorkbenchArtifactTooLarge.Error())
	default:
		fail(w, 500, "无法读取或保存成果")
	}
}

func openWorkbenchArtifactRoot(directory string) (*os.Root, error) {
	if !filepath.IsAbs(directory) || filepath.Clean(directory) != directory {
		return nil, errWorkbenchArtifactMissing
	}
	base := filepath.VolumeName(directory) + string(filepath.Separator)
	root, err := os.OpenRoot(base)
	if err != nil {
		return nil, errWorkbenchArtifactMissing
	}
	if directory != base {
		for part := range strings.SplitSeq(filepath.ToSlash(directory[len(base):]), "/") {
			child, err := openWorkbenchArtifactDir(root, part)
			root.Close()
			if err != nil {
				return nil, err
			}
			root = child
		}
	}
	return root, nil
}

func openWorkbenchArtifactDir(parent *os.Root, name string) (*os.Root, error) {
	before, err := parent.Lstat(name)
	if err != nil || !before.IsDir() {
		return nil, errWorkbenchArtifactMissing
	}
	child, err := parent.OpenRoot(name)
	if err != nil {
		return nil, errWorkbenchArtifactMissing
	}
	after, err := child.Stat(".")
	if err != nil || !os.SameFile(before, after) {
		child.Close()
		return nil, errWorkbenchArtifactMissing
	}
	return child, nil
}

// Walk using root handles one component at a time. The checks reject even
// in-workspace symlinks; Root prevents an escape if a name is swapped between
// inspection and open, and SameFile binds each open to the inspected node.
func openWorkspaceArtifactPath(root *os.Root, name string) (*os.File, os.FileInfo, error) {
	if !fs.ValidPath(name) || name == "." || strings.ContainsAny(name, "\\:\x00") {
		return nil, nil, errWorkbenchArtifactMissing
	}
	if _, err := filepath.Localize(name); err != nil {
		return nil, nil, errWorkbenchArtifactMissing
	}
	current := root
	defer func() {
		if current != root {
			current.Close()
		}
	}()
	for dir, remaining, nested := strings.Cut(name, "/"); nested; dir, remaining, nested = strings.Cut(name, "/") {
		child, err := openWorkbenchArtifactDir(current, dir)
		if err != nil {
			return nil, nil, err
		}
		if current != root {
			current.Close()
		}
		current, name = child, remaining
	}
	before, err := current.Lstat(name)
	if err != nil || !before.Mode().IsRegular() {
		return nil, nil, errWorkbenchArtifactMissing
	}
	// The existing read flags also avoid a FIFO swap blocking OpenFile on Unix.
	f, err := current.OpenFile(name, os.O_RDONLY|skillReadFlags, 0)
	if err != nil {
		return nil, nil, errWorkbenchArtifactMissing
	}
	after, err := f.Stat()
	if err != nil || !after.Mode().IsRegular() || !os.SameFile(before, after) {
		f.Close()
		return nil, nil, errWorkbenchArtifactMissing
	}
	return f, after, nil
}

func workbenchArtifactFilename(name string) string {
	name = strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return -1
		}
		return r
	}, name))
	if name == "" || name == "." || name == ".." {
		return "成果文件"
	}
	return name
}

func workbenchArtifactMediaType(f *os.File, filename string) (string, error) {
	var sample [512]byte
	n, err := f.ReadAt(sample[:], 0)
	if err != nil && !errors.Is(err, io.EOF) {
		return "", err
	}
	switch http.DetectContentType(sample[:n]) {
	case "application/pdf":
		return "application/pdf", nil
	case "image/png":
		return "image/png", nil
	case "image/jpeg":
		return "image/jpeg", nil
	case "image/gif":
		return "image/gif", nil
	case "image/webp":
		return "image/webp", nil
	case "text/plain; charset=utf-8":
		switch strings.ToLower(filepath.Ext(filename)) {
		case ".md", ".markdown":
			return "text/markdown", nil
		case ".txt", ".csv", ".tsv", ".log", ".json":
			return "text/plain", nil
		}
	}
	return "application/octet-stream", nil
}

func workbenchArtifactDigest(ctx context.Context, f *os.File, size int64) (string, error) {
	digest := sha256.New()
	reader := io.NewSectionReader(f, 0, size)
	var read int64
	var buffer [32 << 10]byte
	for {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		n, err := reader.Read(buffer[:])
		if n > 0 {
			read += int64(n)
			_, _ = digest.Write(buffer[:n])
		}
		if errors.Is(err, io.EOF) {
			if read != size {
				return "", errWorkbenchArtifactChanged
			}
			return hex.EncodeToString(digest.Sum(nil)), nil
		}
		if err != nil {
			return "", err
		}
	}
}

func (a storedWorkbenchArtifact) matchesWorkbenchFile(info os.FileInfo) bool {
	return info.Mode().IsRegular() && info.Size() == *a.Size && info.ModTime().UTC().Format(time.RFC3339Nano) == a.modifiedAt
}

func (s *Store) openWorkbenchArtifactFile(ctx context.Context, a storedWorkbenchArtifact, verifyContent bool) (*os.File, error) {
	var directory string
	err := s.DB.QueryRowContext(ctx, "SELECT directory FROM chat_workspace_registry WHERE id=?", a.WorkspaceID).Scan(&directory)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errWorkbenchArtifactMissing
	}
	if err != nil {
		return nil, err
	}
	root, err := openWorkbenchArtifactRoot(directory)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	return a.openWorkspaceFile(ctx, root, verifyContent)
}

func (a storedWorkbenchArtifact) openWorkspaceFile(ctx context.Context, root *os.Root, verifyContent bool) (*os.File, error) {
	f, info, err := openWorkspaceArtifactPath(root, a.relativePath)
	if err != nil {
		return nil, err
	}
	if !a.matchesWorkbenchFile(info) {
		f.Close()
		return nil, errWorkbenchArtifactChanged
	}
	mediaType, err := workbenchArtifactMediaType(f, a.Filename)
	if err != nil {
		f.Close()
		return nil, errWorkbenchArtifactMissing
	}
	if mediaType != a.MediaType {
		f.Close()
		return nil, errWorkbenchArtifactChanged
	}
	if verifyContent {
		digest, err := workbenchArtifactDigest(ctx, f, *a.Size)
		if err != nil || digest != a.sha256 {
			f.Close()
			if err != nil {
				return nil, err
			}
			return nil, errWorkbenchArtifactChanged
		}
		after, err := f.Stat()
		if err != nil || !a.matchesWorkbenchFile(after) {
			f.Close()
			return nil, errWorkbenchArtifactChanged
		}
	}
	return f, nil
}

func (c *chatInput) verifyWorkbenchFiles(ctx context.Context) error {
	var root *os.Root
	for _, draft := range c.artifactDrafts {
		if draft.file == nil {
			continue
		}
		if root == nil {
			var err error
			root, err = openWorkbenchArtifactRoot(c.WorkDirectory)
			if err != nil {
				return err
			}
			defer root.Close()
		}
		f, err := draft.file.stored().openWorkspaceFile(ctx, root, true)
		if err != nil {
			return err
		}
		f.Close()
	}
	return nil
}

func (s *Server) downloadWorkbenchArtifact(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	a, err := s.Store.readWorkbenchArtifact(ctx, r.PathValue("artifact"))
	if err != nil {
		failWorkbenchArtifact(w, err)
		return
	}
	if a.Kind != "file" {
		failWorkbenchArtifact(w, errWorkbenchArtifactNotFile)
		return
	}
	var reader io.ReadSeeker
	if a.SavedCopy {
		var content []byte
		if err := s.Store.DB.QueryRowContext(ctx, "SELECT content FROM workbench_artifact_copies WHERE artifact_id=?", a.ID).Scan(&content); err != nil {
			failWorkbenchArtifact(w, err)
			return
		}
		reader = bytes.NewReader(content)
	} else {
		f, err := s.Store.openWorkbenchArtifactFile(ctx, a, true)
		if err != nil {
			failWorkbenchArtifact(w, err)
			return
		}
		defer f.Close()
		reader = io.NewSectionReader(f, 0, *a.Size)
	}
	w.Header().Set("Content-Type", a.MediaType)
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": a.Filename}))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	http.ServeContent(w, r, a.Filename, time.Time{}, reader)
}

func (s *Server) copyWorkbenchArtifact(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	started := time.Now()
	a, err := s.Store.copyWorkbenchArtifactFile(ctx, r.PathValue("artifact"))
	level, outcome, reason := slog.LevelInfo, "completed", ""
	switch {
	case err == nil:
	case ctx.Err() != nil:
		outcome, reason = "cancelled", "request_cancelled"
	case errors.Is(err, sql.ErrNoRows):
		level, outcome, reason = slog.LevelWarn, "failed", "artifact_not_found"
	case errors.Is(err, errWorkbenchArtifactMissing):
		level, outcome, reason = slog.LevelWarn, "failed", "source_unavailable"
	case errors.Is(err, errWorkbenchArtifactChanged):
		level, outcome, reason = slog.LevelWarn, "failed", "source_changed"
	case errors.Is(err, errWorkbenchArtifactNotFile):
		level, outcome, reason = slog.LevelWarn, "failed", "not_file"
	case errors.Is(err, errWorkbenchArtifactTooLarge):
		level, outcome, reason = slog.LevelWarn, "failed", "copy_size_limit"
	default:
		level, outcome, reason = slog.LevelError, "failed", "storage"
	}
	s.diagnosticEvent(level, "workbench.artifact.copy", "requestId", requestID(ctx), "phase", outcome, "reasonCode", reason, "durationMs", time.Since(started).Milliseconds())
	if err != nil {
		failWorkbenchArtifact(w, err)
		return
	}
	respond(w, 200, a)
}

func (s *Store) copyWorkbenchArtifactFile(ctx context.Context, artifactID string) (workbenchArtifactDetail, error) {
	a, err := s.readWorkbenchArtifact(ctx, artifactID)
	if err != nil {
		return a.workbenchArtifactDetail, err
	}
	if a.Kind != "file" {
		return a.workbenchArtifactDetail, errWorkbenchArtifactNotFile
	}
	if !a.SavedCopy {
		if *a.Size > workbenchArtifactCopyLimit {
			return a.workbenchArtifactDetail, errWorkbenchArtifactTooLarge
		}
		f, err := s.openWorkbenchArtifactFile(ctx, a, false)
		if err != nil {
			return a.workbenchArtifactDetail, err
		}
		defer f.Close()
		content := make([]byte, *a.Size)
		if _, err := io.ReadFull(f, content); err != nil {
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				return a.workbenchArtifactDetail, errWorkbenchArtifactChanged
			}
			return a.workbenchArtifactDetail, errWorkbenchArtifactMissing
		}
		info, err := f.Stat()
		digest := sha256.Sum256(content)
		if err != nil || !a.matchesWorkbenchFile(info) || hex.EncodeToString(digest[:]) != a.sha256 {
			return a.workbenchArtifactDetail, errWorkbenchArtifactChanged
		}
		if _, err := s.DB.ExecContext(ctx, "INSERT INTO workbench_artifact_copies(artifact_id,content) VALUES(?,?) ON CONFLICT(artifact_id) DO NOTHING", a.ID, content); err != nil {
			return a.workbenchArtifactDetail, err
		}
	}
	a.Available, a.SavedCopy = true, true
	return a.workbenchArtifactDetail, nil
}
