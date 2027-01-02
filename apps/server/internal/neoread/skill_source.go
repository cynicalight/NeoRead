package neoread

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"errors"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"
)

var errSkillURL = errors.New("请提供公开 HTTPS GitHub 技能目录或 SKILL.md 链接，不含凭据、查询参数或片段")
var errSkillBundle = errors.New("技能包不完整、过大或包含不安全的文件")
var errSkillAmbiguous = errors.New("请粘贴单个技能的目录或 SKILL.md 链接")
var githubSegment = regexp.MustCompile(`^[a-zA-Z0-9_.-]+$`)

type skillSource struct {
	url       string
	archive   bool
	directory string
}

func parseSkillSource(raw string) (skillSource, error) {
	u, err := url.Parse(raw)
	if err != nil || len(raw) > 2048 || u.Scheme != "https" || u.User != nil || u.Hostname() == "" || u.Port() != "" || strings.ContainsAny(raw, "?#\\") || strings.Contains(u.Host, "%") || strings.ContainsFunc(u.Path, unicode.IsControl) || !fs.ValidPath(strings.TrimSuffix(strings.TrimPrefix(u.Path, "/"), "/")) || strings.Contains(u.Path, "\\") || strings.HasSuffix(u.Host, ":") {
		return skillSource{}, errSkillURL
	}
	host := strings.ToLower(u.Hostname())
	if host != "github.com" && host != "www.github.com" && host != "raw.githubusercontent.com" {
		if !strings.HasSuffix(u.Path, "/"+skillFilename) {
			return skillSource{}, errSkillURL
		}
		return skillSource{url: u.String()}, nil
	}
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	if len(parts) < 2 || !githubSegment.MatchString(parts[0]) || !githubSegment.MatchString(parts[1]) {
		return skillSource{}, errSkillURL
	}
	ref := "HEAD"
	rest := parts[2:]
	if len(rest) > 0 || host == "raw.githubusercontent.com" {
		file := host == "raw.githubusercontent.com"
		if !file {
			if rest[0] != "tree" && rest[0] != "blob" && rest[0] != "raw" {
				return skillSource{}, errSkillURL
			}
			file = rest[0] != "tree"
			rest = rest[1:]
		}
		if len(rest) >= 3 && rest[0] == "refs" && rest[1] == "heads" {
			rest = rest[2:]
		}
		if len(rest) == 0 || !githubSegment.MatchString(rest[0]) {
			return skillSource{}, errSkillURL
		}
		ref, rest = rest[0], rest[1:]
		if file {
			if len(rest) == 0 || rest[len(rest)-1] != skillFilename {
				return skillSource{}, errSkillURL
			}
			rest = rest[:len(rest)-1]
		}
	}
	return skillSource{url: "https://codeload.github.com/" + parts[0] + "/" + parts[1] + "/tar.gz/" + ref, archive: true, directory: strings.Join(rest, "/")}, nil
}

// Check the socket address, not a separate DNS lookup. Do not inherit proxies,
// cookies, provider credentials or the system's redirect policy.
func skillDialControl(_, address string, _ syscall.RawConn) error {
	endpoint, err := netip.ParseAddrPort(address)
	if err != nil {
		return errSkillURL
	}
	ip := endpoint.Addr().Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.Zone() != "" || ip.Is6() && !netip.MustParsePrefix("2000::/3").Contains(ip) {
		return errSkillURL
	}
	for _, cidr := range []string{"0.0.0.0/8", "100.64.0.0/10", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "240.0.0.0/4", "2001::/23", "2001:db8::/32", "2002::/16"} {
		if netip.MustParsePrefix(cidr).Contains(ip) {
			return errSkillURL
		}
	}
	return nil
}

func downloadSkill(ctx context.Context, source skillSource) (map[string][]byte, error) {
	dialer := net.Dialer{Control: skillDialControl, Timeout: 10 * time.Second}
	client := http.Client{Transport: &http.Transport{DialContext: dialer.DialContext, DisableCompression: true, DisableKeepAlives: true}, Timeout: 35 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, err := http.NewRequestWithContext(ctx, "GET", source.url, nil)
	if err != nil {
		return nil, errSkillURL
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, errors.New("无法访问技能链接，请检查网络和公开访问权限")
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, errors.New("无法下载技能，请使用公开且无需跳转的直达链接")
	}
	if source.archive {
		return readSkillArchive(resp.Body, source.directory)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxSkillBytes+1))
	if err != nil || len(data) > maxSkillBytes {
		return nil, errSkillBundle
	}
	return map[string][]byte{skillFilename: data}, nil
}

func safeSkillPath(name string) bool {
	if !fs.ValidPath(name) || !filepath.IsLocal(name) || len(name) > 512 || strings.ContainsAny(name, `\:*?"<>|`) || strings.ContainsFunc(name, unicode.IsControl) {
		return false
	}
	for part := range strings.SplitSeq(name, "/") {
		if strings.HasPrefix(part, ".") || strings.HasSuffix(part, ".") || strings.HasSuffix(part, " ") || strings.EqualFold(part, "node_modules") {
			return false
		}
	}
	return true
}

// Codeload wraps the snapshot in one generated directory. Never extract the
// archive on disk or interpret link targets, ownership, modes or timestamps.
func readSkillArchive(body io.Reader, directory string) (map[string][]byte, error) {
	zipped, err := gzip.NewReader(io.LimitReader(body, 32<<20))
	if err != nil {
		return nil, errSkillBundle
	}
	defer zipped.Close()
	stream := &io.LimitedReader{R: zipped, N: 128 << 20}
	reader := tar.NewReader(stream)
	files := map[string][]byte{}
	remaining := int64(8 << 20)
	for {
		header, err := reader.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, errSkillBundle
		}
		// Git archives include a top-level PAX record with the commit ID.
		if header.Typeflag == tar.TypeXGlobalHeader {
			continue
		}
		_, name, ok := strings.Cut(header.Name, "/")
		if !ok {
			return nil, errSkillBundle
		}
		if directory != "" {
			name, ok = strings.CutPrefix(name, directory+"/")
			if !ok {
				continue
			}
		}
		if header.Typeflag == tar.TypeDir {
			continue
		}
		if strings.EqualFold(path.Base(name), skillFilename) && name != skillFilename {
			return nil, errSkillAmbiguous
		}
		if header.Typeflag != tar.TypeReg || !safeSkillPath(name) || header.Size < 0 || header.Size > remaining || len(files) >= 128 || files[name] != nil || name == skillFilename && header.Size > maxSkillBytes {
			return nil, errSkillBundle
		}
		remaining -= header.Size
		data, err := io.ReadAll(reader)
		if err != nil {
			return nil, errSkillBundle
		}
		files[name] = data
	}
	if _, err = io.Copy(io.Discard, stream); err != nil || stream.N == 0 {
		return nil, errSkillBundle
	}
	if !utf8.Valid(files[skillFilename]) || len(files[skillFilename]) == 0 {
		return nil, errSkillAmbiguous
	}
	return files, nil
}
