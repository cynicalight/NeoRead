package neoread

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func workspaceOpTest(t *testing.T, root *os.Root, permission, op, path, content string) (json.RawMessage, string) {
	t.Helper()
	args := map[string]any{"op": op, "path": path}
	if op == "write" {
		args["content"] = []byte(content)
	}
	blocks, err := runWorkspaceOperation(t.Context(), root, permission, json.RawMessage(jsonText(args)))
	if err != nil {
		t.Fatal(err)
	}
	var result struct {
		Value json.RawMessage
		Code  string
	}
	if err := json.Unmarshal([]byte(blocks[0].(map[string]string)["text"]), &result); err != nil {
		t.Fatal(err)
	}
	return result.Value, result.Code
}

func TestWorkspaceOperationAccess(t *testing.T) {
	directory := t.TempDir()
	root, err := openScopedWorkspace(directory)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	for _, op := range []string{"mkdir", "write"} {
		if _, code := workspaceOpTest(t, root, workReadOnly, op, "refused", "blocked"); code != "EACCES" {
			t.Fatalf("read-only %s: %s", op, code)
		}
	}
	if _, err := root.Stat("refused"); !os.IsNotExist(err) {
		t.Fatal("read-only request changed the workspace", err)
	}
	if _, code := workspaceOpTest(t, root, workWorkspaceWrite, "mkdir", "notes", ""); code != "" {
		t.Fatal(code)
	}
	const name = "notes/résumé.txt"
	for _, text := range []string{"先读原文", ""} {
		if _, code := workspaceOpTest(t, root, workWorkspaceWrite, "write", name, text); code != "" {
			t.Fatal(code)
		}
		value, code := workspaceOpTest(t, root, workReadOnly, "read", name, "")
		var file struct{ Data []byte }
		if err := json.Unmarshal(value, &file); err != nil || code != "" || string(file.Data) != text {
			t.Fatal(string(value), code, err)
		}
	}
	// Content sniffing must not rely on an extension or a Node-local file.
	gif := "GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;"
	if err := root.WriteFile("figure", []byte(gif), 0600); err != nil {
		t.Fatal(err)
	}
	value, code := workspaceOpTest(t, root, workReadOnly, "read", "figure", "")
	var image struct {
		Data []byte
		Mime string
	}
	if err := json.Unmarshal(value, &image); err != nil || code != "" || image.Mime != "image/gif" || string(image.Data) != gif {
		t.Fatal(string(value), code, err)
	}
	if _, code := workspaceOpTest(t, root, workReadOnly, "read", "missing", ""); code != "ENOENT" {
		t.Fatalf("Pi cannot try alternate spellings: %s", code)
	}
	if _, code := workspaceOpTest(t, root, workReadOnly, "read", "notes", ""); code != "EISDIR" {
		t.Fatalf("directory read: %s", code)
	}
	if _, code := workspaceOpTest(t, root, workFullAccess, "read", name, ""); code != "EACCES" {
		t.Fatalf("non-scoped session gained access to a restricted root: %s", code)
	}
	if _, code := workspaceOpTest(t, root, workWorkspaceWrite, "write", name, "bad\x00text"); code == "" {
		t.Fatal("accepted binary content as text")
	}
	if err := os.Truncate(filepath.Join(directory, name), workspaceFileLimit+1); err != nil {
		t.Fatal(err)
	}
	if _, code := workspaceOpTest(t, root, workReadOnly, "read", name, ""); code != "EFBIG" {
		t.Fatalf("oversize file: %s", code)
	}
}

func TestWorkspaceOperationLinks(t *testing.T) {
	parent := t.TempDir()
	dir := filepath.Join(parent, "workspace")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	root, err := openScopedWorkspace(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	outside := filepath.Join(parent, "private.txt")
	if err := os.WriteFile(outside, []byte("outside"), 0600); err != nil {
		t.Fatal(err)
	}
	deny := func(t *testing.T, op, path string) {
		t.Helper()
		if _, code := workspaceOpTest(t, root, workWorkspaceWrite, op, path, "changed"); code == "" {
			t.Fatalf("%s escaped the root via %s", op, path)
		}
	}
	for _, path := range []string{outside, "../private.txt", "nested/../../private.txt"} {
		deny(t, "read", path)
		deny(t, "write", path)
	}
	t.Run("symlink", func(t *testing.T) {
		if err := os.Symlink(parent, filepath.Join(dir, "redirect")); err != nil {
			t.Skipf("cannot create a directory symlink: %v", err)
		}
		deny(t, "stat", "redirect")
		deny(t, "list", "redirect")
		deny(t, "mkdir", "redirect/subdir")
		deny(t, "read", "redirect/private.txt")
		deny(t, "write", "redirect/private.txt")
		if err := os.Symlink("../private.txt", filepath.Join(dir, "link")); err != nil {
			t.Fatal(err)
		}
		deny(t, "write", "link")
		deny(t, "read", "link")
	})
	t.Run("hardlink", func(t *testing.T) {
		if err := os.Link(outside, filepath.Join(dir, "alias")); err != nil {
			t.Skipf("cannot create a hard link: %v", err)
		}
		if _, code := workspaceOpTest(t, root, workWorkspaceWrite, "write", "alias", "local"); code != "" {
			t.Fatal(code)
		}
		if data, err := root.ReadFile("alias"); err != nil || string(data) != "local" {
			t.Fatalf("replacement failed: %q %v", data, err)
		}
	})
	if data, err := os.ReadFile(outside); err != nil || string(data) != "outside" {
		t.Fatal("operation altered a file outside the workspace", err)
	}
}
