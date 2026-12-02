package neoread

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestPiRequestCacheRetention(t *testing.T) {
	for _, tc := range []struct {
		name, url, protocol, oauth, want string
	}{
		{"Anthropic API", "https://api.anthropic.com/v1", "anthropic", "", "long"},
		{"Anthropic OAuth", piProviders["claude"].url, "anthropic", "anthropic", "long"},
		{"OpenAI Responses", "https://api.openai.com/v1", "responses", "", "long"},
		{"OpenAI Completions", "https://api.openai.com/v1", "openai", "", "long"},
		{"OpenAI OAuth", piProviders["codex"].url, "responses", "openai", ""},
		{"Responses relay", "https://relay.example/v1", "responses", "", ""},
		{"Messages relay", "https://relay.example/v1", "anthropic", "", ""},
		{"custom OpenAI path", "https://api.openai.com/proxy", "openai", "", ""},
		{"mismatched protocol", "https://api.anthropic.com/v1", "openai", "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := APIConnection{URL: tc.url, Protocol: tc.protocol}
			if tc.oauth != "" {
				c.pi = &piConnection{Provider: tc.oauth}
			}
			r, _, _ := newPiRequest(c, completionRequest{Model: "test"})
			if r.CacheRetention != tc.want || strings.Contains(jsonText(r), `"cacheRetention"`) != (tc.want != "") {
				t.Fatalf("cacheRetention = %q, want %q", r.CacheRetention, tc.want)
			}
		})
	}
}

func TestPiEffortKeepsSessionAndModelChangeStartsNewHistory(t *testing.T) {
	piTestRuntime(t)
	for _, textOnly := range []bool{false, true} {
		t.Run(fmt.Sprintf("textOnly=%t", textOnly), func(t *testing.T) {
			s, agent := prepareConversationFixture(t)
			type requestText struct{ user, system string }
			requests := make(chan requestText, 1)
			var firstSystem string
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var payload struct{ Messages []toolCompletionMessage }
				if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
					t.Error(err)
					return
				}
				var sent requestText
				for _, m := range payload.Messages {
					switch m.Role {
					case "system", "developer":
						sent.system = jsonText(m.Content)
					case "user":
						sent.user = jsonText(m.Content)
					}
				}
				requests <- sent
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprint(w, `data: {"choices":[{"index":0,"delta":{"content":"saved answer"},"finish_reason":"stop"}],"usage":{"prompt_tokens":6,"completion_tokens":2,"total_tokens":8}}`+"\n\ndata: [DONE]\n\n")
			}))
			defer server.Close()
			conn := APIConnection{URL: server.URL}
			const session = "fixture-session"
			agent.sessionID = session
			run := func(model, effort, question string) string {
				t.Helper()
				history, err := s.Store.chatHistory("doc", session)
				if err != nil {
					t.Fatal(err)
				}
				chat := &chatInput{server: s, DocumentID: "doc", SessionID: session, History: history, Question: question}
				if !textOnly {
					chat.Agent = agent
				}
				if err := s.Store.saveMessage(Message{ID: id(), Role: "user", DocumentID: "doc", SessionID: session, Content: question, CreatedAt: now()}); err != nil {
					t.Fatal(err)
				}
				result, err := streamPiChat(t.Context(), conn, completionRequest{Model: model, Effort: effort, Tools: !textOnly}, AIInput{Chat: chat}, nil)
				if err != nil {
					t.Fatal(err)
				}
				sent := <-requests
				if firstSystem == "" {
					firstSystem = sent.system
				}
				if sent.system == "" || sent.system != firstSystem {
					t.Fatal("system prefix changed")
				}
				if question == "SECOND-QUESTION" && strings.Contains(sent.user, "FIRST-QUESTION") {
					t.Fatal("resent prior question", sent.user)
				}
				state := chat.piConversation
				if textOnly {
					err = s.Store.saveChatAnswer(t.Context(), chat, result.Text, "")
				} else {
					state = agent.conversation
					err = s.saveDocumentAgentAnswer(t.Context(), agent, result.Text, "api")
				}
				if err != nil {
					t.Fatal(err)
				}
				history, err = s.Store.chatHistory("doc", session)
				if err != nil {
					t.Fatal(err)
				}
				if u := history[len(history)-1].Usage; u == nil || u.TotalTokens != 8 || u.Calls != 1 || u.LastInputTokens != 6 || u.ContextWindow != defaultDocumentContextTokens {
					t.Fatalf("missing saved turn usage: %+v", u)
				}
				var entries []struct{ ID, Type string }
				if json.Unmarshal(state.PiEntries, &entries) != nil || len(entries) == 0 || entries[0].Type != "session" || entries[0].ID == "" {
					t.Fatal("missing Pi session header")
				}
				return entries[0].ID
			}
			first := run("test", "low", "FIRST-QUESTION")
			if second := run("test", "high", "SECOND-QUESTION"); first != second {
				t.Fatal("effort change lost session", first, second)
			}
			if third := run("changed", "high", "THIRD-QUESTION"); first == third {
				t.Fatal("model change reused old Pi entries")
			}
		})
	}
}

