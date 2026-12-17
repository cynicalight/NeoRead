// Command neoread-agent drives one real managed turn without a renderer.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/term"
	"neoread.local/server/internal/neoread"
)

var input = bufio.NewReader(os.Stdin)
var promptLock sync.Mutex

func confirm(ctx context.Context, message string) bool {
	if !term.IsTerminal(int(os.Stdin.Fd())) || ctx.Err() != nil || !promptLock.TryLock() {
		return false
	}
	fmt.Fprint(os.Stderr, message, " [y/N] ")
	line := make(chan bool, 1)
	go func() {
		v, err := input.ReadString('\n')
		promptLock.Unlock()
		line <- err == nil && strings.EqualFold(strings.TrimSpace(v), "y")
	}()
	select {
	case ok := <-line:
		return ok
	case <-ctx.Done():
		return false
	}
}
func readSecret(prompt string) (string, error) {
	if !term.IsTerminal(int(os.Stdin.Fd())) {
		return "", errors.New("需要交互终端")
	}
	fmt.Fprint(os.Stderr, prompt)
	raw, err := term.ReadPassword(int(os.Stdin.Fd()))
	fmt.Fprintln(os.Stderr)
	if err != nil {
		return "", errors.New("已取消输入")
	}
	return strings.TrimSpace(string(raw)), nil
}
func failure(out io.Writer, start time.Time, err error) {
	_ = json.NewEncoder(out).Encode(map[string]any{"event": "error", "error": err.Error(), "durationMs": time.Since(start).Milliseconds()})
}
func parse(args []string) (neoread.AgentOptions, bool, error) {
	var o neoread.AgentOptions
	var keyIn bool
	f := flag.NewFlagSet("agent:run", flag.ContinueOnError)
	f.SetOutput(io.Discard)
	f.StringVar(&o.Provider, "provider", "api", "api")
	f.StringVar(&o.Model, "model", "", "exact model ID")
	f.StringVar(&o.Prompt, "prompt", "", "one user question")
	f.StringVar(&o.Workspace, "workspace", "", "working directory")
	f.StringVar(&o.Permission, "permission", "read-only", "read-only | workspace-write | workspace-native | full-access")
	f.StringVar(&o.ConfirmWorkspace, "confirm-workspace", "", "trusted canonical absolute path for native tools")
	f.StringVar(&o.Approval, "approval", "default", "default | each")
	f.StringVar(&o.Library, "library", "papers", "papers | books | papers,books")
	f.StringVar(&o.LibraryOut, "library-out", "", "new directory in which to retain this run's library")
	f.StringVar(&o.APIURL, "api-url", "", "API base URL without key or query")
	f.StringVar(&o.Protocol, "protocol", "", "openai | responses | anthropic | gemini")
	f.BoolVar(&o.APITools, "api-tools", false, "declare support for streaming text and tools; no paid probe")
	f.BoolVar(&keyIn, "api-key-stdin", false, "read the API key from a private pipe")
	if err := f.Parse(args); err != nil || f.NArg() != 0 {
		if errors.Is(err, flag.ErrHelp) {
			f.SetOutput(os.Stdout)
			f.PrintDefaults()
			return o, false, flag.ErrHelp
		}
		return o, false, errors.New("参数无效，请运行 pnpm agent:run --help；不要在命令行填写密钥")
	}
	if o.Model == "" || o.Prompt == "" || keyIn && o.Provider != "api" {
		return o, false, errors.New("需要 --model 与 --prompt；仅自配 API 支持 --api-key-stdin")
	}
	for _, field := range []*string{&o.Workspace, &o.LibraryOut} {
		if *field != "" {
			path, err := filepath.Abs(*field)
			if err != nil {
				return o, false, errors.New("目录无效")
			}
			*field = path
		}
	}
	return o, keyIn, nil
}
func run(ctx context.Context, args []string) error {
	if len(args) == 0 {
		return errors.New("缺少命令")
	}
	if args[0] != "run" {
		return errors.New("命令无效")
	}
	o, keyIn, err := parse(args[1:])
	if err != nil {
		return err
	}
	if o.Provider != "api" {
		return errors.New("不支持该模型来源")
	}
	var key string
	if keyIn {
		if term.IsTerminal(int(os.Stdin.Fd())) {
			key, err = readSecret("API 密钥：")
		} else {
			var raw []byte
			raw, err = io.ReadAll(io.LimitReader(os.Stdin, 8193))
			key = strings.TrimSpace(string(raw))
		}
		if err != nil || len(key) == 0 || len(key) > 8192 || strings.ContainsAny(key, "\r\n") {
			return errors.New("需要单个有效 API 密钥")
		}
	}
	return neoread.RunAgent(ctx, o, key, os.Stdout, confirm)
}
func main() {
	// Do not forward application diagnostics or extension stderr to the CLI.
	slog.SetDefault(slog.New(slog.DiscardHandler))
	start := time.Now()
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	err := run(ctx, os.Args[1:])
	cancel()
	if err == nil || errors.Is(err, flag.ErrHelp) {
		return
	}
	failure(os.Stdout, start, err)
	os.Exit(1)
}
