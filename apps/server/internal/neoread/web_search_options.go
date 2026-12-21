package neoread

import (
	"encoding/json"
	"fmt"
	"net/netip"
	"strings"
	"unicode/utf8"
)

const (
	searchMaxChars     = 10000
	searchDefaultCount = 10
	searchMaxCount     = 50
	// Both strings may be entirely encoded as JSON surrogate pairs.
	searchArgumentBytes = 2*12*searchMaxChars + 1024
)

var deepSeekSearchTool = documentToolDefinition{
	"web_search",
	`Find public sources. Combine site:a.org OR site:b.org, -site:, "exact phrase", -term, -"phrase", lang:zh,en, after:2025 and before:2026-06-01. Compatible services may limit options. Search first; verify important claims with web_fetch. If insufficient, change terms or sources instead of repeating.`,
	json.RawMessage(fmt.Sprintf(`{"type":"object","properties":{
 "query":{"type":"string","minLength":1,"maxLength":%[1]d,"description":"Necessary public terms only; keep operators intact."},
 "count":{"type":"integer","minimum":1,"maximum":%[2]d,"default":%[3]d},
 "ori_question":{"type":["string","null"],"minLength":1,"maxLength":%[1]d,"description":"Omit unless explicitly sharing a public original question is appropriate. Never send private text or history."},
 "localization":{"type":"string","maxLength":45,"description":"Only use an IP explicitly supplied by the user for localization. Never discover or infer an IP."},
 "need_content":{"type":"boolean","default":false,"description":"Request bounded page excerpts if needed and available."}
 },"required":["query"],"additionalProperties":false}`, searchMaxChars, searchMaxCount, searchDefaultCount)),
}

var queryOnlySearchTool = documentToolDefinition{
	"web_search", "Search public pages with necessary keywords only. Verify claims with web_fetch. Change terms or sources if insufficient.",
	json.RawMessage(`{"type":"object","properties":{"query":{"type":"string","minLength":1,"maxLength":128}},"required":["query"],"additionalProperties":false}`),
}

type searchOptions struct {
	Query        string `json:"query"`
	Count        int    `json:"count"`
	Question     string `json:"ori_question,omitempty"`
	Localization string `json:"localization,omitempty"`
	Content      bool   `json:"need_content"`
}

func validSearchText(s string, limit int) bool {
	return strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= limit
}

// Decode exact keys, including presence: JSON null is not a zero count or false.
func parseSearch(args json.RawMessage, queryOnly bool) (searchOptions, bool) {
	var fields map[string]json.RawMessage
	var q searchOptions
	if !utf8.Valid(args) || strictToolArgumentsWithin(args, &fields, searchArgumentBytes) != nil || json.Unmarshal(fields["query"], &q.Query) != nil {
		return q, false
	}
	if queryOnly {
		q.Count = 5
		return q, len(fields) == 1 && validSearchText(q.Query, 128)
	}
	q.Count = searchDefaultCount
	for k, value := range fields {
		switch k {
		case "query":
		case "count":
			if string(value) == "null" || json.Unmarshal(value, &q.Count) != nil || q.Count < 1 || q.Count > searchMaxCount {
				return q, false
			}
		case "ori_question":
			if string(value) != "null" && (json.Unmarshal(value, &q.Question) != nil || !validSearchText(q.Question, searchMaxChars)) {
				return q, false
			}
		case "localization":
			if string(value) == "null" || json.Unmarshal(value, &q.Localization) != nil {
				return q, false
			}
			if q.Localization != "" {
				ip, err := netip.ParseAddr(q.Localization)
				if err != nil || ip.Zone() != "" {
					return q, false
				}
			}
		case "need_content":
			if string(value) == "null" || json.Unmarshal(value, &q.Content) != nil {
				return q, false
			}
		default:
			return q, false
		}
	}
	return q, validSearchText(q.Query, searchMaxChars)
}
