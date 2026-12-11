package neoread

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strings"
)

const maxFolderPlanDeletions = 20

// Use folded paths before checking the slash boundary. Equal-folded Unicode
// names can have different byte lengths in their original spellings.
type libraryFolderDeletionRoots []string

func (roots libraryFolderDeletionRoots) matches(key string) uint32 {
	var matches uint32
	for i, root := range roots {
		if key == root || len(key) > len(root) && key[len(root)] == '/' && strings.HasPrefix(key, root) {
			matches |= 1 << i
		}
	}
	return matches
}

func (s *Store) planLibraryFolderDeletions(ctx context.Context, library string, paths, scope []string) ([]libraryFolderSummary, string, error) {
	if !validLibrary(library) {
		return nil, "", invalidLibraryArgs("invalid_library", "请选择图书库或论文库。")
	}
	if len(scope) != 0 {
		return nil, "", invalidLibraryArgs("folder_deletion_requires_library_scope", "删除文件夹会影响整个文件夹树，不能在限定文档范围时拟定。")
	}
	if len(paths) == 0 || len(paths) > maxFolderPlanDeletions {
		return nil, "", invalidLibraryArgs("invalid_folder_deletion_count", "一次请选择 1 至 20 个要删除的文件夹。")
	}
	roots := make(libraryFolderDeletionRoots, 0, len(paths))
	for _, path := range paths {
		if !validFolderPlanPath(path) {
			return nil, "", invalidLibraryArgs("invalid_folder_path", "文件夹路径无效，请用斜杠分隔各级名称，总长不超过 40 个字符。")
		}
		key := libraryFolderKey(path)
		if slices.Contains(roots, key) {
			return nil, "", invalidLibraryArgs("duplicate_folder_deletion", "同一个文件夹只能列入删除计划一次。")
		}
		roots = append(roots, key)
	}

	readFailed := libraryFailure("read_folders", "folder_catalog_read_failed", "无法读取书库文件夹。")
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, "", readFailed
	}
	defer tx.Rollback()
	catalog, err := readLibraryFolderCatalog(ctx, tx, library, nil, false)
	if err != nil {
		return nil, "", readFailed
	}
	folders := make([]libraryFolderSummary, len(paths))
	for i, key := range roots {
		n, ok := catalog.byKey[key]
		if !ok {
			return nil, "", invalidLibraryArgs("folder_deletion_target_not_found", "要删除的文件夹不存在，请先列出文件夹并使用完整路径。")
		}
		folders[i].Path = catalog.entries[n].Path
	}
	state, err := readLibraryFolderDeletionState(ctx, tx, library, folders, roots, catalog.prefs, false)
	if err != nil {
		return nil, "", readFailed
	}
	for i := range folders {
		folders[i].DocumentCount = state.counts[i]
	}
	return folders, state.snapshot, nil
}

type libraryFolderDeletionUpdate struct {
	id      string
	folders []string
}

type libraryFolderDeletionState struct {
	snapshot string
	counts   [maxFolderPlanDeletions]int
	updates  []libraryFolderDeletionUpdate
	parents  []string
}

func readLibraryFolderDeletionState(ctx context.Context, tx *sql.Tx, library string, folders []libraryFolderSummary, roots libraryFolderDeletionRoots, categories []string, collect bool) (libraryFolderDeletionState, error) {
	var state libraryFolderDeletionState
	digest := sha256.New()
	enc := json.NewEncoder(digest)
	paths := make([]string, len(folders))
	for i, folder := range folders {
		paths[i] = folder.Path
	}
	if err := enc.Encode(struct {
		Library string
		Paths   []string
	}{library, paths}); err != nil {
		return state, err
	}

	var parents map[string]string
	if collect {
		// An implicit parent is still a folder. Save it as an empty category
		// if no surviving category or live membership keeps it visible.
		parents = make(map[string]string)
		for _, folder := range folders {
			parent := libraryFolderParent(folder.Path)
			if key := libraryFolderKey(parent); parent != "" && roots.matches(key) == 0 {
				parents[key] = parent
			}
		}
	}
	keepParent := func(key string) {
		for len(parents) != 0 && key != "" {
			delete(parents, key)
			key = libraryFolderParent(key)
		}
	}
	var affectedCategories []string
	for _, path := range categories {
		key := libraryFolderKey(path)
		if roots.matches(key) != 0 {
			affectedCategories = append(affectedCategories, path)
		} else if len(parents) != 0 && validImportFolder(path) {
			keepParent(key)
		}
	}
	if err := enc.Encode(affectedCategories); err != nil {
		return state, err
	}

	rows, err := tx.QueryContext(ctx, `SELECT id,deleted_at='',folders FROM documents WHERE library=? AND folders<>'[]' ORDER BY id`, library)
	if err != nil {
		return state, err
	}
	defer rows.Close()
	var affected []string
	for rows.Next() {
		var id string
		var live bool
		var raw []byte
		if err := rows.Scan(&id, &live, &raw); err != nil {
			return state, err
		}
		var memberships []string
		if err := json.Unmarshal(raw, &memberships); err != nil {
			return state, err
		}
		affected = affected[:0]
		kept := memberships[:0]
		var hits uint32
		for _, path := range memberships {
			key := libraryFolderKey(path)
			if matches := roots.matches(key); matches != 0 {
				hits |= matches
				affected = append(affected, path)
				continue
			}
			if collect {
				kept = append(kept, path)
				if live && len(parents) != 0 && validImportFolder(path) {
					keepParent(key)
				}
			}
		}
		if hits == 0 {
			continue
		}
		// Only affected memberships are reviewed; unrelated edits can survive
		// approval. Include trash so a later restore cannot revive a folder.
		if err := enc.Encode(struct {
			ID          string
			Live        bool
			Memberships []string
		}{id, live, affected}); err != nil {
			return state, err
		}
		if collect {
			state.updates = append(state.updates, libraryFolderDeletionUpdate{id, kept})
		} else if live {
			for i := range roots {
				if hits&(1<<i) != 0 {
					state.counts[i]++
				}
			}
		}
	}
	if err := rows.Err(); err != nil {
		return state, err
	}
	for _, folder := range folders {
		key := libraryFolderKey(libraryFolderParent(folder.Path))
		if parent, ok := parents[key]; ok {
			state.parents = append(state.parents, parent)
			delete(parents, key)
		}
	}
	state.snapshot = hex.EncodeToString(digest.Sum(nil))
	return state, nil
}

