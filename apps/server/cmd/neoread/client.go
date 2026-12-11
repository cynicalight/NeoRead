package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"time"
)

// exitError carries the process exit status: 1 for failures, 2 for usage
// mistakes and 3 when NeoRead is not running.
type exitError struct {
	code    int
	message string
}

func (e exitError) Error() string { return e.message }
func usageError(format string, args ...any) error {
	return exitError{2, fmt.Sprintf(format, args...)}
}

var errNotRunning = exitError{3, "NeoRead 没有运行。请先打开 NeoRead 桌面版，再运行此命令。"}

type discovery struct {
	URL     string `json:"url"`
	Token   string `json:"token"`
	Version string `json:"version"`
}

// libraryDir is the desktop app's library unless --data or NEOREAD_DATA names
// another one, such as the `.neoread` directory used by `pnpm dev`.
func libraryDir(flagValue string) (string, error) {
	if flagValue != "" {
		return filepath.Abs(flagValue)
	}
	if env := os.Getenv("NEOREAD_DATA"); env != "" {
		return filepath.Abs(env)
	}
	config, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return desktopLibraryDir(filepath.Join(config, "NeoRead"))
}

// The desktop keeps this pointer outside the library so it survives relocation.
func desktopLibraryDir(userData string) (string, error) {
	data, err := os.ReadFile(filepath.Join(userData, "library-location.json"))
	if errors.Is(err, os.ErrNotExist) {
		return filepath.Join(userData, "library"), nil
	}
	if err != nil {
		return "", err
	}
	var location struct {
		Directory string `json:"directory"`
	}
	if err := json.Unmarshal(data, &location); err != nil || !filepath.IsAbs(location.Directory) {
		return "", errors.New("保存的书库位置无效，请检查 library-location.json")
	}
	return location.Directory, nil
}

type client struct {
	base    string
	token   string
	version string
	library string
	http    *http.Client
}

func connect(dataFlag string) (*client, error) {
	dir, err := libraryDir(dataFlag)
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(filepath.Join(dir, "server.json"))
	if errors.Is(err, os.ErrNotExist) {
		return nil, errNotRunning
	}
	if err != nil {
		return nil, fmt.Errorf("无法读取 %s：%w", filepath.Join(dir, "server.json"), err)
	}
	var d discovery
	if err = json.Unmarshal(data, &d); err != nil || d.URL == "" || d.Token == "" {
		return nil, errors.New("NeoRead 的连接信息无效，请重新启动 NeoRead")
	}
	u, err := url.Parse(d.URL)
	if err != nil || u.Scheme != "http" || (u.Hostname() != "127.0.0.1" && u.Hostname() != "localhost") {
		// The token must never leave this machine.
		return nil, errors.New("NeoRead 的连接地址不是本机地址，已拒绝连接")
	}
	return &client{base: d.URL, token: d.Token, version: d.Version, library: dir, http: &http.Client{Timeout: 5 * time.Minute}}, nil
}

type apiError struct {
	Status int
	Body   map[string]any
}

func (e apiError) Error() string {
	if message, ok := e.Body["error"].(string); ok && message != "" {
		return message
	}
	return fmt.Sprintf("NeoRead 返回了 HTTP %d", e.Status)
}

func (c *client) do(method, path string, body io.Reader, contentType string, out any) (int, error) {
	req, err := http.NewRequest(method, c.base+path, body)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	res, err := c.http.Do(req)
	if err != nil {
		// A stale discovery file from a crash points at a closed port.
		return 0, errNotRunning
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 256<<20))
	if err != nil {
		return res.StatusCode, err
	}
	if res.StatusCode >= 400 {
		e := apiError{Status: res.StatusCode, Body: map[string]any{}}
		_ = json.Unmarshal(data, &e.Body)
		if res.StatusCode == 401 {
			return res.StatusCode, exitError{3, "NeoRead 的连接信息已过期，请重新启动 NeoRead"}
		}
		return res.StatusCode, e
	}
	if out != nil {
		if err = json.Unmarshal(data, out); err != nil {
			return res.StatusCode, fmt.Errorf("无法解析 NeoRead 的响应：%w", err)
		}
	}
	return res.StatusCode, nil
}

