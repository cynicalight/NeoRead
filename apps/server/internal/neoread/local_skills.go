package neoread

import (
	"context"
	"errors"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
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

func (s *Server) skillCatalog(w http.ResponseWriter, r *http.Request, sessionID, workspaceID string) ([]skillMetadata, *chatSkill) {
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
	if sessionID == "" && (workspaceID != "" || r.Method == http.MethodGet) {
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
	return result.Skills, selection
}

func (s *Server) listSkills(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	skills, selection := s.skillCatalog(w, r, query.Get("sessionId"), query.Get("workspaceId"))
	if selection != nil {
		respond(w, http.StatusOK, skills)
	}
}

func (s *Server) resolveRequestedSkill(w http.ResponseWriter, r *http.Request, name string) (*chatSkill, bool) {
	if name == "" {
		return nil, true
	}
	skills, selection := s.skillCatalog(w, r, r.PathValue("session"), "")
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
