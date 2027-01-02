package neoread

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestSkillSourceBoundary(t *testing.T) {
	for _, raw := range []string{"https://github.com/org/repo/tree/main/skills/a", "https://github.com/org/repo/blob/main/skills/a/SKILL.md", "https://raw.githubusercontent.com/org/repo/refs/heads/main/skills/a/SKILL.md"} {
		got, err := parseSkillSource(raw)
		if err != nil || !got.archive || got.url != "https://codeload.github.com/org/repo/tar.gz/main" || got.directory != "skills/a" {
			t.Errorf("%s: %+v %v", raw, got, err)
		}
	}
	if direct, err := parseSkillSource("https://example.org/a/SKILL.md"); err != nil || direct.archive {
		t.Fatal(direct, err)
	}
	for _, raw := range []string{"http://example.org/SKILL.md", "https://example.org:444/SKILL.md", "https://a:b@example.org/SKILL.md", "https://example.org/SKILL.md?key=s", "https://example.org/SKILL.md#secret", "https://github.com/org/repo/tree/main/%2e%2e", "https://github.com/org/repo/blob/main/run.sh", "file:///SKILL.md"} {
		if _, err := parseSkillSource(raw); err == nil {
			t.Errorf("accepted %s", raw)
		}
	}
	for _, addr := range []string{"127.0.0.1:443", "[::1]:443", "[::ffff:192.168.0.1]:443", "100.64.0.1:443", "169.254.169.254:443", "10.2.3.4:443", "[fd00::1]:443", "[64:ff9b::a00:1]:443", "[2002:7f00:1::]:443"} {
		if skillDialControl("tcp", addr, nil) == nil {
			t.Errorf("allowed %s", addr)
		}
	}
	if skillDialControl("tcp", "1.1.1.1:443", nil) != nil {
		t.Fatal("public IP rejected")
	}
}

func TestSkillArchiveBoundary(t *testing.T) {
	archive := func(file string, kind byte) *bytes.Buffer {
		var buf bytes.Buffer
		z := gzip.NewWriter(&buf)
		a := tar.NewWriter(z)
		if err := a.WriteHeader(&tar.Header{Name: "pax_global_header", Typeflag: tar.TypeXGlobalHeader, PAXRecords: map[string]string{"comment": "commit"}}); err != nil {
			t.Fatal(err)
		}
		add := func(name, content string, flag byte) {
			t.Helper()
			h := &tar.Header{Name: "repo-main/" + name, Typeflag: flag, Mode: 0755, Size: int64(len(content))}
			if err := a.WriteHeader(h); err != nil {
				t.Fatal(err)
			}
			if _, err := a.Write([]byte(content)); err != nil {
				t.Fatal(err)
			}
		}
		add("other/SKILL.md", "ignore", tar.TypeReg)
		add("a/SKILL.md", "manifest", tar.TypeReg)
		data := "sample"
		if kind != tar.TypeReg {
			data = ""
		}
		add("a/"+file, data, kind)
		if err := a.Close(); err != nil {
			t.Fatal(err)
		}
		if err := z.Close(); err != nil {
			t.Fatal(err)
		}
		return &buf
	}
	got, err := readSkillArchive(archive("scripts/tool.py", tar.TypeReg), "a")
	if err != nil || len(got) != 2 || string(got["scripts/tool.py"]) != "sample" {
		t.Fatal(got, err)
	}
	for _, p := range []string{"../outside", "/etc/passwd", `..\file`, "file:stream", ".pi/extensions/bad.js", "nested/SKILL.md", "skill.MD", "SKILL.md"} {
		if _, err := readSkillArchive(archive(p, tar.TypeReg), "a"); err == nil {
			t.Errorf("accepted %s", p)
		}
	}
	for _, kind := range []byte{tar.TypeLink, tar.TypeSymlink, tar.TypeFifo} {
		if _, err := readSkillArchive(archive("link", kind), "a"); err == nil {
			t.Errorf("accepted %v", kind)
		}
	}
}

