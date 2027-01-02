package neoread

import (
	"context"
	"database/sql"
	"errors"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxSkillBytes = 64 << 10
	skillFilename = "SKILL.md"
)

type skillMetadata struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Source      string `json:"source"`
}

// The host supplies bounded, immutable file inputs, never parsed instructions.
// Pi's synchronous loader and command expansion must not reopen a path outside
// the Go sandbox.
type piSkillFile struct {
	Path       string `json:"path"`
	Source     string `json:"source"`
	Content    string `json:"content"`
	ManualOnly bool   `json:"manualOnly,omitempty"`
}

type chatSkill struct {
	name      string
	directory string
	files     []piSkillFile
	indexes   []int
}

func (s *Server) skillFiles(ctx context.Context, directory, permission string) ([]piSkillFile, error) {
	files := []piSkillFile{}
	total := 0
	collect := func(base string, home bool) error {
		root, err := openScopedWorkspace(base)
		if err != nil {
			return err
		}
		defer root.Close()
		for _, source := range []string{"agents", "claude", "codex", "pi"} {
			parent := "." + source
			if home && source == "pi" {
				continue
			}
			info, err := root.Lstat(parent)
			if errors.Is(err, fs.ErrNotExist) {
				continue
			}
			if err != nil {
				return err
			}
			if !info.IsDir() {
				continue
			}
			folder := parent + "/skills"
			err = fs.WalkDir(root.FS(), folder, func(path string, entry fs.DirEntry, err error) error {
				if errors.Is(err, fs.ErrPermission) {
					s.diagnosticEvent(slog.LevelWarn, "skills.scan.skipped", "source", source, "reasonCode", "permission_denied", "count", 1)
					return nil
				}
				if err != nil {
					return err
				}
				if ctx.Err() != nil {
					return ctx.Err()
				}
				if entry.IsDir() {
					if entry.Name() == "node_modules" || strings.HasPrefix(entry.Name(), ".") {
						return fs.SkipDir
					}
					return nil
				}
				if entry.Name() != skillFilename || !entry.Type().IsRegular() {
					return nil
				}
				name := filepath.FromSlash(path)
				data, err := agentReadFile(root, name, maxSkillBytes)
				if err != nil || !utf8.Valid(data) {
					s.diagnosticEvent(slog.LevelWarn, "skills.scan.skipped", "source", source, "reasonCode", "invalid_file", "count", 1)
					return nil
				}
				total += len(data)
				if total > 8<<20 {
					return errors.New("技能目录过大")
				}
				files = append(files, piSkillFile{Path: filepath.Join(base, name), Source: source, Content: string(data), ManualOnly: home && !grantsNativeTools(permission)})
				return nil
			})
			if err != nil && !errors.Is(err, fs.ErrNotExist) {
				return err
			}
		}
		return nil
	}
	if cliTurn(ctx) == nil {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, err
		}
		if err := collect(home, true); err != nil {
			return nil, err
		}
	}
	if directory != "" {
		if resolved, err := resolveChatWorkDirectory(directory); err != nil || resolved != directory {
			return nil, errors.New("工作区目录已变化或不可用")
		}
		if err := collect(directory, false); err != nil {
			return nil, err
		}
	}
	return files, nil
}

func (s *Server) skillCatalog(w http.ResponseWriter, r *http.Request, sessionID, workspaceID string, useDefault bool) ([]skillMetadata, *chatSkill) {
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	var directory, permission string
	if sessionID != "" {
		session, err := s.Store.chatSession("", sessionID)
		if err != nil {
			fail(w, 404, "会话不存在")
			return nil, nil
		}
		directory, permission = session.WorkDirectory, session.WorkPermission
	}
	if sessionID == "" && (workspaceID != "" || useDefault) {
		var selected *string
		if workspaceID != "" {
			selected = &workspaceID
		}
		var status int
		var err error
		directory, status, err = s.selectChatWorkspace(ctx, selected, nil)
		if err != nil {
			fail(w, status, err.Error())
			return nil, nil
		}
		permission = workDefault
	}
	files, err := s.skillFiles(ctx, directory, permission)
	if err != nil {
		fail(w, 403, "无法读取技能目录，请检查权限和大小")
		return nil, nil
	}
	return s.parseSkillFiles(ctx, w, directory, files)
}

func (s *Server) parseSkillFiles(ctx context.Context, w http.ResponseWriter, directory string, files []piSkillFile) ([]skillMetadata, *chatSkill) {
	selection := &chatSkill{directory: directory, files: files}
	if len(files) == 0 {
		return []skillMetadata{}, selection
	}
	runID := id()
	input := map[string]any{"runId": runID, "skillFiles": files}
	worker := s.piWorker.acquire()
	result, err := exchangePiOperation(ctx, s.Store.Root, "skills", runID, input, false, nil, nil, worker)
	if err != nil || result.Skills == nil {
		s.diagnosticEvent(slog.LevelWarn, "skills.scan.skipped", "reasonCode", "loader_failed", "count", 1)
		fail(w, 502, "Pi 无法加载技能目录")
		return nil, nil
	}
	if result.Skipped > 0 {
		s.diagnosticEvent(slog.LevelWarn, "skills.scan.skipped", "reasonCode", "skill_diagnostics", "count", result.Skipped)
	}
	selection.indexes = result.SkillIndexes
	return result.Skills, selection
}

