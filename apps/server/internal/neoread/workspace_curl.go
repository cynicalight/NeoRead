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

func workspaceCurlArgs(ctx context.Context, raw string) ([]string, error) {
	ips, err := resolveWebTarget(ctx, raw)
	if err != nil {
		return nil, err
	}
	for _, address := range ips {
		if !publicDownloadIP(address) {
			return nil, errors.New("仅允许下载公网文件")
		}
	}
	u, _ := url.Parse(raw)
	u.Fragment = ""
	// Reject credential-bearing query parameters rather than silently changing
	// a signed URL. The same filter protects links displayed in tool activity.
	query, err := url.ParseQuery(u.RawQuery)
	if err != nil || toolSecretPattern.MatchString(raw) {
		return nil, errors.New("仅接受无凭据的公开链接")
	}
	normalized := *u
	normalized.RawQuery = query.Encode()
	if displayWebURL(raw) != normalized.String() {
		return nil, errors.New("仅接受无凭据的公开链接")
	}
	port := u.Port()
	if port == "" {
		port = "443"
		if u.Scheme == "http" {
			port = "80"
		}
	}
	if num, err := strconv.ParseUint(port, 10, 16); err != nil || num == 0 || strings.ContainsAny(raw, "\\\r\n\x00") {
		return nil, errors.New("下载地址无效")
	}
	proxy, err := runtimeenv.Proxy((&http.Request{URL: u}).WithContext(ctx))
	if err != nil {
		return nil, errors.New("无法确认联网设置")
	}
	args := []string{"-q", "--silent", "--globoff", "--proto", "=http,https", "--max-time", "60",
		"--max-filesize", strconv.FormatInt(maxImportBytes, 10), "--connect-to", "::" + net.JoinHostPort(ips[0].IP.String(), port),
		"--write-out", "%{stderr}%{response_code}\n%{redirect_url}"}
	if proxy != nil {
		if proxy.User != nil || proxy.Scheme != "http" && proxy.Scheme != "https" {
			return nil, errors.New("当前代理不支持受控下载，请手动下载")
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
}

func (w *downloadWriter) Write(data []byte) (int, error) {
	if int64(len(data)) > w.left {
		return 0, errors.New("下载超过限制")
	}
	n, err := w.out.Write(data)
	w.left -= int64(n)
	return n, err
}

func downloadWorkspaceFile(ctx context.Context, root *os.Root, raw string) (any, error) {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	curl := systemCurl()
	if curl == "" {
		return nil, errors.New("系统 curl 不可用，请手动下载")
	}
	base := "download-" + id()
	part := "." + base + ".part"
	failure := errors.New("无法安全保存下载文件，请检查工作区权限和文件系统")
	file, err := root.OpenFile(part, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		return nil, failure
	}
	defer func() {
		owned := sameWorkspaceFile(root, part, file)
		file.Close()
		if owned {
			root.Remove(part)
		}
	}()
	body := downloadWriter{file, maxImportBytes}
	for range 8 {
		args, err := workspaceCurlArgs(ctx, raw)
		if err != nil {
			return nil, err
		}
		if file.Truncate(0) != nil {
			return nil, failure
		}
		if _, err := file.Seek(0, io.SeekStart); err != nil {
			return nil, failure
		}
		var status bytes.Buffer
		cmd := runtimeenv.CommandContext(ctx, curl, args...)
		cmd.Env = []string{}
		cmd.Stdout, cmd.Stderr = &body, &downloadWriter{&status, webURLMaxLength + 8}
		if err := cmd.Run(); err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, errors.New("受控下载失败，请检查系统 curl、网络或文件大小")
		}
		code, next, _ := strings.Cut(status.String(), "\n")
		switch code {
		case "301", "302", "303", "307", "308":
			raw = next
			continue
		case "200":
		default:
			return nil, errors.New("来源未返回完整文件，请检查公开链接或稍后再试")
		}
		var head [1024]byte
		n, err := file.ReadAt(head[:], 0)
		if n == 0 || err != nil && !errors.Is(err, io.EOF) {
			return nil, errors.New("下载文件为空或不可读")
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
		if err != nil || !singleWorkspaceLink(file, info) || !sameWorkspaceFile(root, part, file) || root.Link(part, path) != nil || !sameWorkspaceFile(root, path, file) {
			return nil, failure
		}
		return map[string]any{"path": path, "bytes": info.Size()}, nil
	}
	return nil, errors.New("下载重定向次数过多")
}