func TestDocumentConversationAcceptsMatchingPreUpgradeKey(t *testing.T) {
	s, _ := originalDocumentFixture(t)
	base := "pi-v1\nopenai\nexample\ncredential\nmodel"
	state := documentConversation{ID: id(), ConnectionKey: sourceKey(base + "\nlow"), PiEntries: json.RawMessage(`[{"id":"original"}]`)}
	if err := saveDocumentConversation(t.Context(), s.Store.DB, "doc", "api", state); err != nil {
		t.Fatal(err)
	}
	for _, next := range []string{base, base + "-other"} {
		key, legacy := documentConversationKeys(next, "")
		loaded, err := s.Store.documentConversation(t.Context(), "doc", "api", key, legacy...)
		if err != nil || loaded.ConnectionKey != key {
			t.Fatal(loaded, err)
		}
		if (len(loaded.PiEntries) > 0) != (next == base) {
			t.Fatal("pre-upgrade connection match", next, loaded)
		}
	}
}

func TestPiCompactionRestoresVerbatimPassageAndKeepsTurnUsage(t *testing.T) {
	s, agent := prepareConversationFixture(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !continueTestModels(w, r) {
			t.Errorf("unexpected model request %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer upstream.Close()
	configureDocumentAPI(t, s, upstream.URL)
	// Exercise the host protocol deterministically, including compaction between tool calls.
	node, err := exec.LookPath("node")
	if err != nil {
		t.Fatal(err)
	}
	worker := filepath.Join(t.TempDir(), "worker.mjs")
	script := `import {createInterface} from "node:readline";
const lines = createInterface({input:process.stdin});
let runId, reads = 0;
const send = e => console.log(JSON.stringify({version:1, runId, ...e}));
const read = () => send({type:"tool", name:"read_passage", id:"read-"+reads, args:{blockId:` + jsonText(agent.corpus.Passages[0].ID) + `}});
for await (const line of lines) {
  const m = JSON.parse(line);
  if (m.type === "start") {
    runId = m.input.runId;
    send({type:"usage", model:"fixture", usage:{input:8, output:2, cacheRead:10, cacheWrite:3}});
    read();
  } else if (m.type === "toolResult") {
    if (++reads === 2) send({type:"compacted"});
    if (reads < 3) { read(); continue; }
    send({type:"usage", model:"fixture", usage:{input:2, output:6, cacheRead:12, cacheWrite:1}});
    send({type:"complete", entries:[], text:"Answer [S1]"});
    process.stdin.destroy();
    break;
  }
}`
	if err := os.WriteFile(worker, []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_NODE", node)
	t.Setenv("NEOREAD_AGENT", worker)
	session := createSessionTest(t, s)
	for i := 0; i < 2; i++ {
		run := awaitRunTest(t, s, startSessionTest(t, s, session, "Read"))
		if run.Status != "completed" {
			t.Fatal(run.Status, run.Error)
		}
		events := run.Events
		if len(events) < 2 || events[len(events)-2].Event != "usage" || events[len(events)-1].Event != "done" {
			t.Fatal(jsonText(events))
		}
		replay := request(t, s, "GET", "/api/documents/doc/chat-sessions/"+session.ID+"/runs/"+run.ID+"/events", nil).Body.String()
		if strings.Count(replay, "event: usage\n") != 1 || !strings.Contains(replay, "event: usage\ndata: "+string(events[len(events)-2].Data)+"\n\nevent: done\n") {
			t.Fatal(replay)
		}
		history, err := s.Store.chatHistory("doc", session.ID)
		if err != nil || len(history) != 2*(i+1) {
			t.Fatal(len(history), err)
		}
		message := history[len(history)-1]
		u := message.Usage
		if u == nil || u.Model != "fixture" || u.Calls != 2 || u.InputTokens != 36 || u.OutputTokens != 8 || u.TotalTokens != 44 || u.CachedInputTokens == nil || *u.CachedInputTokens != 22 || u.CacheWriteInputTokens == nil || *u.CacheWriteInputTokens != 4 || u.ElapsedMs <= 0 || jsonText(u) != string(events[len(events)-2].Data) {
			t.Fatalf("saved and streamed usage: %+v, %s", u, events[len(events)-2].Data)
		}
		if out := request(t, s, "GET", "/api/documents/doc/messages/"+message.ID+"/sources/S1", nil); out.Code != 200 {
			t.Fatal(out.Body.String())
		}
		var raw string
		if err := s.Store.DB.QueryRow("SELECT body FROM chat_agent_runs WHERE json_extract(body,'$.messageId')=?", message.ID).Scan(&raw); err != nil {
			t.Fatal(err)
		}
		var trace struct{ Tools []documentToolTrace }
		if err := json.Unmarshal([]byte(raw), &trace); err != nil || len(trace.Tools) != 3 {
			t.Fatal(err, raw)
		}
		var original map[string]any
		for j, call := range trace.Tools {
			var result struct{ Items []map[string]any }
			if err := json.Unmarshal(call.Result, &result); err != nil || len(result.Items) != 1 {
				t.Fatal(err, string(call.Result))
			}
			item := result.Items[0]
			if j == 1 {
				if _, hasText := item["text"]; hasText || item["alreadyRead"] != true || !strings.Contains(fmt.Sprint(item["note"]), "[S1]") {
					t.Fatal("repeat", item)
				}
				delete(item, "alreadyRead")
				delete(item, "note")
				if jsonText(item) != jsonText(original) {
					t.Fatal("changed provenance", item, original)
				}
			} else {
				if item["sourceId"] != "S1" || item["text"] != agent.corpus.Passages[0].Text {
					t.Fatal("verbatim", item)
				}
				delete(item, "text")
				original = item
			}
		}
	}
}

func TestTurnUsageTracksLastRequestAlongsideCumulativeTokens(t *testing.T) {
	chat := &chatInput{}
	sink := chat.turnUsageSink("model", 128000, nil)
	for _, input := range []int64{24000, 32000} {
		err := sink(UsageCall{Status: "complete", Models: []ModelTokens{{Model: "model", Tokens: &TokenCounts{InputTokens: input, OutputTokens: 100, TotalTokens: input + 100}}}})
		if err != nil {
			t.Fatal(err)
		}
	}
	usage := chat.usageSnapshot()
	if usage == nil || usage.InputTokens != 56000 || usage.LastInputTokens != 32000 || usage.ContextWindow != 128000 {
		t.Fatal(usage)
	}
}
