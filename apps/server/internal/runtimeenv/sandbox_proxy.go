package runtimeenv

import (
	"context"
	"errors"
	"net/url"
	"os"
	"runtime"
	"strings"
)

// SandboxProxyEnv shares only connection routing, never the desktop environment.
// A credentialed proxy cannot be safely handed to arbitrary commands. Reject it
// rather than leaking its credentials or silently connecting directly.
func SandboxProxyEnv(ctx context.Context) ([]string, error) {
	if err := Default.wait(ctx, Default.network); err != nil {
		return nil, err
	}
	var env []string
	for _, key := range []string{"ALL_PROXY", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"} {
		value := os.Getenv(key)
		lower := strings.ToLower(key)
		if override := os.Getenv(lower); override != "" {
			value = override
		}
		if value == "" {
			continue
		}
		if key != "NO_PROXY" {
			if !strings.Contains(value, "://") {
				value = "http://" + value
			}
			u, err := url.Parse(value)
			if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") ||
				(u.Scheme != "http" && u.Scheme != "https" && u.Scheme != "socks5" && u.Scheme != "socks5h") {
				return nil, errors.New("沙箱仅支持不含凭据的代理地址，未执行命令")
			}
			value = u.Scheme + "://" + u.Host
		}
		env = append(env, key+"="+value)
		if runtime.GOOS != "windows" {
			// curl deliberately ignores uppercase HTTP_PROXY on Unix.
			env = append(env, lower+"="+value)
		}
	}
	return env, nil
}