func applyLibraryFolderDeletions(ctx context.Context, tx *sql.Tx, library string, folders []libraryFolderSummary, snapshot string) error {
	const stale = libraryFolderPlanConflict("folder_deletion_changed")
	catalog, err := readLibraryFolderCatalog(ctx, tx, library, nil, false)
	if err != nil {
		return err
	}
	roots := make(libraryFolderDeletionRoots, len(folders))
	for i, folder := range folders {
		key := libraryFolderKey(folder.Path)
		n, ok := catalog.byKey[key]
		if !ok || catalog.entries[n].Path != folder.Path {
			return stale
		}
		roots[i] = key
	}
	state, err := readLibraryFolderDeletionState(ctx, tx, library, folders, roots, catalog.prefs, true)
	if err != nil {
		return err
	}
	if snapshot != state.snapshot {
		return stale
	}
	for _, update := range state.updates {
		raw, err := json.Marshal(update.folders)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE documents SET folders=? WHERE id=?`, string(raw), update.id); err != nil {
			return err
		}
	}
	return removeLibraryFolderPreferences(ctx, tx, library, roots, state.parents)
}

func removeLibraryFolderPreferences(ctx context.Context, tx *sql.Tx, library string, roots libraryFolderDeletionRoots, parents []string) error {
	var raw []byte
	err := tx.QueryRowContext(ctx, `SELECT json_extract(value,?) FROM settings WHERE key='preferences:library'`, "$."+library).Scan(&raw)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	var prefs map[string]json.RawMessage
	if len(raw) != 0 {
		if err := json.Unmarshal(raw, &prefs); err != nil {
			return err
		}
	}
	changes := make(map[string][]json.RawMessage)
	for _, field := range []string{"categories", "pinned", "hidden", "collapsed", "colorCategories"} {
		var entries []json.RawMessage
		if raw := prefs[field]; len(raw) != 0 && raw[0] == '[' {
			if err := json.Unmarshal(raw, &entries); err != nil {
				return err
			}
		}
		kept := slices.DeleteFunc(entries, func(entry json.RawMessage) bool {
			var path string
			if field == "colorCategories" {
				var color struct {
					Name string `json:"name"`
				}
				if json.Unmarshal(entry, &color) != nil {
					return false
				}
				path = color.Name
			} else if json.Unmarshal(entry, &path) != nil {
				return false
			}
			if field == "pinned" || field == "hidden" {
				var ok bool
				if path, ok = strings.CutPrefix(path, "folder:"); !ok {
					return false
				}
			}
			return roots.matches(libraryFolderKey(path)) != 0
		})
		if len(kept) != len(entries) {
			changes[field] = kept
		}
		if field == "categories" && len(parents) != 0 {
			for _, parent := range parents {
				raw, err := json.Marshal(parent)
				if err != nil {
					return err
				}
				kept = append(kept, raw)
			}
			changes[field] = kept
		}
	}
	if len(changes) == 0 {
		return nil
	}
	patch, err := json.Marshal(map[string]any{library: changes})
	if err != nil {
		return err
	}
	var next string
	if err := tx.QueryRowContext(ctx, `SELECT json_patch(coalesce((SELECT value FROM settings WHERE key='preferences:library'),'{}'),?)`, string(patch)).Scan(&next); err != nil {
		return err
	}
	if len(next) > 64<<10 {
		return errFolderPreferencesTooLarge
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO settings VALUES('preferences:library',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, next)
	return err
}
