package neoread

import (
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
