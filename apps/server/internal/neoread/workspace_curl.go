package neoread

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"neoread.local/server/internal/runtimeenv"
)

// Keep the URL the only user-controlled input. Curl never opens a destination,
// reads stdin/config, follows redirects, or resolves the verified host again.
var workspaceCurlTool = documentToolDefinition{"workspace_curl", "Download a requested public HTTP(S) file into a new workspace file. GET only, no credentials or custom options. Returns a relative path and size; does not import.", json.RawMessage(`{"type":"object","properties":{"url":{"type":"string","minLength":1}},"required":["url"],"additionalProperties":false}`)}

var nonPublicRanges = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"), netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"), netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"), netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"), netip.MustParsePrefix("2001::/23"),
	netip.MustParsePrefix("2001:db8::/32"), netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("3fff::/20"),
}

func publicDownloadIP(ip net.IPAddr) bool {
	addr, ok := netip.AddrFromSlice(ip.IP)
	addr = addr.Unmap()
	if !ok || ip.Zone != "" || !addr.IsGlobalUnicast() || addr.IsPrivate() || addr.Is6() && addr.As16()[0]>>5 != 1 {
		return false
	}
	for _, prefix := range nonPublicRanges {
		if prefix.Contains(addr) {
			return false
		}
	}
	return true
}

// Only the classification goes to diagnostics. The message is the existing
// user-facing result, never the URL, a process error or filesystem details.
type workspaceDownloadError struct {
	code                   ErrorKind
	phase, reason, message string
}

func (e workspaceDownloadError) Error() string { return e.message }

func workspaceCurlArgs(ctx context.Context, raw string) ([]string, error) {
	ips, err := resolveWebTarget(ctx, raw)
	if err != nil {
		if ctx.Err() != nil {
			return nil, workspaceDownloadError{errorKind(ctx.Err()), "resolve_target", "context_done", err.Error()}
		}
		if errorKind(err) == ErrorConfiguration {
			return nil, workspaceDownloadError{ErrorNetwork, "resolve_target", "dns_failed", err.Error()}
		}
		return nil, workspaceDownloadError{ErrorPermission, "validate_target", "target_rejected", err.Error()}
	}
	for _, address := range ips {
		if !publicDownloadIP(address) {
			return nil, workspaceDownloadError{ErrorPermission, "validate_target", "non_public_address", "仅允许下载公网文件"}
		}
	}
	u, _ := url.Parse(raw)
	u.Fragment = ""
	// Reject credential-bearing query parameters rather than silently changing
	// a signed URL. The same filter protects links displayed in tool activity.
	query, err := url.ParseQuery(u.RawQuery)
	if err != nil || toolSecretPattern.MatchString(raw) {
		return nil, workspaceDownloadError{ErrorPermission, "validate_target", "query_rejected", "仅接受无凭据的公开链接"}
	}
	normalized := *u
	normalized.RawQuery = query.Encode()
	if displayWebURL(raw) != normalized.String() {
		return nil, workspaceDownloadError{ErrorPermission, "validate_target", "query_rejected", "仅接受无凭据的公开链接"}
	}
	port := u.Port()
	if port == "" {
		port = "443"
		if u.Scheme == "http" {
			port = "80"
		}
	}
	if num, err := strconv.ParseUint(port, 10, 16); err != nil || num == 0 || strings.ContainsAny(raw, "\\\r\n\x00") {
		return nil, workspaceDownloadError{ErrorConfiguration, "validate_target", "invalid_address", "下载地址无效"}
	}
	proxy, err := runtimeenv.Proxy((&http.Request{URL: u}).WithContext(ctx))
	if err != nil {
		if ctx.Err() != nil {
			return nil, workspaceDownloadError{errorKind(ctx.Err()), "proxy", "context_done", "无法确认联网设置"}
		}
		return nil, workspaceDownloadError{ErrorConfiguration, "proxy", "proxy_lookup_failed", "无法确认联网设置"}
	}
	args := []string{"-q", "--silent", "--globoff", "--proto", "=http,https", "--max-time", "60",
		"--max-filesize", strconv.FormatInt(maxImportBytes, 10), "--connect-to", "::" + net.JoinHostPort(ips[0].IP.String(), port),
		"--write-out", "%{stderr}%{response_code}\n%{redirect_url}"}
	if proxy != nil {
		if proxy.User != nil || proxy.Scheme != "http" && proxy.Scheme != "https" {
			return nil, workspaceDownloadError{ErrorConfiguration, "proxy", "unsupported_proxy", "当前代理不支持受控下载，请手动下载"}
		}
		// Tunnel to the pinned address instead of letting a proxy resolve it.
		args = append(args, "--proxy", proxy.String(), "--proxytunnel")
	}
	return append(args, "--url", u.String()), nil
}

// Also cap streamed bodies with no Content-Length on older curl versions.
type downloadWriter struct {
	out  io.Writer
	left int64
	err  error // cmd.Run can report a curl exit instead of the underlying write failure.
}

func (w *downloadWriter) Write(data []byte) (int, error) {
	if int64(len(data)) > w.left {
		w.err = errDownloadLimit
		return 0, w.err
	}
	n, err := w.out.Write(data)
	w.left -= int64(n)
	w.err = err
	return n, err
}

