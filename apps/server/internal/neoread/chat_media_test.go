package neoread

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestChatMediaOwnershipAndDeletion(t *testing.T) {
	s := testServer(t)
	workspace := registerWorkspaceTest(t, s, t.TempDir())
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, workspace.ID)
	other := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, workspace.ID)
	data, _, err := visionProbe()
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(workspace.Directory, "chart.png")
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	draft, reason := prepareWorkbenchArtifact(t.Context(), workspace.Directory, json.RawMessage(`{"title":"Plot","path":"chart.png"}`))
	if reason != "" {
		t.Fatal(reason)
	}
	chat := &chatInput{server: s, SessionID: session.ID, WorkDirectory: session.WorkDirectory, artifactDrafts: []workbenchArtifactDraft{draft}, toolImages: [][]byte{data}}
	if err := s.Store.saveChatAnswer(t.Context(), chat, "Result", ""); err != nil {
		t.Fatal(err)
	}
	a := decodeBody[[]workbenchArtifact](t, workspaceRequest(t, s, "GET", workbenchArtifactTestPath, "", 200))[0]
	base := "/api/chat-sessions/" + session.ID + "/messages/" + a.MessageID + "/media/"
	for _, key := range []string{"0", "artifact-" + a.ID} {
		url := base + key
		res := request(t, s, "GET", url, nil)
		if res.Code != 200 || !bytes.Equal(data, res.Body.Bytes()) || res.Header().Get("Content-Type") != "image/png" || res.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Fatalf("unexpected image %s: %d", key, res.Code)
		}
		sum := sha256.Sum256(data)
		if res.Header().Get("Content-Digest") != "sha-256=:"+base64.StdEncoding.EncodeToString(sum[:])+":" {
			t.Fatalf("wrong PNG digest for %s", key)
		}
		for _, wrong := range []string{strings.Replace(url, session.ID, other.ID, 1), strings.Replace(url, a.MessageID, "other", 1)} {
			if r := request(t, s, "GET", wrong, nil); r.Code != 404 || r.Header().Get("Content-Digest") != "" {
				t.Fatalf("other owner: %d", r.Code)
			}
		}
		unauth := httptest.NewRecorder()
		s.Handler().ServeHTTP(unauth, httptest.NewRequest(http.MethodGet, "http://127.0.0.1:17840"+url, nil))
		if unauth.Code != 401 {
			t.Fatal(unauth.Code)
		}
	}
	if err := os.WriteFile(path, []byte("not an image"), 0600); err != nil {
		t.Fatal(err)
	}
	if r := request(t, s, "GET", base+"artifact-"+a.ID, nil); r.Code != 409 {
		t.Fatalf("changed: %d", r.Code)
	}
	workspaceRequest(t, s, "DELETE", "/api/chat-sessions/"+session.ID, "", 200)
	var count int
	if err := s.Store.DB.QueryRow("SELECT count(*) FROM chat_images").Scan(&count); err != nil || count != 0 {
		t.Fatalf("orphaned images: %d %v", count, err)
	}
}

func TestChatMediaDigestAfterConversion(t *testing.T) {
	s := testServer(t)
	workspace := registerWorkspaceTest(t, s, t.TempDir())
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, workspace.ID)
	var raw bytes.Buffer
	if err := jpeg.Encode(&raw, image.NewGray(image.Rect(0, 0, 2, 2)), nil); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(workspace.Directory, "photo.jpg"), raw.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	draft, reason := prepareWorkbenchArtifact(t.Context(), workspace.Directory, json.RawMessage(`{"title":"Photo","path":"photo.jpg"}`))
	if reason != "" {
		t.Fatal(reason)
	}
	chat := &chatInput{server: s, SessionID: session.ID, WorkDirectory: session.WorkDirectory, artifactDrafts: []workbenchArtifactDraft{draft}}
	if err := s.Store.saveChatAnswer(t.Context(), chat, "Photo", ""); err != nil {
		t.Fatal(err)
	}
	a := decodeBody[[]workbenchArtifact](t, workspaceRequest(t, s, "GET", workbenchArtifactTestPath, "", 200))[0]
	res := request(t, s, "GET", "/api/chat-sessions/"+session.ID+"/messages/"+a.MessageID+"/media/artifact-"+a.ID, nil)
	sum := sha256.Sum256(res.Body.Bytes())
	if res.Code != 200 || http.DetectContentType(res.Body.Bytes()) != "image/png" || res.Header().Get("Content-Digest") != "sha-256=:"+base64.StdEncoding.EncodeToString(sum[:])+":" {
		t.Fatal("digest must identify the delivered PNG rather than the original JPEG")
	}
}

func TestChatMediaTurnScope(t *testing.T) {
	data, _, err := visionProbe()
	if err != nil {
		t.Fatal(err)
	}
	question := map[string]any{"type": "message", "message": map[string]any{"role": "user", "content": []any{piImage(data)}}}
	result := func(failed bool, parts ...any) any {
		return map[string]any{"type": "message", "message": map[string]any{"role": "toolResult", "isError": failed, "content": parts}}
	}
	unsafe := piImage(data)
	unsafe["mimeType"] = "image/svg+xml"
	entries := []any{question, result(false, piImage(data)), question, result(true, piImage(data)), result(false, unsafe, piImage([]byte("<svg/>")), piImage(data))}
	got := turnToolImages(json.RawMessage(jsonText(entries)))
	if len(got) != 1 || !bytes.Equal(got[0], data) {
		t.Fatalf("wrong turn: %d", len(got))
	}
	entries = append(entries, result(false, piImage(data), piImage(data), piImage(data), piImage(data)))
	if got := turnToolImages(json.RawMessage(jsonText(entries))); len(got) != 4 {
		t.Fatal(len(got))
	}
}

func TestChatMediaSlideLimits(t *testing.T) {
	deck := func(slides int, extra string) []byte {
		var b bytes.Buffer
		z := zip.NewWriter(&b)
		parts := map[string]string{"[Content_Types].xml": "<Types/>", "ppt/_rels/presentation.xml.rels": "<Relationships/>", "ppt/presentation.xml": "<presentation>" + strings.Repeat("<sldId/>", slides) + "</presentation>"}
		if extra != "" {
			parts[extra] = "<svg/>"
		}
		for name, content := range parts {
			w, err := z.Create(name)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = w.Write([]byte(content)); err != nil {
				t.Fatal(err)
			}
		}
		if err := z.Close(); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}
	if !safeSlideDeck(deck(3, "")) {
		t.Fatal("expected three pages")
	}
	for _, data := range [][]byte{deck(201, ""), deck(0, ""), deck(1, "ppt/media/unsafe.svg"), deck(1, "ppt/vbaProject.bin"), deck(1, "../outside"), []byte("not a presentation")} {
		if safeSlideDeck(data) {
			t.Fatal("unsafe deck accepted")
		}
	}
}