func TestInstallSkillApproval(t *testing.T) {
	home := localSkillTestHome(t)
	s := testServer(t)
	workspaceRequest(t, s, "POST", "/api/skills/install", `{"url":"https://example.org/SKILL.md"}`, 403)
	workspaceRequest(t, s, "POST", "/api/skills/install", `{"url":"http://127.0.0.1/SKILL.md","approved":true}`, 400)
	workspaceRequest(t, s, "POST", "/api/skills/install", `{"url":"https://127.0.0.1/SKILL.md","approved":true}`, 502)
	if _, err := os.Stat(filepath.Join(home, ".agents")); !os.IsNotExist(err) {
		t.Fatal("unapproved install touched disk")
	}
}

func TestInstallSkillUsingAgent(t *testing.T) {
	piTestRuntime(t)
	home := localSkillTestHome(t)
	s, _ := originalDocumentFixture(t)
	reply := make(chan string, 5)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" {
			respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		var payload struct {
			Messages []struct{ Content string }
			Tools    []any
		}
		if json.NewDecoder(r.Body).Decode(&payload) != nil || len(payload.Tools) != 0 || len(payload.Messages) != 2 || !strings.Contains(payload.Messages[1].Content, "untrusted-content") || strings.Contains(payload.Messages[1].Content, "LOCAL_PRIVATE") {
			t.Error("unexpected model input")
			w.WriteHeader(400)
			return
		}
		select {
		case msg := <-reply:
			writeAPIReply(w, msg)
		default:
			w.WriteHeader(400)
		}
	}))
	defer upstream.Close()
	configureDocumentAPI(t, s, upstream.URL)
	manifest := "---\nname: example\ndescription: fixture\ndisable-model-invocation: true\n---\nuntrusted-content"
	files := map[string][]byte{skillFilename: []byte(manifest), "scripts/example.sh": []byte("exit 1")}
	install := func(answer string, status int) {
		t.Helper()
		reply <- answer
		out := httptest.NewRecorder()
		s.installSkillFiles(out, httptest.NewRequest("POST", "/api/skills/install", nil), files)
		if out.Code != status {
			t.Fatalf("%d: %s", out.Code, out.Body.String())
		}
	}
	const accept = `{"index":1,"name":"example"}`
	install(`{"index":0}`, 422)
	install(`{"index":1,"name":"different"}`, 422)
	other := writeLocalSkillTestFile(t, filepath.Join(home, ".claude", "skills", "example", skillFilename), manifest+" LOCAL_PRIVATE")
	install(accept, 409)
	if err := os.Remove(other); err != nil {
		t.Fatal(err)
	}
	install(accept, 201)
	install(accept, 409)
	root := filepath.Join(home, ".agents", "skills", "example")
	for file, data := range files {
		path := filepath.Join(root, file)
		got, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(got, data) {
			t.Fatalf("%s: %v", file, err)
		}
		if info, err := os.Stat(path); err != nil || runtime.GOOS != "windows" && info.Mode().Perm()&0111 != 0 {
			t.Fatal("unexpected executable")
		}
	}
	if list := listLocalSkillsForTest(t, s); len(list) != 1 || list[0].Name != "example" {
		t.Fatalf("not discoverable: %v", list)
	}
}

func TestPublishSkillFailure(t *testing.T) {
	home := localSkillTestHome(t)
	files := map[string][]byte{skillFilename: []byte("skill"), "assets/sub/a": []byte("data")}
	if err := publishSkill("bad", files, func() bool { return false }); !errors.Is(err, errNotDiscovered) {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(home, ".agents", "skills", "bad")); !os.IsNotExist(err) {
		t.Fatal("incomplete skill remains")
	}
	path := writeLocalSkillTestFile(t, filepath.Join(home, ".agents", "skills", "protected", "sentinel"), "original")
	if err := publishSkill("protected", files, func() bool { return true }); !errors.Is(err, os.ErrExist) {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(path); err != nil || string(b) != "original" {
		t.Fatal("existing directory modified")
	}
}
