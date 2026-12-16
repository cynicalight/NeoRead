package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"
)

const automationConflict = "任务已更新，请刷新后重试"

func (s *Server) validateWorkbenchAutomation(task *workbenchAutomationInput) (automationCalendar, error) {
	name, err := metadataText(json.RawMessage(jsonText(task.Name)), 80, false)
	if err != nil {
		return automationCalendar{}, errors.New("任务名称无效")
	}
	task.Name, task.Prompt = name, strings.TrimSpace(task.Prompt)
	if task.Prompt == "" || len(task.Prompt) > 64<<10 || strings.ContainsRune(task.Prompt, 0) {
		return automationCalendar{}, errors.New("任务指令无效或过长")
	}
	if !validAgent(task.Provider) || len(task.Model) > 256 || strings.ContainsFunc(task.Model, unicode.IsControl) {
		return automationCalendar{}, errors.New("任务模型服务无效")
	}
	if task.Target != "reuse" && task.Target != "new" {
		return automationCalendar{}, errors.New("请选择有效的任务会话")
	}
	if len(task.Libraries) == 0 || (task.Rule.Kind == "paper-import" && !slices.Contains(task.Libraries, "papers")) {
		return automationCalendar{}, errors.New("请选择书库范围；论文导入任务须包含论文库")
	}
	if len(task.DocumentIDs) == 0 {
		task.DocumentIDs = nil
	}
	return parseAutomationCalendar(task.Rule)
}

// Pin the configured model connection independently of the search settings.
func automationConnectionBinding(config AIConfig) string {
	switch config.Primary {
	case "api":
		return configPrint(config, apiCapabilityKey(config.Models[config.Primary]))
	default:
		return configPrint(config, config.Primary)
	}
}

func (task workbenchAutomation) matchesConnection(config AIConfig) bool {
	return task.binding == automationConnectionBinding(config)
}

// Resolve a default model only when the user saves a task, and pin that exact
// ID in the persisted definition. Dispatch never performs default selection.
func (s *Server) bindAutomationModel(ctx context.Context, task *workbenchAutomation) error {
	config := s.aiConfig()
	config.Primary = task.Provider
	if task.Model == "" {
		task.Model = config.Models[task.Provider]
	}
	config.Models[task.Provider] = task.Model
	switch task.Provider {
	case "api":
		if apiModelDisabled(config, task.Model) {
			return errors.New("所选模型已停用，请重新选择")
		}
		if task.Model == "" {
			model, err := s.apiAgentAdapter(config, taskChat).resolve(ctx, false)
			if err != nil {
				return errors.New("自定义 API 未配置可用模型，请在设置中检测模型")
			}
			task.Model = model.Model
		}
	default:
		if !piConnected(config, task.Provider) {
			return errors.New("模型服务未连接，请检查设置")
		}
		_, model, err := (piProviderAdapter{s, task.Provider, config, taskChat}).resolve(ctx, false)
		if err != nil {
			return errors.New("所选模型不可用，请检查模型设置")
		}
		task.Model = model.Model
	}
	config.Models[task.Provider] = task.Model
	if _, err := s.validateChatAdmission(ctx, config, nil, nil, true); err != nil {
		return err
	}
	task.binding = automationConnectionBinding(config)
	return nil
}

func (s *Server) listWorkbenchAutomations(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		fail(w, 500, "无法读取自动化任务")
		return
	}
	defer tx.Rollback()
	tasks, err := queryWorkbenchAutomations(ctx, tx, "ORDER BY rowid DESC")
	if err != nil {
		fail(w, 500, "无法读取自动化任务")
		return
	}
	runs, err := queryWorkbenchAutomationRuns(ctx, tx, `JOIN workbench_automations a ON r.rowid=
		(SELECT v.rowid FROM workbench_automation_runs v WHERE v.automation_id=a.id ORDER BY v.rowid DESC LIMIT 1)`)
	if err != nil {
		fail(w, 500, "无法读取自动化任务运行记录")
		return
	}
	latest := make(map[string]*workbenchAutomationRun, len(runs))
	for i := range runs {
		latest[runs[i].AutomationID] = &runs[i]
	}
	for i := range tasks {
		tasks[i].LastRun = latest[tasks[i].ID]
	}
	_ = tx.Rollback()
	respond(w, 200, tasks)
}