func (c *client) get(path string, query url.Values, out any) error {
	if len(query) > 0 {
		path += "?" + query.Encode()
	}
	_, err := c.do("GET", path, nil, "", out)
	return err
}

func (c *client) sendJSON(method, path string, payload any, out any) (int, error) {
	data, err := json.Marshal(payload)
	if err != nil {
		return 0, err
	}
	return c.do(method, path, bytes.NewReader(data), "application/json", out)
}

func (c *client) post(path string, payload any, out any) (int, error) {
	if payload == nil {
		return c.do("POST", path, nil, "", out)
	}
	return c.sendJSON("POST", path, payload, out)
}

func (c *client) patch(path string, payload any, out any) error {
	_, err := c.sendJSON("PATCH", path, payload, out)
	return err
}

func (c *client) put(path string, payload any, out any) error {
	_, err := c.sendJSON("PUT", path, payload, out)
	return err
}

func (c *client) delete(path string) error {
	_, err := c.do("DELETE", path, nil, "", nil)
	return err
}

// uploadAttachment streams a single local file under the "file" multipart field
// required by addPaperAttachment.
func (c *client) uploadAttachment(documentID, path string, out any) (int, error) {
	file, err := os.Open(path)
	if err != nil {
		return 0, err
	}
	defer file.Close()

	pr, pw := io.Pipe()
	form := multipart.NewWriter(pw)
	contentType := form.FormDataContentType()
	writeErr := make(chan error, 1)
	go func() {
		var err error
		defer func() {
			_ = pw.CloseWithError(err)
			writeErr <- err
		}()
		var part io.Writer
		part, err = form.CreateFormFile("file", filepath.Base(path))
		if err != nil {
			return
		}
		if _, err = io.Copy(part, file); err != nil {
			return
		}
		err = form.Close()
	}()

	status, err := c.do("POST", "/api/documents/"+url.PathEscape(documentID)+"/attachments", pr, contentType, out)
	_ = pr.Close()
	wErr := <-writeErr
	if err != nil {
		return status, err
	}
	if wErr != nil {
		return status, wErr
	}
	return status, nil
}

// downloadFile streams an authenticated binary response into destPath atomically.
func (c *client) downloadFile(path, destPath string) (int64, error) {
	req, err := http.NewRequest("GET", c.base+path, nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	res, err := c.http.Do(req)
	if err != nil {
		return 0, errNotRunning
	}
	defer res.Body.Close()
	if res.StatusCode >= 400 {
		data, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
		e := apiError{Status: res.StatusCode, Body: map[string]any{}}
		_ = json.Unmarshal(data, &e.Body)
		if res.StatusCode == 401 {
			return 0, exitError{3, "NeoRead 的连接信息已过期，请重新启动 NeoRead"}
		}
		return 0, e
	}
	dir := filepath.Dir(destPath)
	tmp, err := os.CreateTemp(dir, ".neoread-download-*")
	if err != nil {
		return 0, err
	}
	tmpName := tmp.Name()
	success := false
	defer func() {
		if !success {
			_ = tmp.Close()
			_ = os.Remove(tmpName)
		}
	}()
	written, err := io.Copy(tmp, res.Body)
	if err != nil {
		return 0, err
	}
	if err = tmp.Close(); err != nil {
		return 0, err
	}
	if err = os.Rename(tmpName, destPath); err != nil {
		return 0, err
	}
	success = true
	return written, nil
}

// upload sends one file the way the desktop import does.
func (c *client) upload(path, library string, allowLarge bool, out any) (int, error) {
	file, err := os.Open(path)
	if err != nil {
		return 0, err
	}
	defer file.Close()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	_ = form.WriteField("library", library)
	if allowLarge {
		_ = form.WriteField("allowLarge", "1")
	}
	part, err := form.CreateFormFile("file", filepath.Base(path))
	if err != nil {
		return 0, err
	}
	if _, err = io.Copy(part, file); err != nil {
		return 0, err
	}
	if err = form.Close(); err != nil {
		return 0, err
	}
	return c.do("POST", "/api/documents", &body, form.FormDataContentType(), out)
}
