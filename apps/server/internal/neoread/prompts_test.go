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
	for _, system := range []string{readerSystemPrompt, reader.chatSystemPrompt(chatTools{documents: true}), reader.chatSystemPrompt(chatTools{documents: true, pages: true})} {
		if strings.Count(system, "Mermaid can't draw it (layout, mockup, geometry)? You SHOULD draw it in a svg block; it renders inline as an image.") != 1 {
			t.Error("missing or duplicated SVG guidance")
		}
	}
	if strings.Contains(translationSystemPrompt, "svg block") {
		t.Error("diagram instructions leaked into translation")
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
	for _, system := range []string{reader.chatSystemPrompt(chatTools{documents: true}), reader.chatSystemPrompt(chatTools{documents: true, pages: true})} {
		for _, want := range []string{
			"不要为了重复确认再次调用 search_document 或 read_passage",
			"引用 read_passage 或 read_pdf_pages 返回的来源时",
			"切勿在正文中写出不带方括号的内部编号",
		} {
			if !strings.Contains(system, want) {
				t.Errorf("document system prompt missing %q", want)
			}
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