func (s *Server) createWorkbenchAutomation(w http.ResponseWriter, r *http.Request) {
	var task workbenchAutomation
	if !decode(w, r, &task.workbenchAutomationInput) {
		return
	}
	calendar, err := s.validateWorkbenchAutomation(&task.workbenchAutomationInput)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	if err := s.validateWorkbenchScope(task.Libraries, task.DocumentIDs); err != nil {
		fail(w, 400, err.Error())
		return
	}
	ctx := r.Context()
	if task.WorkspaceID != "" {
		if _, status, err := s.selectChatWorkspace(ctx, &task.WorkspaceID, nil); err != nil {
			fail(w, status, err.Error())
			return
		}
	}
	if err := s.bindAutomationModel(ctx, &task); err != nil {
		fail(w, 400, err.Error())
		return
	}
	current := time.Now().UTC()
	task.ID, task.Status = id(), "enabled"
	task.CreatedAt = current.Format(time.RFC3339Nano)
	task.UpdatedAt = task.CreatedAt
	task.setNext(calendar, current)
	if _, err := s.Store.DB.ExecContext(ctx, `INSERT INTO workbench_automations(id,body,status,created_at,updated_at,next_at) VALUES(?,?,?,?,?,?)`,
		task.ID, task.body(), task.Status, task.CreatedAt, task.UpdatedAt, task.nextMillis()); err != nil {
		fail(w, 500, "无法创建自动化任务")
		return
	}
	s.wakeWorkbenchAutomations()
	respond(w, 201, task)
}

type workbenchAutomationPatch struct {
	Name        *string                  `json:"name"`
	Prompt      *string                  `json:"prompt"`
	WorkspaceID *string                  `json:"workspaceId"`
	Provider    *string                  `json:"provider"`
	Model       *string                  `json:"model"`
	Libraries   *[]string                `json:"libraries"`
	DocumentIDs *[]string                `json:"documentIds"`
	Target      *string                  `json:"target"`
	Rule        *workbenchAutomationRule `json:"rule"`
	Enabled     *bool                    `json:"enabled"`
}

func setAutomationField[T any](dst *T, src *T) {
	if src != nil {
		*dst = *src
	}
}

func (p workbenchAutomationPatch) apply(task *workbenchAutomationInput) {
	if p.Provider != nil && *p.Provider != task.Provider {
		task.Model = ""
	}
	setAutomationField(&task.Name, p.Name)
	setAutomationField(&task.Prompt, p.Prompt)
	setAutomationField(&task.WorkspaceID, p.WorkspaceID)
	setAutomationField(&task.Provider, p.Provider)
	setAutomationField(&task.Model, p.Model)
	setAutomationField(&task.Libraries, p.Libraries)
	setAutomationField(&task.DocumentIDs, p.DocumentIDs)
	setAutomationField(&task.Target, p.Target)
	setAutomationField(&task.Rule, p.Rule)
}

func (s *Server) updateWorkbenchAutomation(w http.ResponseWriter, r *http.Request) {
	var patch workbenchAutomationPatch
	if !decode(w, r, &patch) {
		return
	}
	ctx := r.Context()
	task, err := readWorkbenchAutomation(ctx, s.Store.DB, r.PathValue("automation"))
	if err != nil || task.Status == "deleted" {
		respondAutomationLookup(w, err)
		return
	}
	original := task
	patch.apply(&task.workbenchAutomationInput)
	calendar, err := s.validateWorkbenchAutomation(&task.workbenchAutomationInput)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	if patch.Libraries != nil || patch.DocumentIDs != nil {
		if err := s.validateWorkbenchScope(task.Libraries, task.DocumentIDs); err != nil {
			fail(w, 400, err.Error())
			return
		}
	}
	if patch.WorkspaceID != nil && task.WorkspaceID != "" {
		if _, status, err := s.selectChatWorkspace(ctx, &task.WorkspaceID, nil); err != nil {
			fail(w, status, err.Error())
			return
		}
	}
	if patch.Provider != nil || patch.Model != nil {
		if err := s.bindAutomationModel(ctx, &task); err != nil {
			fail(w, 400, err.Error())
			return
		}
	}
	current := time.Now().UTC()
	task.UpdatedAt = current.Format(time.RFC3339Nano)
	changed := task.body() != original.body()
	ruleChanged := jsonText(task.Rule) != jsonText(original.Rule)
	if patch.Enabled != nil {
		if *patch.Enabled {
			task.Status = "enabled"
		} else {
			task.Status = "paused"
		}
	} else if task.Status == "ended" && ruleChanged {
		task.Status = "enabled"
	}
	reschedule := ruleChanged || task.Status != original.Status
	if reschedule {
		task.setNext(calendar, current)
	}
	// Editing the target is explicit permission to create a new dedicated
	// session. Otherwise an unavailable or archived target is never replaced.
	resetSession := task.WorkspaceID != original.WorkspaceID || task.Target != original.Target
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		fail(w, 500, "无法保存自动化任务")
		return
	}
	defer tx.Rollback()
	var next sql.NullInt64
	err = tx.QueryRowContext(ctx, `UPDATE workbench_automations SET body=?,status=?,updated_at=?,
		next_at=CASE WHEN ? THEN ? ELSE next_at END, session_id=CASE WHEN ? THEN '' ELSE session_id END
		WHERE id=? AND updated_at=? AND status=? RETURNING session_id,next_at`,
		task.body(), task.Status, task.UpdatedAt, reschedule, task.nextMillis(), resetSession, task.ID, original.UpdatedAt, original.Status).
		Scan(&task.SessionID, &next)
	task.NextAt = automationNextAt(next)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 409, automationConflict)
		return
	}
	if err == nil && changed {
		err = interruptWorkbenchAutomationQueue(ctx, tx, task.ID, task.UpdatedAt, "自动化任务配置已更改", false)
	} else if err == nil && task.Status == "paused" {
		err = interruptWorkbenchAutomationQueue(ctx, tx, task.ID, task.UpdatedAt, "自动化任务已暂停", true)
	}
	if err == nil {
		task.LastRun, err = latestWorkbenchAutomationRun(ctx, tx, task.ID)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		fail(w, 500, "无法保存自动化任务")
		return
	}
	s.wakeWorkbenchAutomations()
	respond(w, 200, task)
}

