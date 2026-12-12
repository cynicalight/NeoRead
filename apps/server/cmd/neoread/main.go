// Command neoread reads and imports documents in the running NeoRead app.
//
// It talks to the app's loopback API through the server.json file that the
// app writes into its library directory, so the app must be open.
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"
	"time"
)

var neoreadVersion = "dev"

const usage = `neoread：在终端里读取、整理和导入 NeoRead 书库中的文档（需要 NeoRead 正在运行）。

用法：
  neoread <命令> [参数] [选项]

命令：
  status                         查看连接状态
  list                           列出文档
  show <文档>                    文档信息与摘要
  search <关键词…>               在全部文档的原文和译文中搜索
  read <文档>                    按页（PDF）或章节（EPUB）读取正文
  annotations <文档>             列出高亮、笔记和问题
  note <文档>                    读取或写入论文笔记
  attachments <文档>             管理论文附件（list/add/get/remove）
  tag <文档>                     查看或更新文档标签
  folder <文档>                  查看或更新文档分类
  translate <文档>               触发文档翻译（论文整篇、PDF 按页、EPUB 按章）
  classify <文档>                触发 AI 自动分类（book/article/paper）
  import <文件…>                 导入 PDF 或 EPUB
  workspace [list|add|remove]    查看或管理 Agent 工作区

<文档> 可以是 ID、ID 前缀（如 list 显示的 8 位），或标题中的一段文字。
所有命令都支持 --json 输出，以及 --data <目录> 指定书库目录（也可设置 NEOREAD_DATA）。
运行 neoread <命令> --help 查看该命令的选项。
`

func main() {
	err := run(os.Args[1:], os.Stdout)
	if err == nil {
		return
	}
	fmt.Fprintln(os.Stderr, "neoread:", err)
	var exit exitError
	if errors.As(err, &exit) {
		os.Exit(exit.code)
	}
	os.Exit(1)
}

type command struct {
	summary string
	run     func(c *client, f *options, args []string, out io.Writer) error
	flags   func(fs *flag.FlagSet, f *options)
}

// stringSlice collects repeatable string flags.
type stringSlice []string

func (s *stringSlice) String() string { return strings.Join(*s, ",") }
func (s *stringSlice) Set(v string) error {
	*s = append(*s, v)
	return nil
}

// optionalString distinguishes an explicitly provided empty flag from an omitted one.
type optionalString struct {
	set   bool
	value string
}

func (o *optionalString) String() string { return o.value }
func (o *optionalString) Set(v string) error {
	o.set = true
	o.value = v
	return nil
}

// options holds every command's flags; each command registers the ones it uses.
type options struct {
	json, allowLarge, append                  bool
	wait, translate, classify                 bool
	data, library, tag, folder, status, query string
	docType, kind, pages, chapters, side, doc string
	noteFile, out                             string
	limit                                     int
	timeout                                   time.Duration
	add, remove, tags, folders                stringSlice
	noteSet                                   optionalString
	stdin                                     io.Reader
}

const attachmentsSummary = "attachments [list|add|get|remove] <文档> [参数…] [--out 路径]"

var commands = map[string]command{
	"status":      {summary: "status", run: runStatus},
	"list":        {summary: "list [--library papers|books] [--type pdf|epub] [--tag 标签] [--folder 分类] [--status unread|reading|read] [--query 文字] [--limit N]", run: runList, flags: listFlags},
	"show":        {summary: "show <文档>", run: runShow},
	"search":      {summary: "search <关键词…> [--doc 文档] [--library papers|books] [--limit N]", run: runSearch, flags: searchFlags},
	"read":        {summary: "read <文档> [--pages 3-5] [--chapters 2] [--side source|translation|both]", run: runRead, flags: readFlags},
	"annotations": {summary: "annotations <文档> [--kind highlight|underline|note|question|bookmark]", run: runAnnotations, flags: annotationFlags},
	"note":        {summary: "note <文档> [--set 文字 | --file 路径] [--append]", run: runNote, flags: noteFlags},
	"attachments": {summary: attachmentsSummary, run: runAttachments, flags: attachmentFlags},
	"tag":         {summary: "tag <文档> [--add 标签] [--remove 标签]", run: runTag, flags: tagFlags},
	"folder":      {summary: "folder <文档> [--add 分类] [--remove 分类]", run: runFolder, flags: folderFlags},
	"translate":   {summary: "translate <文档> [--pages 1-5] [--chapters 2-4] [--wait] [--timeout 30m]", run: runTranslate, flags: translateFlags},
	"classify":    {summary: "classify <文档> [--wait] [--timeout 5m]", run: runClassify, flags: classifyFlags},
	"import":      {summary: "import <文件…> [--library papers|books] [--allow-large] [--tag 标签] [--folder 分类] [--translate] [--classify]", run: runImport, flags: importFlags},
	"workspace":   {summary: "workspace [list|add <目录>|remove <ID>]", run: runWorkspace},
}

func run(args []string, out io.Writer) error {
	return runWithInput(args, os.Stdin, out)
}

func runWithInput(args []string, in io.Reader, out io.Writer) error {
	if len(args) == 0 || args[0] == "help" || args[0] == "-h" || args[0] == "--help" {
		fmt.Fprint(out, usage)
		return nil
	}
	if args[0] == "version" || args[0] == "--version" {
		fmt.Fprintln(out, "neoread", neoreadVersion)
		return nil
	}
	cmd, ok := commands[args[0]]
	if !ok {
		return usageError("未知命令 %q，运行 neoread help 查看可用命令", args[0])
	}
	f := &options{stdin: in}
	fs := flag.NewFlagSet(args[0], flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	fs.BoolVar(&f.json, "json", false, "以 JSON 输出")
	fs.StringVar(&f.data, "data", "", "书库目录")
	if cmd.flags != nil {
		cmd.flags(fs, f)
	}
	positional, err := parseInterleaved(fs, args[1:])
	if errors.Is(err, flag.ErrHelp) {
		fmt.Fprintf(out, "用法：neoread %s\n\n选项：\n", cmd.summary)
		fs.SetOutput(out)
		fs.PrintDefaults()
		return nil
	}
	if err != nil {
		return usageError("%v\n用法：neoread %s", err, cmd.summary)
	}
	c, err := connect(f.data)
	if err != nil {
		return err
	}
	return cmd.run(c, f, positional, out)
}

// parseInterleaved accepts options before, between and after positional
// arguments, as in `neoread read 1a2b --pages 3`. "--" ends option parsing.
func parseInterleaved(fs *flag.FlagSet, args []string) ([]string, error) {
	positional := []string{}
	for {
		if err := fs.Parse(args); err != nil {
			return nil, err
		}
		rest := fs.Args()
		if len(rest) == 0 {
			return positional, nil
		}
		if len(args) > len(rest) && args[len(args)-len(rest)-1] == "--" {
			return append(positional, rest...), nil
		}
		positional = append(positional, rest[0])
		args = rest[1:]
	}
}

func oneDocument(args []string, name string) (string, error) {
	if len(args) != 1 {
		return "", usageError("用法：neoread %s <文档>", name)
	}
	return args[0], nil
}

func trimLines(s string) string {
	return strings.TrimSpace(strings.ReplaceAll(s, "\r\n", "\n"))
}
