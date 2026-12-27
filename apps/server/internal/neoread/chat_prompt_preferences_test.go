package neoread

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestChatPromptSettingsPreserveResetAndValidate(t *testing.T) {
	s, _, _ := translationFixture(t)
	initial := AIConfig{
		Primary:   "api",
		API:       APIConnection{URL: "http://127.0.0.1:1"},
		Models:    map[string]string{"api": "test"},
		APIModels: []string{"test"},
	}
	passDocumentModel(&initial, "test", false)
	if err := s.writeAIConfig(initial); err != nil {
		t.Fatal(err)
	}
	padded := "  先给结论再展开，术语附英文  "
	want := "先给结论再展开，术语附英文"
	for _, step := range []struct {
		prompt *string
		want   string
	}{{&padded, want}, {nil, want}, {new(string), ""}} {
		c := s.aiConfig()
		c.ChatPrompt = step.prompt
		out := request(t, s, "PUT", "/api/ai/config", strings.NewReader(jsonText(c)))
		if out.Code != 200 {
			t.Fatal(out.Code, out.Body.String())
		}
		stored := s.aiConfig()
		if stored.ChatPrompt == nil || *stored.ChatPrompt != step.want {
			t.Fatalf("chatPrompt not preserved/reset: %v", stored.ChatPrompt)
		}
		if stored.Capabilities["api:test"].Tools != "passed" {
			t.Fatalf("updating chatPrompt invalidated saved capability: %+v", stored.Capabilities["api:test"])
		}
	}
	long := strings.Repeat("字", 6001)
	c := s.aiConfig()
	c.ChatPrompt = &long
	if out := request(t, s, "PUT", "/api/ai/config", strings.NewReader(jsonText(c))); out.Code != 400 {
		t.Fatal("unbounded chatPrompt", out.Code)
	}
}

func TestChatPromptConfigKeyCompatibility(t *testing.T) {
	base := AIConfig{Primary: "api", Models: map[string]string{"api": "test"}}
	empty := ""
	withEmpty := base
	withEmpty.ChatPrompt = &empty
	if chatRunConfigKey(base) != chatRunConfigKey(withEmpty) {
		t.Fatal("nil and empty chatPrompt must produce identical config keys")
	}
	custom := "简短直白"
	withCustom := base
	withCustom.ChatPrompt = &custom
	if chatRunConfigKey(base) == chatRunConfigKey(withCustom) {
		t.Fatal("changing chatPrompt must invalidate incompatible run continuation")
	}
}

func TestChatPromptAppliesToManualChatOnly(t *testing.T) {
	piTestRuntime(t)
	s, _ := prepareConversationFixture(t)
	var systems []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" {
			respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		var req struct {
			Messages []struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
			} `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		if len(req.Messages) > 0 && req.Messages[0].Role == "system" {
			var sys string
			if json.Unmarshal(req.Messages[0].Content, &sys) == nil {
				systems = append(systems, sys)
			}
		}
		writeAPIReply(w, "收到")
	}))
	defer upstream.Close()
	configureDocumentAPI(t, s, upstream.URL)
	pref := "先给一句话结论，术语附英文，讲架构优先画图"
	cfg := s.aiConfig()
	cfg.ChatPrompt = &pref
	if err := s.writeAIConfig(cfg); err != nil {
		t.Fatal(err)
	}

	// 1. Document side chat receives built-in rules followed by user chatPrompt.
	docSession := createSessionTest(t, s)
	docRun := awaitRunTest(t, s, startSessionTest(t, s, docSession, "总结一下"))
	if docRun.Status != "completed" {
		t.Fatalf("document chat failed: %+v", docRun)
	}

	// 1b. Updating chatPrompt mid-session applies to the next turn without losing history.
	updatedPref := "请用极简要点回答，每条不超过一句话"
	cfg = s.aiConfig()
	cfg.ChatPrompt = &updatedPref
	if err := s.writeAIConfig(cfg); err != nil {
		t.Fatal(err)
	}
	docRun2 := awaitRunTest(t, s, startSessionTest(t, s, docSession, "再简短说一遍"))
	if docRun2.Status != "completed" {
		t.Fatalf("second document chat failed: %+v", docRun2)
	}

	// Restore initial preference for workbench check.
	cfg = s.aiConfig()
	cfg.ChatPrompt = &pref
	if err := s.writeAIConfig(cfg); err != nil {
		t.Fatal(err)
	}

	// 2. Workbench manual chat receives workbench rules followed by user chatPrompt.
	wbRes := request(t, s, "POST", "/api/chat-sessions", strings.NewReader(`{"provider":"api","title":"工作台测试"}`))
	if wbRes.Code != 201 {
		t.Fatalf("create workbench session: %d %s", wbRes.Code, wbRes.Body.String())
	}
	var wbSession ChatSession
	if err := json.Unmarshal(wbRes.Body.Bytes(), &wbSession); err != nil {
		t.Fatal(err)
	}
	wbStart := request(t, s, "POST", "/api/chat-sessions/"+wbSession.ID+"/chat", strings.NewReader(`{"provider":"api","prompt":"帮我梳理资料","context":"","webSearch":false}`))
	if wbStart.Code != 202 {
		t.Fatalf("start workbench chat: %d %s", wbStart.Code, wbStart.Body.String())
	}
	var wbRun ChatRun
	if err := json.Unmarshal(wbStart.Body.Bytes(), &wbRun); err != nil {
		t.Fatal(err)
	}
	wbSettled := awaitRunTest(t, s, wbRun)
	if wbSettled.Status != "completed" {
		t.Fatalf("workbench chat failed: %+v", wbSettled)
	}

	// 3. Non-chat tasks (e.g., translation/selection translation) must not receive chatPrompt.
	g := s.taskGenerationService(s.aiConfig(), taskTranslation)
	if _, err := generateSelectionTranslation(t.Context(), g, selectionTranslationInput{Text: "garment"}); err != nil {
		t.Fatal(err)
	}

	if len(systems) != 4 {
		t.Fatalf("expected 4 system prompts, got %d", len(systems))
	}
	docSys, docSys2, wbSys, transSys := systems[0], systems[1], systems[2], systems[3]
	if !strings.Contains(docSys, chatInstructions) || !strings.Contains(docSys, documentReadingRules) || !strings.Contains(docSys, pref) {
		t.Fatalf("document chat missing rules or chatPrompt: %q", docSys)
	}
	if strings.Index(docSys, pref) < strings.Index(docSys, documentReadingRules) {
		t.Fatal("chatPrompt must be appended after built-in document rules")
	}
	if !strings.Contains(docSys2, updatedPref) || strings.Contains(docSys2, pref) {
		t.Fatalf("updated chatPrompt did not apply on follow-up turn: %q", docSys2)
	}
	if !strings.Contains(wbSys, chatInstructions) || !strings.Contains(wbSys, pref) {
		t.Fatalf("workbench chat missing rules or chatPrompt: %q", wbSys)
	}
	if strings.Index(wbSys, pref) < strings.Index(wbSys, chatInstructions) {
		t.Fatal("chatPrompt must be appended after built-in workbench rules")
	}
	if strings.Contains(transSys, pref) || strings.Contains(transSys, updatedPref) {
		t.Fatalf("chatPrompt leaked into translation task: %q", transSys)
	}
}