func (s *Server) deleteWorkbenchAutomation(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	key := r.PathValue("automation")
	stamp := now()
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		fail(w, 500, "无法删除自动化任务")
		return
	}
	defer tx.Rollback()
	var taskID string
	err = tx.QueryRowContext(ctx, `UPDATE workbench_automations SET status='deleted',updated_at=?,next_at=NULL WHERE id=? AND status!='deleted' RETURNING id`, stamp, key).Scan(&taskID)
	if errors.Is(err, sql.ErrNoRows) {
		respondAutomationLookup(w, err)
		return
	}
	if err == nil {
		err = interruptWorkbenchAutomationQueue(ctx, tx, taskID, stamp, "自动化任务已删除", false)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		fail(w, 500, "无法删除自动化任务")
		return
	}
	s.wakeWorkbenchAutomations()
	w.WriteHeader(http.StatusNoContent)
}

func respondAutomationLookup(w http.ResponseWriter, err error) {
	if err == nil || errors.Is(err, sql.ErrNoRows) {
		fail(w, 404, "自动化任务不存在或已删除")
		return
	}
	fail(w, 500, "无法读取自动化任务")
}

func (s *Server) runWorkbenchAutomation(w http.ResponseWriter, r *http.Request) {
	run, status, err := s.queueManualWorkbenchAutomation(r.Context(), r.PathValue("automation"))
	if err != nil {
		fail(w, status, err.Error())
		return
	}
	respond(w, 202, run)
}

func (s *Server) queueManualWorkbenchAutomation(ctx context.Context, key string) (workbenchAutomationRun, int, error) {
	runtime := &s.workbenchAutomation
	runtime.mu.Lock()
	defer runtime.mu.Unlock()
	if runtime.ctx == nil || runtime.ctx.Err() != nil {
		return workbenchAutomationRun{}, 503, errors.New("自动化任务调度器未运行")
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return workbenchAutomationRun{}, 500, errors.New("无法加入自动化任务队列")
	}
	defer tx.Rollback()
	var status string
	var active bool
	err = tx.QueryRowContext(ctx, `SELECT status,EXISTS(SELECT 1 FROM workbench_automation_runs WHERE automation_id=? AND status IN ('queued','running'))
		FROM workbench_automations WHERE id=?`, key, key).Scan(&status, &active)
	if errors.Is(err, sql.ErrNoRows) || status == "deleted" {
		return workbenchAutomationRun{}, 404, errors.New("自动化任务不存在或已删除")
	}
	if err != nil {
		return workbenchAutomationRun{}, 500, errors.New("无法读取自动化任务")
	}
	if active {
		return workbenchAutomationRun{}, 409, errors.New("当前任务已排队或正在运行")
	}
	run := newWorkbenchAutomationRun(key, "manual", time.Now())
	run.requestID = requestID(ctx)
	if _, err = enqueueWorkbenchAutomation(ctx, tx, run, nil); err == nil {
		err = tx.Commit()
	}
	if err != nil {
		return workbenchAutomationRun{}, 500, errors.New("无法加入自动化任务队列")
	}
	notifyAutomationWake(runtime.wake)
	return run, 202, nil
}

func (s *Server) listWorkbenchAutomationRuns(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	key := r.PathValue("automation")
	var exists int
	if err := s.Store.DB.QueryRowContext(ctx, `SELECT 1 FROM workbench_automations WHERE id=?`, key).Scan(&exists); err != nil {
		respondAutomationLookup(w, err)
		return
	}
	runs, err := queryWorkbenchAutomationRuns(ctx, s.Store.DB, `WHERE r.automation_id=? ORDER BY r.rowid DESC`, key)
	if err != nil {
		fail(w, 500, "无法读取任务运行记录")
		return
	}
	respond(w, 200, runs)
}

func (s *Server) listWorkbenchAutomationRunsForSession(w http.ResponseWriter, r *http.Request) {
	key := r.URL.Query().Get("sessionId")
	if strings.TrimSpace(key) == "" || len(key) > 128 {
		fail(w, 400, "请指定有效的会话编号")
		return
	}
	runs, err := queryWorkbenchAutomationRuns(r.Context(), s.Store.DB, `WHERE r.session_id=? ORDER BY r.rowid DESC`, key)
	if err != nil {
		fail(w, 500, "无法读取会话对应的任务运行记录")
		return
	}
	respond(w, 200, runs)
}
