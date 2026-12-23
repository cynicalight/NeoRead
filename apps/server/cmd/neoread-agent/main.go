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
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/term"
	"neoread.local/server/internal/neoread"
	"neoread.local/server/internal/runtimeenv"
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
	f.StringVar(&o.Permission, "permission", "read-only", "read-only | workspace-write | workspace-native | full-access；后两项直接启用完整系统权限（非沙箱），仅用于可信 --workspace")
	o.Approval = "default"
	f.StringVar(&o.Library, "library", "papers", "papers | books | papers,books")
	f.StringVar(&o.LibraryOut, "library-out", "", "new directory in which to retain this run's library")
	f.StringVar(&o.APIURL, "api-url", "", "API base URL without key or query")
	f.StringVar(&o.Protocol, "protocol", "", "openai | responses | anthropic | gemini")
	f.BoolVar(&o.APITools, "api-tools", false, "declare support for streaming text and tools; no paid probe")
	f.BoolVar(&o.APICheckTools, "api-check-tools", false, "explicitly run the model tool probe before this task (may be billed)")
	f.BoolVar(&o.APICatalog, "api-catalog", false, "load API model metadata from the configured endpoint")
	f.BoolVar(&o.APIVision, "api-vision", false, "declare image input support for this API model")
	f.StringVar(&o.Effort, "effort", "medium", "low | medium | high | max")
	search := f.Bool("web-search", false, "enable web tools; --web-search=false disables them; omitted follows workbench configuration")
	f.StringVar(&o.SearchProvider, "search-provider", "", "fallback after public search: auto (none) | deepseek | keenable")
	f.StringVar(&o.SearchURL, "search-url", "", "DeepSeek search base URL, without credentials")
	f.BoolVar(&o.SearchKeyStdin, "search-key-stdin", false, "read the separate search key privately after any model key")
	f.StringVar(&o.Skill, "skill", "", "workspace skill name")
	f.BoolVar(&o.AskContinue, "ask-continue", false, "offer to resume an interrupted checkpoint after confirmation")
	for name, dest := range map[string]*[]string{"attach": &o.Attachments, "document": &o.Documents, "seed": &o.Seeds, "steer": &o.Steer} {
		f.Func(name, "repeatable: workspace-relative file or, for --steer, a supplemental instruction", func(value string) error {
			if value == "" {
				return errors.New("empty argument")
			}
			*dest = append(*dest, value)
			return nil
		})
	}
	f.BoolVar(&keyIn, "api-key-stdin", false, "read the API key from a private pipe")
	if err := f.Parse(args); err != nil || f.NArg() != 0 {
		if errors.Is(err, flag.ErrHelp) {
			f.SetOutput(os.Stdout)
			f.PrintDefaults()
			return o, false, flag.ErrHelp
		}
		return o, false, errors.New("参数无效，请运行 pnpm agent:run --help；不要在命令行填写密钥")
	}
	f.Visit(func(v *flag.Flag) {
		if v.Name == "web-search" {
			o.WebSearch = search
		}
	})
	if strings.TrimSpace(o.Prompt) == "" && len(o.Attachments) > 0 {
		o.Prompt = "请分析这些附件。"
	}
	if o.Model == "" || o.Prompt == "" || (keyIn || o.SearchKeyStdin) && o.Provider != "api" {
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
	if o.Permission != "read-only" && o.Workspace == "" {
		return o, false, errors.New("非只读权限需要指定 --workspace")
	}
	if o.Permission == "workspace-native" || o.Permission == "full-access" {
		// Bind this invocation before any network call. RunAgent checks the
		// resolved directory again before assigning native permissions.
		dir, err := filepath.EvalSymlinks(o.Workspace)
		if os.IsNotExist(err) {
			dir, err = filepath.EvalSymlinks(filepath.Dir(o.Workspace))
			dir = filepath.Join(dir, filepath.Base(o.Workspace))
		}
		if err != nil {
			return o, false, errors.New("无法解析工作区目录")
		}
		o.ConfirmWorkspace = dir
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
	key, searchKey, err := readKeys(ctx, keyIn, o.SearchKeyStdin)
	if err != nil {
		return err
	}
	o.SearchKey = searchKey
	return neoread.RunAgent(ctx, o, key, os.Stdout, confirm)
}
func main() {
	http.DefaultTransport.(*http.Transport).Proxy = runtimeenv.Proxy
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
