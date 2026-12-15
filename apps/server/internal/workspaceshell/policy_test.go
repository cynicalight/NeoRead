package workspaceshell

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestOutputBoundary(t *testing.T) {
	for _, suffix := range []string{"中文", "𠀀"} {
		prefix := strings.Repeat("x", outputLimit-2)
		var c capture
		_, _ = c.Write([]byte(prefix + suffix))
		if !c.truncated || c.text() != prefix {
			t.Fatal("partial UTF-8 character at limit")
		}
	}
}

func TestNativeReadOnly(t *testing.T) {
	native(t)
	root, library := fixture(t)
	if err := root.WriteFile("doc", []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(library, "private")
	if err := os.WriteFile(outside, []byte("library"), 0600); err != nil {
		t.Fatal(err)
	}
	var policy Policy
	for _, command := range []string{
		`echo x > created`, `echo x > doc`, script(`mv doc moved`, `Move-Item doc moved`), script(`rm doc`, `Remove-Item doc`),
		`echo x > "` + outside + `"`, script(`mkdir folder`, `New-Item -ItemType Directory folder`),
	} {
		result, err := policy.Run(t.Context(), root, library, command, 15*time.Second)
		if err != nil || result.ExitCode == 0 {
			t.Fatalf("read-only write %q: %+v %v", command, result, err)
		}
	}
	if info, err := os.ReadDir(root.Name()); err != nil || len(info) != 1 || info[0].Name() != "doc" {
		t.Fatal("unexpected workspace changes", info, err)
	}
	if data, err := os.ReadFile(outside); err != nil || string(data) != "library" {
		t.Fatal("library changed", err)
	}
	result, err := policy.Run(t.Context(), root, library, script(`cat doc > "$TMPDIR/copy" && cat "$TMPDIR/copy"`, `$p=Join-Path $env:TEMP 'copy'; Copy-Item doc $p; Get-Content $p`), 15*time.Second)
	if err != nil || result.ExitCode != 0 || strings.TrimSpace(result.Output) != "original" {
		t.Fatal(result, err)
	}
}

func TestNativeProxyRouting(t *testing.T) {
	native(t)
	root, library := fixture(t)
	t.Setenv("HTTPS_PROXY", "https://user:password@proxy.invalid")
	t.Setenv("https_proxy", "https://user:password@proxy.invalid")
	if _, err := writable.Run(t.Context(), root, library, "echo wrong > marker", time.Second); err == nil || strings.Contains(err.Error(), "password") {
		t.Fatal("credentialed proxy accepted or exposed", err)
	}
	if _, err := root.Stat("marker"); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("ran with credentialed proxy")
	}
	if runtime.GOOS == "windows" {
		return
	} // AppContainer does not grant loopback.
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != "sandbox.invalid" || r.URL.Path != "/sample" || r.Header.Get("Proxy-Authorization") != "" {
			t.Error("unexpected proxy request")
		}
		fmt.Fprint(w, "through proxy")
	}))
	defer proxy.Close()
	for _, name := range []string{"HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"} {
		t.Setenv(name, proxy.URL)
	}
	for _, name := range []string{"NO_PROXY", "no_proxy"} {
		t.Setenv(name, "")
	}
	for _, policy := range []Policy{{}, writable} {
		for _, command := range []string{`curl -qfsS --max-time 5 http://sandbox.invalid/sample`, `python3 -c 'import urllib.request; print(urllib.request.urlopen("http://sandbox.invalid/sample", timeout=5).read().decode())'`} {
			result, err := policy.Run(t.Context(), root, library, command, 10*time.Second)
			if err != nil || result.ExitCode != 0 || strings.TrimSpace(result.Output) != "through proxy" {
				t.Fatalf("proxy: %+v %v", result, err)
			}
		}
	}
}

func TestNativePublicHTTPS(t *testing.T) {
	native(t)
	if os.Getenv("NEOREAD_TEST_PUBLIC_HTTPS") != "1" {
		t.Skip("set NEOREAD_TEST_PUBLIC_HTTPS=1 to fetch the W3C example")
	}
	root, library := fixture(t)
	const url = "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf"
	const curl = "curl -qfsS --max-time 20 --max-filesize 1048576 "
	read := script(`python3 -c 'import urllib.request; print(urllib.request.urlopen("`+url+`",timeout=20).read(5).decode())'`, `$client = [System.Net.WebClient]::new(); $b = $client.DownloadData('`+url+`'); [Text.Encoding]::ASCII.GetString($b,0,5)`)
	result, err := (Policy{}).Run(t.Context(), root, library, read, 30*time.Second)
	if err != nil || result.ExitCode != 0 || strings.TrimSpace(result.Output) != "%PDF-" {
		t.Fatalf("read-only HTTPS: %+v %v", result, err)
	}
	if entries, err := os.ReadDir(root.Name()); err != nil || len(entries) != 0 {
		t.Fatal("read-only request wrote workspace files", err)
	}
	result, err = writable.Run(t.Context(), root, library, curl+"-o sample.pdf "+url, 30*time.Second)
	data, readErr := root.ReadFile("sample.pdf")
	if err != nil || result.ExitCode != 0 || readErr != nil || len(data) < 1024 || string(data[:5]) != "%PDF-" {
		t.Fatalf("workspace HTTPS: %+v %v %v", result, err, readErr)
	}
	t.Logf("read-only script: %%PDF-; workspace curl: %d bytes", len(data))
}
