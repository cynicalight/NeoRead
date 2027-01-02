package neoread

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDiagramInstructions(t *testing.T) {
	reader := AIInput{Chat: &chatInput{Agent: &documentAgent{}}}
	for _, tools := range []chatTools{{}, {documents: true}, {documents: true, pages: true}} {
		system := reader.chatSystemPrompt(tools)
		for _, marker := range []string{"mermaid", "viewBox", "foreignObject", "KaTeX"} {
			if strings.Count(system, marker) != 1 {
				t.Errorf("missing or conflicting %s guidance for %+v", marker, tools)
			}
		}
		if strings.Contains(system, "read_pdf_pages") != tools.pages {
			t.Error("drawing a diagram must not imply the ability to inspect PDF pages")
		}
	}
	if !strings.Contains(readerSystemPrompt, "svg block") || strings.Contains(translationSystemPrompt, "svg block") {
		t.Error("unexpected diagram guidance outside chat")
	}
}

func TestChatPromptScopeAndTaskIsolation(t *testing.T) {
	tools := chatTools{library: true, documents: true, proposals: true}
	chat := &chatInput{SessionID: "shared", Libraries: []string{"papers"}, Question: "PRIVATE-QUESTION", CurrentText: "PRIVATE-EXCERPT"}
	in := AIInput{Chat: chat}
	workbench := in.chatSystemPrompt(tools)
	if !strings.Contains(workbench, paperInstructions) || !strings.Contains(workbench, "publish=true") ||
		strings.Contains(workbench, "相对路径 path") || strings.Contains(workbench, "[S1]") ||
		!strings.Contains(workbench, "[R1]") || strings.Contains(workbench, "PRIVATE-") {
		t.Fatal("workbench confused focus, file delivery or user data with system policy")
	}
	// A book can live in the paper library. Switching focus must not inherit the scope's genre.
	doc := Document{Category: "book", Library: "papers", Type: "pdf"}
	chat.DocumentID, chat.Agent, chat.readingKind = "book-id", &documentAgent{}, doc.readingKind()
	book := in.chatSystemPrompt(tools)
	if !strings.Contains(book, "剧透") || !strings.Contains(book, "[S1]") || strings.Contains(book, paperInstructions) {
		t.Fatal("focused book lost spoiler or citation rules, or inherited paper review guidance")
	}
	venue := AIInput{SystemPrompt: venueLookupInstructions, Chat: &chatInput{}}
	if got := venue.chatSystemPrompt(chatTools{web: true}); !strings.HasPrefix(got, venueLookupInstructions) || strings.Contains(got, chatInstructions) || strings.Contains(got, "mermaid") {
		t.Fatal("venue JSON task inherited conversational guidance")
	}
}

func TestChatInstructionsRespectToolBoundaries(t *testing.T) {
	in := AIInput{Chat: &chatInput{SessionID: "shared", WorkDirectory: "docs", WorkPermission: workReadOnly}}
	limited := in.chatSystemPrompt(chatTools{library: true})
	if !strings.Contains(limited, "工作区文件仅可查看") || !strings.Contains(limited, "未开启联网搜索") ||
		strings.Contains(limited, "library_import") || strings.Contains(limited, "present_artifact") || strings.Contains(limited, "read_passage") {
		t.Fatal("a restricted run advertised unavailable tools or lost a restriction")
	}
	in.Chat.WorkPermission = workDefault
	in.Chat.DocumentID, in.Chat.Agent = "pdf", &documentAgent{}
	full := in.chatSystemPrompt(chatTools{documents: true, pages: true, library: true, localImport: true, web: true, proposals: true})
	if !strings.Contains(full, "read_pdf_pages 一次可查看") || !strings.Contains(full, "用 library_import 导入") ||
		!strings.Contains(full, "present_artifact") || !strings.Contains(full, "已为本轮开启联网搜索") ||
		strings.Contains(full, "工作区文件仅可查看") || strings.Contains(full, "read_pdf_pages 未注册") {
		t.Fatal("document instructions contradicted the enabled tools")
	}
}

func TestDocumentReadingPromptGuidance(t *testing.T) {
	reader := AIInput{Chat: &chatInput{Agent: &documentAgent{}}}
	textOnly := reader.chatSystemPrompt(chatTools{documents: true})
	withPages := reader.chatSystemPrompt(chatTools{documents: true, pages: true})
	for _, system := range []string{textOnly, withPages} {
		for _, want := range []string{
			"不要为了重复确认再次调用 search_document 或 read_passage",
			"切勿在正文中写出不带方括号的内部编号",
		} {
			if !strings.Contains(system, want) {
				t.Errorf("document system prompt missing %q", want)
			}
		}
	}
	if strings.Contains(textOnly, "read_pdf_pages") {
		t.Error("text-only document prompt must not advertise read_pdf_pages")
	}
	for _, want := range []string{
		"引用 read_pdf_pages 返回的页面图像时",
		"提及图表位置时请写页码或图号并用 [S1] 标注来源",
	} {
		if !strings.Contains(withPages, want) {
			t.Errorf("page-enabled document prompt missing %q", want)
		}
	}
}

// Inspect instructions at the provider boundary, for text and image requests.
func TestAPISystemPrompt(t *testing.T) {
	for _, vision := range []bool{false, true} {
		t.Run(fmt.Sprintf("image=%t", vision), func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var body struct {
					Messages []struct {
						Role    string          `json:"role"`
						Content json.RawMessage `json:"content"`
					} `json:"messages"`
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Messages) != 2 {
					t.Error("expected system and user messages", err)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				var system string
				if err := json.Unmarshal(body.Messages[0].Content, &system); err != nil || system != readerSystemPrompt || body.Messages[0].Role != "system" || body.Messages[1].Role != "user" {
					t.Error("shared system prompt missing or incorrectly scoped", err)
				}
				if !strings.Contains(string(body.Messages[1].Content), "Explain") || (vision && !strings.Contains(string(body.Messages[1].Content), "data:image/png;base64,")) {
					t.Error("user content lost")
				}
				writeAPIReply(w, "ok")
			}))
			defer upstream.Close()
			in := AIInput{Prompt: "Explain"}
			if vision {
				in.Image = []byte{1}
			}
			if _, err := invokeAPI(t.Context(), APIConnection{URL: upstream.URL, Model: "test"}, in, nil); err != nil {
				t.Fatal(err)
			}
		})
	}
}