func (s *Server) disabledSkills(ctx context.Context) ([]string, error) {
	rows, err := s.Store.DB.QueryContext(ctx, `SELECT substr(key, length('disabled-skill:') + 1) FROM settings WHERE key GLOB 'disabled-skill:*' ORDER BY key`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var names []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		names = append(names, name)
	}
	return names, rows.Err()
}

var skillCommandName = regexp.MustCompile(`^[\p{L}\p{N}_-]{1,64}$`)

func (s *Server) setSkillEnabled(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Name    string `json:"name"`
		Enabled *bool  `json:"enabled"`
	}
	if !decodeSkillJSON(http.MaxBytesReader(w, r.Body, 1024), &input) || !skillCommandName.MatchString(input.Name) || input.Enabled == nil {
		fail(w, 400, "无效的技能设置")
		return
	}
	query := `INSERT OR IGNORE INTO settings(key,value) VALUES(?, 'true')`
	if *input.Enabled {
		query = `DELETE FROM settings WHERE key=?`
	}
	if _, err := s.Store.DB.ExecContext(r.Context(), query, "disabled-skill:"+input.Name); err != nil {
		fail(w, 500, "无法保存技能设置")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) installedCatalog(w http.ResponseWriter, r *http.Request) ([]skillMetadata, *chatSkill) {
	// Browsing plugins must not create a workspace or require a system Documents folder.
	var workspaceID string
	err := s.Store.DB.QueryRowContext(r.Context(), "SELECT id FROM chat_workspace_registry WHERE is_default=1").Scan(&workspaceID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		fail(w, 500, "无法读取默认工作区")
		return nil, nil
	}
	return s.skillCatalog(w, r, "", workspaceID, false)
}

func (s *Server) installedSkills(w http.ResponseWriter, r *http.Request) {
	skills, selection := s.installedCatalog(w, r)
	if selection == nil {
		return
	}
	// Resolve only Pi's winning snapshot. Never accept a filename or reopen it.
	if name := r.PathValue("name"); name != "" {
		for i, skill := range skills {
			if skill.Name == name && i < len(selection.indexes) {
				index := selection.indexes[i]
				if index >= 0 && index < len(selection.files) {
					w.Header().Set("Cache-Control", "no-store")
					respond(w, 200, map[string]string{"content": selection.files[index].Content})
					return
				}
			}
		}
		fail(w, 404, "技能不存在")
		return
	}
	disabled, err := s.disabledSkills(r.Context())
	if err != nil {
		fail(w, 500, "无法读取技能设置")
		return
	}
	type installed struct {
		skillMetadata
		Enabled bool `json:"enabled"`
	}
	list := make([]installed, 0, len(skills))
	for _, skill := range skills {
		list = append(list, installed{skill, !slices.Contains(disabled, skill.Name)})
	}
	respond(w, 200, list)
}

func (s *Server) enabledSkills(w http.ResponseWriter, r *http.Request, sessionID, workspaceID string) ([]skillMetadata, *chatSkill) {
	skills, selection := s.skillCatalog(w, r, sessionID, workspaceID, r.Method == http.MethodGet)
	if selection == nil {
		return nil, nil
	}
	disabled, err := s.disabledSkills(r.Context())
	if err != nil {
		fail(w, 500, "无法读取技能设置")
		return nil, nil
	}
	return slices.DeleteFunc(skills, func(skill skillMetadata) bool { return slices.Contains(disabled, skill.Name) }), selection
}

func (s *Server) listSkills(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	skills, selection := s.enabledSkills(w, r, query.Get("sessionId"), query.Get("workspaceId"))
	if selection != nil {
		respond(w, http.StatusOK, skills)
	}
}

func (s *Server) resolveRequestedSkill(w http.ResponseWriter, r *http.Request, name string) (*chatSkill, bool) {
	if name == "" {
		return nil, true
	}
	skills, selection := s.enabledSkills(w, r, r.PathValue("session"), "")
	if selection == nil {
		return nil, false
	}
	for _, meta := range skills {
		if meta.Name == name {
			selection.name = name
			return selection, true
		}
	}
	s.diagnosticEvent(slog.LevelWarn, "chat.skill.missing", "requestId", requestID(r.Context()), "reasonCode", "skill_not_found")
	fail(w, http.StatusBadRequest, "未找到技能 "+name+"，请检查名称、描述和读取权限")
	return nil, false
}
