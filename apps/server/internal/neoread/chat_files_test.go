package neoread

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type chatUpload struct {
	name string
	data []byte
}

func postChatFiles(t *testing.T, s *Server, path, input string, files ...chatUpload) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	if err := form.WriteField("input", input); err != nil {
		t.Fatal(err)
	}
	for _, upload := range files {
		part, err := form.CreateFormFile("files", upload.name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = part.Write(upload.data); err != nil {
			t.Fatal(err)
		}
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "http://127.0.0.1:17840"+path+"/chat", &body)
	r.Header.Set("Authorization", "Bearer test-secret")
	r.Header.Set("Content-Type", form.FormDataContentType())
	out := httptest.NewRecorder()
	s.Handler().ServeHTTP(out, r)
	return out
}

func TestChatFileDelivery(t *testing.T) {
	piTestRuntime(t)
	s, _ := prepareConversationFixture(t)
	pixels, _, err := visionProbe()
	if err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		raw, _ := io.ReadAll(r.Body)
		for _, want := range []string{"test prompt", "SAMPLE-ATTACHMENT-TEXT", imageData(pixels)} {
			if !bytes.Contains(raw, []byte(want)) {
				t.Errorf("missing provider input (length %d)", len(want))
			}
		}
		writeAPIReply(w, "file answer")
	}))
	defer upstream.Close()
	configureDocumentAPI(t, s, upstream.URL)
	config := s.aiConfig()
	cap := config.Capabilities["api:test"]
	cap.Vision = true
	config.Capabilities["api:test"] = cap
	if err := s.writeAIConfig(config); err != nil {
		t.Fatal(err)
	}
	for _, collection := range []string{"/api/chat-sessions", "/api/documents/doc/chat-sessions"} {
		t.Run(collection, func(t *testing.T) {
			var session ChatSession
			created := request(t, s, "POST", collection, strings.NewReader(`{"provider":"api"}`))
			if created.Code != 201 || json.Unmarshal(created.Body.Bytes(), &session) != nil {
				t.Fatal(created.Body.String())
			}
			path := collection + "/" + session.ID
			posted := postChatFiles(t, s, path, `{"provider":"api","prompt":"test prompt","context":""}`, chatUpload{"clip.png", pixels}, chatUpload{"notes.md", []byte("SAMPLE-ATTACHMENT-TEXT")})
			var run ChatRun
			if posted.Code != 202 || json.Unmarshal(posted.Body.Bytes(), &run) != nil {
				t.Fatal(posted.Code, posted.Body.String())
			}
			result := request(t, s, "GET", path+"/runs/"+run.ID+"/events", nil)
			if !strings.Contains(result.Body.String(), "event: done") {
				t.Fatal(result.Body.String())
			}
			history := request(t, s, "GET", path+"/messages", nil)
			var messages []Message
			if json.Unmarshal(history.Body.Bytes(), &messages) != nil || len(messages) != 2 || len(messages[0].Attachments) != 2 || messages[0].Attachments[1].Caption != "notes.md" || !strings.Contains(messages[0].Context, "SAMPLE-ATTACHMENT-TEXT") || messages[1].Content != "file answer" {
				t.Fatal(history.Body.String())
			}
			image := request(t, s, "GET", "/api/chat-sessions/"+session.ID+"/messages/"+messages[0].ID+"/media/0", nil)
			if messages[0].ImageCount != 1 || messages[1].ImageCount != 0 || image.Code != 200 || !bytes.Equal(image.Body.Bytes(), pixels) {
				t.Fatalf("saved upload count=%d image=%d", messages[0].ImageCount, image.Code)
			}
		})
	}
}

func TestChatFileRejectionDoesNotSaveQuestion(t *testing.T) {
	s, _ := imageFixture(t)
	session := createSessionTest(t, s)
	path := "/api/documents/doc/chat-sessions/" + session.ID
	valid := chatUpload{"ok.txt", []byte("ok")}
	for _, files := range [][]chatUpload{
		{{"bad.png", []byte("not pixels")}}, {{"empty.md", nil}}, {{"binary.txt", []byte{0, 1}}}, {{"archive.zip", []byte("bytes")}},
		{{"big.txt", bytes.Repeat([]byte("a"), chatContextBytes)}}, {valid, valid, valid, valid},
	} {
		res := postChatFiles(t, s, path, `{"provider":"api","prompt":"test","context":"","attachments":["p1-b1"]}`, files...)
		if res.Code != 400 && res.Code != 413 || !strings.Contains(res.Body.String(), "附件") && !strings.Contains(res.Body.String(), "图片") {
			t.Fatalf("%s: %d %s", files[0].name, res.Code, res.Body.String())
		}
	}
	if history, err := s.Store.chatHistory("doc", session.ID); err != nil || len(history) != 0 {
		t.Fatal(err, history)
	}
}
