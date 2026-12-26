// Command neoread-agent drives an isolated managed conversation without a renderer.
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
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/term"
	"neoread.local/server/internal/neoread"
	"neoread.local/server/internal/runtimeenv"
)

var input = bufio.NewReaderSize(os.Stdin, 8192+2)
var promptLock sync.Mutex

func confirm(ctx context.Context, message string, canRemember bool) string {
	if !term.IsTerminal(int(os.Stdin.Fd())) || ctx.Err() != nil || !promptLock.TryLock() {
		return "deny"
	}
	options := "y 允许一次 / N 拒绝 / c 取消本轮"
	if canRemember {
		options += " / s 本会话记住"
	}
	fmt.Fprintf(os.Stderr, "%s [%s] ", message, options)
	line := make(chan string, 1)
	go func() {
		v, err := input.ReadString('\n')
		promptLock.Unlock()
		if err == nil {
			line <- strings.ToLower(strings.TrimSpace(v))
		} else {
			close(line)
		}
	}()
	select {
	case v := <-line:
		switch v {
		case "y":
			return "approve"
		case "s":
			if canRemember {
				return "session"
			}
		case "c":
			return "cancel"
		}
	case <-ctx.Done():
	}
	return "deny"
}
func failure(out io.Writer, start time.Time, err error) {
	_ = json.NewEncoder(out).Encode(map[string]any{"event": "error", "error": err.Error(), "durationMs": time.Since(start).Milliseconds()})
}
func parse(args []string) (neoread.AgentOptions, bool, error) {
	var o neoread.AgentOptions
	var keyIn bool
	f := flag.NewFlagSet("agent:run", flag.ContinueOnError)
	f.SetOutput(io.Discard)
	mode := f.String("mode", "", "rpc：通过标准输入输出与父进程双向通信（JSONL）")
	f.StringVar(&o.Provider, "provider", "api", "仅支持自配 API")
	f.StringVar(&o.Model, "model", "", "模型 ID")
	f.Func("prompt", "问题，可重复指定；按顺序在同一会话中提问，每轮最多 16000 字节", func(prompt string) error {
		o.Prompts = append(o.Prompts, prompt)
		return nil
	})
	f.StringVar(&o.Workspace, "workspace", "", "工作目录，省略时使用临时空目录")
	f.StringVar(&o.Permission, "permission", "default", "default 按风险询问（不是沙箱） | full-access 完全系统权限 | read-only 受限只读 | workspace-write 受限读写；full-access 和 workspace-write 需要 --workspace")
	f.StringVar(&o.Approval, "approval", "default", "default 跟随权限策略 | each 逐次确认所有工具")
	f.Func("approval-answer", "仅用于可信测试：approve | deny | session | cancel，可重复，依次回答，耗尽后拒绝", func(answer string) error {
		o.ApprovalAnswers = append(o.ApprovalAnswers, answer)
		return nil
	})
	f.BoolVar(&o.TrustExtensions, "trust-extensions", false, "信任并加载项目扩展和 MCP（可在加载时执行代码，仅限 full-access）")
	f.StringVar(&o.Library, "library", "papers", "papers | books | papers,books")
	f.StringVar(&o.LibraryOut, "library-out", "", "将本次书库保留在指定的新目录")
	single := func(dest *string) func(string) error {
		return func(value string) error {
			if *dest != "" || strings.TrimSpace(value) == "" {
				return errors.New("empty or repeated argument")
			}
			*dest = value
			return nil
		}
	}
	f.Func("focus-document", "导入并优先阅读工作区内的 PDF 或 EPUB，不限制书库范围", single(&o.FocusDocument))
	f.Func("page", "聚焦 PDF 的阅读页码，从 1 开始", func(value string) error {
		page, err := strconv.Atoi(value)
		if err != nil || page < 1 || o.Page != 0 {
			return errors.New("invalid page")
		}
		o.Page = page
		return nil
	})
	f.Func("href", "聚焦 EPUB 的章节路径，可带 #片段", single(&o.Href))
	f.StringVar(&o.APIURL, "api-url", "", "API 根地址，不含密钥或查询参数")
	f.StringVar(&o.Protocol, "protocol", "", "openai | responses | anthropic | gemini")
	f.BoolVar(&o.APITools, "api-tools", false, "声明模型支持流式文本和工具，不发送能力探测请求")
	f.BoolVar(&o.APICheckTools, "api-check-tools", false, "运行前实际请求 API 探测模型工具能力")
	f.BoolVar(&o.APICatalog, "api-catalog", false, "从 API 查询模型目录")
	f.BoolVar(&o.APIVision, "api-vision", false, "声明模型支持图片输入")
	f.StringVar(&o.Effort, "effort", "medium", "low | medium | high | max")
	search := f.Bool("web-search", false, "启用网页工具；--web-search=false 关闭，省略时跟随工作台")
	f.StringVar(&o.SearchProvider, "search-provider", "", "公共搜索失败后的备用服务：auto（无）| deepseek | keenable")
	f.StringVar(&o.SearchURL, "search-url", "", "DeepSeek 搜索根地址，不含凭据")
	f.BoolVar(&o.SearchKeyStdin, "search-key-stdin", false, "从标准输入读取独立的搜索密钥，排在模型密钥之后")
	f.StringVar(&o.Skill, "skill", "", "工作区技能名称")
	f.BoolVar(&o.AskContinue, "ask-continue", false, "运行中断后询问是否从检查点继续")
	for name, dest := range map[string]*[]string{"attach": &o.Attachments, "document": &o.Documents, "seed": &o.Seeds, "steer": &o.Steer} {
		description := "工作区内的相对文件路径，可重复"
		switch name {
		case "steer":
			description = "本轮开始后追加的指令，可重复"
		case "document":
			description = "导入工作区文件，并严格限定本轮书库仅可访问这些文档，可重复"
		case "seed":
			description = "导入工作区文件，不限制书库范围，可重复"
		}
		f.Func(name, description, func(value string) error {
			if value == "" {
				return errors.New("empty argument")
			}
			*dest = append(*dest, value)
			return nil
		})
	}
	f.BoolVar(&keyIn, "api-key-stdin", false, "通过终端隐藏输入或专用管道提供模型密钥")
	if err := f.Parse(args); err != nil || f.NArg() != 0 {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(os.Stdout, `离线自测：pnpm -s agent:run --smoke（需 Python 3）
交互对话：省略 --prompt，回车发送，/exit 退出
子进程：使用 --mode rpc（等待 ready，按行收发 JSON）
脚本：指定 --prompt 输出 JSONL，可重复指定。附件、技能和补充指令仅首轮提交。
自配模型：pnpm -s agent:run --provider api --api-url http://127.0.0.1:8080/v1 --model ID --api-tools --prompt '你好'
聚焦文档：pnpm -s agent:run --api-url http://127.0.0.1:8080/v1 --model ID --api-tools --workspace ./work --focus-document paper.pdf --page 8 --prompt '解释这一页'
默认仅在需要时询问；非交互时没有明确回答就拒绝。模型密钥请用 --api-key-stdin，勿写入参数。`)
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
	switch *mode {
	case "rpc":
		o.RPCInput = input
	case "":
		if len(o.Prompts) == 0 && term.IsTerminal(int(os.Stdin.Fd())) {
			o.Terminal = newChatTerminal(o.Model)
		} else if len(o.Attachments) > 0 && (len(o.Prompts) == 0 || len(o.Prompts) == 1 && strings.TrimSpace(o.Prompts[0]) == "") {
			o.Prompts = []string{"请分析这些附件。"}
		}
	default:
		return o, false, errors.New("未知模式；仅支持 --mode rpc 或省略 --mode")
	}
	if (keyIn || o.SearchKeyStdin) && o.Provider != "api" {
		return o, false, errors.New("仅自配 API 支持从标准输入读取密钥")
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
	if err := o.ValidateWorkOptions(); err != nil {
		return o, false, err
	}
	if o.Permission == "full-access" {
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
	key, searchKey, err := readAgentKeys(ctx, keyIn, o.SearchKeyStdin, o.RPCInput != nil)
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