var errDownloadLimit = errors.New("下载超过限制")

func workspaceCurlFailure(err, writeErr, statusErr error) error {
	const message = "受控下载失败，请检查系统 curl、网络或文件大小"
	var exit *exec.ExitError
	switch {
	case errors.Is(writeErr, errDownloadLimit):
		return workspaceDownloadError{ErrorLimit, "download", "size_limit", message}
	case writeErr != nil:
		return workspaceDownloadError{ErrorSave, "stage_file", "write_failed", message}
	case statusErr != nil:
		return workspaceDownloadError{ErrorProtocol, "response", "status_too_large", message}
	case !errors.As(err, &exit):
		return workspaceDownloadError{ErrorConfiguration, "curl", "start_failed", message}
	}
	// curl's documented exit codes, not platform-specific stderr text.
	switch exit.ExitCode() {
	case 5:
		return workspaceDownloadError{ErrorNetwork, "proxy", "proxy_resolution_failed", message}
	case 18:
		return workspaceDownloadError{ErrorNetwork, "download", "incomplete_body", message}
	case 28:
		return workspaceDownloadError{ErrorTimeout, "download", "curl_timeout", message}
	case 63:
		return workspaceDownloadError{ErrorLimit, "download", "size_limit", message}
	default:
		return workspaceDownloadError{ErrorNetwork, "curl", "curl_failed", message}
	}
}

func downloadWorkspaceFile(ctx context.Context, root *os.Root, raw string) (any, error) {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	curl := systemCurl()
	if curl == "" {
		return nil, workspaceDownloadError{ErrorCapability, "curl", "curl_unavailable", "系统 curl 不可用，请手动下载"}
	}
	base := "download-" + id()
	part := "." + base + ".part"
	const saveMessage = "无法安全保存下载文件，请检查工作区权限和文件系统"
	file, err := root.OpenFile(part, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		return nil, workspaceDownloadError{ErrorSave, "stage_file", "create_failed", saveMessage}
	}
	defer func() {
		owned := sameWorkspaceFile(root, part, file)
		file.Close()
		if owned {
			root.Remove(part)
		}
	}()
	body := downloadWriter{out: file, left: maxImportBytes}
	for range 8 {
		args, err := workspaceCurlArgs(ctx, raw)
		if err != nil {
			return nil, err
		}
		if file.Truncate(0) != nil {
			return nil, workspaceDownloadError{ErrorSave, "stage_file", "truncate_failed", saveMessage}
		}
		if _, err := file.Seek(0, io.SeekStart); err != nil {
			return nil, workspaceDownloadError{ErrorSave, "stage_file", "seek_failed", saveMessage}
		}
		var status bytes.Buffer
		cmd := runtimeenv.CommandContext(ctx, curl, args...)
		cmd.Env = []string{}
		statusWriter := downloadWriter{out: &status, left: webURLMaxLength + 8}
		cmd.Stdout, cmd.Stderr = &body, &statusWriter
		if err := cmd.Run(); err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, workspaceCurlFailure(err, body.err, statusWriter.err)
		}
		code, next, _ := strings.Cut(status.String(), "\n")
		switch code {
		case "301", "302", "303", "307", "308":
			raw = next
			continue
		case "200":
		default:
			return nil, workspaceDownloadError{ErrorUpstream, "response", "unexpected_status", "来源未返回完整文件，请检查公开链接或稍后再试"}
		}
		var head [1024]byte
		n, err := file.ReadAt(head[:], 0)
		if err != nil && !errors.Is(err, io.EOF) {
			return nil, workspaceDownloadError{ErrorSave, "stage_file", "read_failed", "下载文件为空或不可读"}
		}
		if n == 0 {
			return nil, workspaceDownloadError{ErrorProtocol, "response", "empty_body", "下载文件为空或不可读"}
		}
		ext := ".bin"
		if bytes.HasPrefix(head[:n], []byte("%PDF-")) {
			ext = ".pdf"
		} else if bytes.HasPrefix(head[:n], []byte("PK\x03\x04")) && bytes.Contains(head[:n], []byte("application/epub+zip")) {
			ext = ".epub"
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		// Link publishes complete bytes atomically and never replaces an entry.
		path := base + ext
		info, err := file.Stat()
		if err != nil || !singleWorkspaceLink(file, info) || !sameWorkspaceFile(root, part, file) {
			return nil, workspaceDownloadError{ErrorSave, "publish_file", "source_check_failed", saveMessage}
		}
		if root.Link(part, path) != nil {
			return nil, workspaceDownloadError{ErrorSave, "publish_file", "link_failed", saveMessage}
		}
		if !sameWorkspaceFile(root, path, file) {
			return nil, workspaceDownloadError{ErrorSave, "publish_file", "destination_check_failed", saveMessage}
		}
		return map[string]any{"path": path, "bytes": info.Size()}, nil
	}
	return nil, workspaceDownloadError{ErrorLimit, "redirect", "redirect_limit", "下载重定向次数过多"}
}
