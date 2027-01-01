package neoread

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"
	"unicode/utf8"
)

func validNoteTemplates(v map[string]any) bool {
	templates, ok := v["templates"].([]any)
	selected, valid := v["defaultName"].(string)
	if !ok || !valid {
		return false
	}
	names := make(map[string]bool)
	for _, item := range templates {
		template, _ := item.(map[string]any)
		name, _ := template["name"].(string)
		body, _ := template["body"].(string)
		if name == "" || name != strings.TrimSpace(name) || names[name] || utf8.RuneCountInString(name) > 80 ||
			strings.TrimSpace(body) == "" || utf8.RuneCountInString(body) > 100000 {
			return false
		}
		names[name] = true
	}
	return selected == "" || names[selected]
}

// A missing revision is valid only for the first write or a pre-revision row.
// Compare and replace in one statement, even for a previously empty list.
func (s *Server) saveNoteTemplates(w http.ResponseWriter, r *http.Request, v map[string]any) {
	expected, ok := v["revision"].(string)
	if !validNoteTemplates(v) || (v["revision"] != nil && (!ok || expected == "")) {
		fail(w, 400, "论文笔记模板格式无效")
		return
	}
	v["revision"] = id()
	b, _ := json.Marshal(v)
	if len(b) > 1<<20 {
		fail(w, 400, "偏好内容过大")
		return
	}
	const key = "preferences:note-templates"
	var result sql.Result
	var err error
	if expected == "" {
		result, err = s.Store.DB.ExecContext(r.Context(), `INSERT INTO settings(key,value) VALUES(?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value ->> '$.revision' IS NULL`, key, string(b))
	} else {
		result, err = s.Store.DB.ExecContext(r.Context(), `UPDATE settings SET value=? WHERE key=? AND value ->> '$.revision'=?`, string(b), key, expected)
	}
	if err != nil {
		fail(w, 500, "偏好保存失败")
		return
	}
	if n, err := result.RowsAffected(); err != nil {
		fail(w, 500, "偏好保存失败")
		return
	} else if n == 0 {
		fail(w, 409, "论文笔记模板已更新，请重新读取")
		return
	}
	respond(w, 200, json.RawMessage(b))
}
