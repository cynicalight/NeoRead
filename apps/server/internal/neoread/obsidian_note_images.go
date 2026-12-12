package neoread

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
)

var errObsidianImagePublishUnsupported = errors.New("filesystem does not support atomic image publication")

// Publish managed images before writing the Markdown that references them.
// Caller holds importMu, so the registered blobs cannot be purged while copying.
func (s *Server) syncObsidianNoteImages(vault, notePath, markdown string) error {
	if _, _, body, ok := splitYAMLFrontmatter(markdown); ok {
		markdown = body
	}
	var assets *os.Root
	for _, name := range markdownNoteImageNames(markdown) {
		file, _, err := s.openNoteImageLocked(name)
		if errors.Is(err, errUnregisteredNoteImage) {
			// A Vault note may already use this naming convention for its own images.
			continue
		}
		if err != nil {
			return err
		}
		data, err := io.ReadAll(io.LimitReader(file, maxNoteImageBytes+1))
		file.Close()
		if err != nil {
			return err
		}
		if len(data) > maxNoteImageBytes {
			return errors.New("note image exceeds size limit")
		}
		if assets == nil {
			assets, err = openObsidianNoteAssets(vault, notePath)
			if err != nil {
				return err
			}
			defer assets.Close()
		}
		if err := publishObsidianNoteImage(assets, name, data); err != nil {
			return err
		}
	}
	return nil
}

func openObsidianNoteAssets(vault, notePath string) (*os.Root, error) {
	root, err := os.OpenRoot(vault)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	noteDir, err := filepath.Rel(vault, filepath.Dir(notePath))
	if err != nil {
		return nil, err
	}
	note, err := root.OpenRoot(noteDir)
	if err != nil {
		return nil, err
	}
	defer note.Close()
	if err := note.Mkdir("assets", 0755); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	info, err := note.Lstat("assets")
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, os.ErrExist
	}
	assets, err := note.OpenRoot("assets")
	if err != nil {
		return nil, err
	}
	if opened, err := assets.Stat("."); err != nil || !os.SameFile(info, opened) {
		assets.Close()
		return nil, os.ErrExist
	}
	return assets, nil
}

func publishObsidianNoteImage(assets *os.Root, name string, data []byte) error {
	info, err := assets.Lstat(name)
	if errors.Is(err, os.ErrNotExist) {
		temp := ".neoread-image-" + id()
		file, createErr := assets.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
		if createErr != nil {
			return createErr
		}
		defer assets.Remove(temp)
		if _, err = file.Write(data); err == nil {
			err = file.Sync()
		}
		if err := errors.Join(err, file.Close()); err != nil {
			return err
		}
		if err := publishNewObsidianNoteImage(assets, temp, name); !errors.Is(err, os.ErrExist) {
			return err
		}
		info, err = assets.Lstat(name)
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() != int64(len(data)) {
		return os.ErrExist
	}
	file, err := assets.Open(name)
	if err != nil {
		return err
	}
	defer file.Close()
	if opened, err := file.Stat(); err != nil || !os.SameFile(info, opened) {
		return os.ErrExist
	}
	current, err := io.ReadAll(io.LimitReader(file, int64(len(data))+1))
	if err != nil {
		return err
	}
	if !bytes.Equal(data, current) {
		return os.ErrExist
	}
	return nil
}

// Both names are single components: temp is generated locally and name passed
// parseNoteImageName. Publish only complete bytes, even when another writer
// creates the destination after our Lstat.
func publishNewObsidianNoteImage(assets *os.Root, temp, name string) error {
	if !filepath.IsLocal(temp) || filepath.Base(temp) != temp ||
		!filepath.IsLocal(name) || filepath.Base(name) != name {
		return os.ErrInvalid
	}
	dir, err := assets.Open(".")
	if err == nil {
		err = renameObsidianNoteImageNoReplace(dir, temp, name)
		dir.Close()
	}
	if err == nil || errors.Is(err, os.ErrExist) {
		return err
	}
	// Some filesystems or kernels lack no-replace rename but support hard links.
	if linkErr := assets.Link(temp, name); linkErr != nil {
		if errors.Is(err, errors.ErrUnsupported) && errors.Is(linkErr, errors.ErrUnsupported) {
			return errObsidianImagePublishUnsupported
		}
		return errors.Join(err, linkErr)
	}
	return nil
}
