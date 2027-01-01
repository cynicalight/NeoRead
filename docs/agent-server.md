# Pi Agent Server：无界面验收

## 一条命令离线自测

```sh
pnpm agent:run --smoke
pnpm -s agent:run --help
```

在仓库根运行。需预先安装 pnpm 依赖、Go 依赖和 Python 3（macOS/Linux 用 `python3` 和 Bash，Windows 用 `python` 和 PowerShell）。`--smoke` 单独使用，不用密钥、不访问公网，也不需要桌面版、前端或预先构建文档处理器。它构建一次 Go 宿主、内嵌 Pi SDK 的 Agent 和 PDF.js 文字索引程序，只有模型由本机回环上的固定 SSE 服务代替。每个场景通过正式 CLI 提交一轮，退出后清理临时目录。

- `default`：通过 `read` 读取 PNG 并核对模型收到的图片；定位和修改 Markdown 第 4097 行，核对全文其余部分不变。再用 `write` 生成 Python 标准库脚本，先拒绝执行并确认没有文件，再批准执行，解包检查 Excel 工作簿、单元格和工作台文件产出。连续导入同一份本地 PDF，核对首次新增、再次命中同一文档、库内只有一份且原件一致。没有焦点时，按导入返回的文档 ID 读取第 1 页并核对原文和来源。
- `read-only`：逐次批准读取刚才修改的内容，检查模型没有写入、命令或本地导入工具。`full-access`：无需审批执行命令并核对落盘文件。
- 聚焦 PDF：导入 PDF 和 EPUB，定位 PDF 第 2 页。核对书库工具仍可看到两份文档，`read_passage` 返回该页原文，最终回答的引用与工具返回的来源、版本、内容指纹一致，报告保存在同一会话。
- `pnpm -s agent:run --smoke` 输出 JSONL，每项通过后输出 `smoke`，最后输出 `done`。失败输出 `error` 并非零退出。用自己的文件或模型请改用下方[正式无头命令](#正式无头命令)。

## 协议与基准

在已安装依赖的仓库根目录运行。需要 Node、Go、pnpm，以及提供 `ps`、`bash`、`curl` 的 macOS 或 Linux 主机。命令只构建 Agent，不需要前端、Electron、用户书库或已有登录。默认模型是本机回环上的固定 SSE 夹具；运行时、工具、SQLite、连接检测和 Pi SDK 都是真实实现。失败退出非零。用 `pnpm -s` 将标准输出直接写入 JSON 文件。

```sh
pnpm -s agent:test > test.json
pnpm -s agent:test --scenario import
printf '{"prompt":"Read once","decision":"deny"}\n' | pnpm -s agent:test --protocol -
pnpm -s agent:test --protocol scenario.json
pnpm -s agent:bench --samples 2 > bench.json
```

协议层读取一个 JSON 对象，`prompt` 可选，`decision` 可选 `approve` 或 `deny`。它直接驱动打包入口，逐行输出 RPC，提供只读 `read_passage` 夹具回执。Go 层使用临时空库和真实受管会话，在第一条消息前通过设置、能力探测、工作区注册和权限确认选定模型及目录。省略 `approvalPolicy` 时按当前权限决定是否询问，指定 `"each"` 则逐次询问。

- `history`：进程 ready 后新会话、短续聊、14 KB 输入及三次长续聊。`parallel`：四个请求全部到达上游才放行，另验同会话 409 和第五会话 429。`native`：默认审批与完全访问各自独立进程。`recovery`：取消、杀掉空闲常驻进程、等待重新握手并核对先前历史。以上四项也是基准场景。
- `agent:test` 还支持 `import`、`deny`、`timeout`、`cancel`、`pressure`、`evict`、`steer`、`crash`。入库场景先由 Shell 请求返回 404 的来源，再从另一条本机路径下载仓库样本，用 `library_import` 两次核对新增、去重、实际原件。完整权限不是沙箱。不要把测试替换成不可信的模型指令。
- 可选自选模型：`pnpm -s agent:test --scenario custom --model /绝对路径/model.json`。文件形如 `{"model":"模型 ID","api":{"url":"服务的兼容 API 根地址","key":"专用密钥"}}`，使用产品 API 设置及文字、工具检测。仅此模式会向指定服务发请求，可能计费，勿提交配置。不要提供第三方登录文件。测试只请求简短文字，工作区只读。

`runs[].frames` 仅记录方向、字节（含换行）、进程号和路由等元数据；`ipc` 按尝试汇总，不计进程握手。`append` 是增量尝试，若缓存过期会在执行前收到 miss 并另发全量请求，不能把尝试数视为命中数。`readyMs` 从请求启动常驻进程到可用，`firstTextMs` 从提交到收到首个非空 `draft` 或 `delta`，`elapsedMs` 到 SSE 结束。并行计时从共同批次开始，包含入场校验。模型正文固定等待 30 ms；不计编译、配置和探测。`peakKiB` 每 50 ms 用 ps 对测试 Go 宿主及后代 RSS 求和取最大值，可能漏掉瞬时峰值，也可能重复计共享页；空闲观察使用 800 ms TTL，在结束 1.2 秒后取样。百分位用最近秩，小样本不宜外推。IPC 不是模型 token。

## 客户端约定

Go 保留 SQLite 会话、运行记录、检查点、权限和凭据的最终决定权。进程之间只用私有 stdio JSONL，先 `initialize` 协商版本 2 和能力。`turn/start` 的请求 ID 是本次执行尝试，`threadId`、`turnId` 分别对应 ChatSession、ChatRun；继续沿用逻辑运行但使用新尝试。每个事件带序号和项目 ID。`turn/interrupt`、`turn/steer` 按三重身份路由；工具、审批和检查点是反向请求，回复必须同时匹配请求 ID 与路由。工具执行前先保存不可继续的检查点并等待确认；旧缓存、历史分叉和配置变更不能触发模型或工具重试。普通会话复用进程，原生 Work 由独立进程持有；空闲缓存默认五分钟过期。

带本机认证的 `.../chat-sessions/{session}/runs/{run}/events` 直接推送 `approval` 和 `approval_end`。加 `?items=1` 可获取扩展的 `item` 事件及 SSE `id`，以 `&after=N` 从上次已处理序号后重放。继续时上次终态投影为 `attempt_end`。

`approval` 含 `id`、`name`、`args`、`deadline`、本次执行的路由标识和可选的 `reason`、`script`、`canRemember`。向同一运行的 `POST .../approvals/{id}` 发送 `{"decision":"approve"}`（仅一次）、`session`（仅 `canRemember` 为真时）、`deny`（拒绝本次）或 `cancel`（停止本轮）。`approval_end` 含 `id` 和实际 `decision`；据此移除待审批项。重复、过期及错会话回复返回 409。缺席默认 45 秒后不执行。批准不会为受限会话新增工具或解除目录限制。仅在模型完成且本地保存成功后返回 `done`。

## 无头翻译

运行 `pnpm -s translation:test` 进行离线验收，或 `pnpm -s translation:bench --samples 5 --warm 8 > bench.json` 重测。可用 `--scenario selection|single|chapter|parallel|chat|mixed` 只跑一项。每个样本在独立临时书库和 Go 进程冷启动一个 Pi Server，首轮计为冷，后续为热。导入真实合成 EPUB，走单段或章节接口、队列与 SQLite，模型为本地固定 SSE 响应；不读取原有登录。出现错误、意外重试、串话或译文不一致则非零退出。

`readyMs` 是启动至握手，冷轮时间不包含它。`firstTextMs` 是 Pi 首个非空正文增量，`firstUsableMs` 是 SQLite 提交后的首条完成通知（划词为 HTTP 返回），`totalMs` 到翻译处理结束；混跑另记 Chat 的 SSE 首文。模块名来自 Node 加载钩子；`translationEntries` 不计 Chat。RSS 是 Go 宿主和后代实测和，采样间隔 30 ms，末轮后 250 ms 取空闲值。IPC 含换行不含握手。短小夹具吞吐不是远端速度或 token 节约。

翻译只发送当次输入；自配 API 的翻译不加载 coding-agent。使用 Pi 账号时由 SDK 按需加载连接凭据和刷新逻辑，不创建 AgentSession；首次聊天也会按需加载完整模块，因此 ready 后第一次混跑可能明显变慢。

## 正式无头命令

`pnpm -s agent:run` 在仓库根构建并运行独立 Go 宿主和打包的 Pi Server，不启动桌面版或 Web，也不连接已运行的桌面书库。每次新建临时 SQLite，退出即回收。要留下本次结果，在运行前指定 `--library-out ./新的目录`，目录必须尚不存在；保存的原件和对话请自行妥善保管。显式选择的工作区不会被删除。

### 在终端里对话

在终端省略 `--prompt` 即可持续交互。指定支持工具调用的模型，例如：

```sh
pnpm -s agent:run --api-url http://127.0.0.1:8080/v1 --model ID --api-tools
```

出现 `You>` 后再输入问题。回车发送，方向键可编辑或回看历史。回答流式显示，完成后显示本轮 Token 用量和缓存命中率，再等待下一句。空行不提交，输入 `/exit`、`/quit` 或在空行按 Ctrl+D 退出。中途出错不会自动重试；收到下一问前不会继续调用模型。

### 作为子进程运行

父进程可启动 `pnpm -s agent:run --api-url http://127.0.0.1:8080/v1 --model ID --api-tools --mode rpc`，保持 stdin 打开，持续读取 stdout，无需模拟终端。

这是 NeoRead 自己的 JSONL 协议，借鉴 OMP 的命令和事件模式，不是完整的 OMP 或 JSON-RPC 2.0 实现。UTF-8 每行一个对象，输入每行最多 128 KiB（含换行），问题最多 16000 字节。启动成功先发送 `{"type":"ready","protocolVersion":1,"sessionId":"…","model":"…"}`。启动失败会输出 `event: error` 并非零退出。请同时监听退出状态。

```jsonl
{"id":"p1","type":"prompt","message":"阅读工作区的 notes.txt"}
{"id":"s1","type":"get_state"}
{"id":"p2","type":"follow_up","message":"根据刚才的回答，总结一个要点"}
```

- `response` 的 `id` 对应命令，`success` 仅表示命令是否受理；立即开始的提问从 `data.runId` 取得运行编号。`event` 的 `id` 对应提问，`data` 是已有的 JSONL 事件（如 `started`、`delta`、`tool`、`approval`）。`data.turnCount` 为 0 表示轮数未定。
- 每个已受理提问以同一 `id` 的 `prompt_result` 结束。`status: completed` 的 `data` 含已保存的 `text`、`tokens`、`cacheHitRate` 等 `done` 字段。其他状态为 `error`、`aborted`、`skipped`。父进程可据此动态决定下一条 `prompt`。请使用不同的字符串 ID（最长 128 字节）。
- `get_state` 返回会话、当前 `runId`、`isStreaming`、轮次和排队数。忙时 `prompt` 被拒绝，`follow_up` 可排队（最多 16 条）。前一轮中断或失败时跳过排队问题。
- `{"id":"s2","type":"steer","runId":"…","message":"只看第二节"}` 补充当前指令；`{"id":"s3","type":"abort","runId":"…"}` 停止当前回答，不退出进程。操作必须匹配当前运行编号。
- `approval` 请求用 `{"id":"a1","type":"approval_response","runId":"…","approvalId":"…","decision":"deny"}` 回应。`approvalId` 取自事件的 `data.id`，决定取值见下文，以 `approval_end` 为准。只收到工具摘要，无法确认风险时应拒绝。不能同时设置 `--approval-answer`、`--ask-continue` 或 `--prompt`。
- `shutdown` 或 stdin EOF 不再接收命令，拒绝待审批操作，完成已受理任务后退出。父进程应继续读取输出直到退出。管道使用 `--api-key-stdin` 或 `--search-key-stdin` 时，必须在等待 `ready` 前先逐行写入对应密钥（模型在前），不要放进命令对象。

### 预先指定问题

指定 `--prompt` 可按原方式运行一次并输出 JSONL。重复 `--prompt` 可在同一会话里依次提问。上一轮回答成功保存后才发送下一问。每个问题最多 16000 字节；开始前会检查所有问题。

```sh
pnpm -s agent:run --api-url http://127.0.0.1:8080/v1 --model ID --api-tools --permission read-only --web-search=false \
  --prompt '记住三个颜色：红、绿、蓝。只回复收到。' \
  --prompt '第二个颜色是什么？' \
  --prompt '把三个颜色倒过来写。'
```

每轮各有一对 `started` / `done`，`turn` 从 1 开始，`turnCount` 是问题总数。各轮共用 `sessionId`，各有独立的 `runId`。`done.tokens` 汇总本轮的模型调用（包括工具续轮），`cacheHitRate` 为 `cachedInputTokens / inputTokens`（0～1）。未完整报告缓存读取量或输入为零时返回 `null`，与明确未命中的 `0` 区分。整段对话的命中率应将各轮缓存读取量相加后除以总输入量，不要平均百分比。

`--seed`、`--document` 和 `--focus-document` 只导入一次。多次 `--prompt`、终端和 RPC 追问沿用本次会话的当前文档及 `--page` 或 `--href` 位置，资料范围、工作区和权限不变。每轮的 `done` 只返回该轮回答的 `messageId` 和 `references`。`--attach`、`--skill`、`--steer` 只在第一轮提交。`--approval-answer` 按整段对话内的审批顺序消耗，换轮不重置。

`--skill 名称` 由 Pi 展开一次。CLI 只在工作区的 `.agents/skills`、`.claude/skills`、`.codex/skills`、`.pi/skills` 中查找 `SKILL.md`，不跟随符号链接。文件需要在 YAML 头部提供非空 `description`。模型可按描述用 `read` 读取多个技能和参考文件；`disable-model-invocation: true` 会从自动选择目录中隐藏该技能，但仍可显式选择。技能不授予额外的文件或脚本权限。后续轮次沿用会话历史，不自动重发首轮指令。

自配 API 的无密钥本地服务示例：

```sh
pnpm -s agent:run --provider api --api-url http://127.0.0.1:8080/v1 --protocol openai --model '<模型ID>' --api-tools --permission read-only --workspace ./test-workspace --prompt '列出当前工作区的文件'
```

- 仅填写支持流式文本与工具的模型，`--api-tools` 是用户声明，不是测试通过记录，不发送付费能力探测。协议可选 openai、responses、anthropic、gemini。远程服务须用 HTTPS。需要 Key 时加 `--api-key-stdin`，在终端隐藏输入或从专用私有管道传入一行并结束输入。不要将密钥写入参数、提示、工作区、环境变量或日志。Go 持有密钥，Pi 只拿到本轮本机转发权限。
- 默认 `--permission default`，未选目录时使用临时空目录。工作区内常规读取、新建文件、精确编辑和本地文档导入通常直接执行；覆盖已有文件、访问工作区外的内容和运行脚本等操作会询问。**这是审批机制，不是系统沙箱。** 需要严格限制时选 `read-only`（工作区只读）或 `workspace-write`（仅限工作区读写），这两种模式不提供 Shell 或本地文档导入工具。 工作区内的文件不按文件名或扩展名额外审批，包括 `.env`、私钥和项目配置。
- `--permission full-access` 允许完整系统访问，默认不再询问工具调用。`full-access` 和 `workspace-write` 必须指定 `--workspace`。项目扩展和项目 MCP 默认为关闭；仅在完全访问模式下额外加 `--trust-extensions` 才加载。扩展在加载时即可运行代码，逐项审批无法约束它，只信任已检查过的项目。
- `--library-out` 导出的书库保留显式选择的工作目录，不保留临时目录绑定，也不继承本轮的写入权限、完全访问或扩展信任。要保留生成的工作区文件，请指定 `--workspace`。
- 默认 `--approval default` 按权限决定；`--approval each` 逐次询问，不扩大可用工具范围。交互时在终端输入 `y` 允许一次、`n` 或回车拒绝、`c` 取消整轮；提示中提供 `s` 时可在当前会话记住同一文件和参数的操作。命令中只有 `python -I 文件名.py` 或 `python3 -I 文件名.py` 形式的工作区根目录小脚本可记住原命令与脚本内容，文件替换或内容修改后重新询问。未连接交互终端时默认拒绝待审批的调用。
- 仅在受控测试中使用 `--approval-answer deny --approval-answer approve` 等参数，按**出现审批请求的顺序**逐项消耗，不是按工具名绑定。可选 `approve`、`deny`、`cancel`、`session`（只用于允许记住的请求），答案耗尽后一律拒绝。它不会替你同意中断续跑；请勿为不可信模型预先批准。
- `--library` 默认 papers，也可指定 books 或 papers,books。
- 按 Ctrl+C 取消。预设问题中任一轮失败或取消后停止后续提问；工具续轮仍可能产生费用，失败或取消不会撤销已发生的外部操作。
- stdout 为 JSONL：`started` 含权限、审批策略、工作区和扩展开关；`approval` 给出工具名、原因、截止时间和是否可记住，`approval_end` 按相同 ID 给出实际决定。交互提示写入 stderr，审批参数和脚本原文不写入审批事件的 JSONL。工具事件按 ID 更新，`running` 不是重复执行。每轮 `done` 含已保存正文、用量（未知为 null）、耗时、书库文档与工作台产出，失败输出 `error` 并非零退出。使用 `pnpm -s` 防止包管理器提示混入输出。不要将 stdout 当成可公开的诊断日志。

### 聚焦文档与限定范围

阅读器、工作台与 CLI 都向 `/api/chat-sessions/{session}/chat` 提交问题。`--focus-document` 自动导入一份工作区内的文档，将其 ID 作为本轮 `focusedDocumentId`。可省略位置，或对 PDF 用从 1 开始的 `--page`，对 EPUB 用阅读顺序中的 `--href`（可带 `#片段`）。位置作为 `readingLocation` 保存，只用于导航，不会自动把这一页或这一章当成已读证据。读取原文后，回答可引用实际工具返回的来源。聚焦文档无法建立索引或模型不支持工具时，不会退回普通聊天。

```sh
# 适用于本机已运行的兼容 API；把 test 换成支持工具的模型 ID。
pnpm -s agent:run --provider api --api-url http://127.0.0.1:8080/v1 --model test --api-tools --workspace ./test-workspace --focus-document paper.pdf --page 8 --prompt '这一页用什么证据支持结论？请标注来源。'
pnpm -s agent:run --provider api --api-url http://127.0.0.1:8080/v1 --model test --api-tools --workspace ./apps/web/public/samples --library books --focus-document the-art-of-reading.epub --href EPUB/chapter2.xhtml --prompt '总结这一章，引用原文。'
```

- `--focus-document` 只指定优先阅读的文档。`--seed` 只把文件放进书库。两者都不会把检索范围缩小到该文件。
- 无论是否聚焦，模型都可以使用 `get_outline`、`search_document` 和 `read_passage`。没有焦点时须向工具传入范围内的 `documentId`；有焦点时可省略该参数读取当前文档，或显式指定范围内的其他文档。
- `--library` 和可重复的 `--document` 严格限制书库工具可用的资料。只允许检索当前论文时，同时传入 `--focus-document paper.pdf --document paper.pdf`。如果焦点不在指定范围内，会在提交前报错。书库范围不限制工作区文件工具，目录权限仍由 `--permission` 控制。
- 多书库输入例如 `--library papers,books --focus-document papers:paper.pdf --seed books:book.epub`。路径相对于 `--workspace`。EPUB 请放入 `books`。PDF 文字索引使用与桌面相同的提取程序，命令会自动打包；要查看 PDF 页面图片，还需先运行 `pnpm build:processor`，并使用支持视觉的模型。
- `started` 和 `done` 输出 `sessionId`、`runId`、`focusedDocumentId`（未聚焦为空字符串）；`done` 还包括回答 `messageId`、提问位置 `readingLocation` 和已保存的原文 `references`。这些字段可能含文档正文，请妥善保管。

### 与工作台对照

`--web-search` 开启网页搜索和读取，`--web-search=false` 关闭。省略时跟随本次连接的工作台默认值，和 `--permission` 无关。关闭只会撤下网页工具，不能阻止已获系统权限的 Shell 或扩展自行联网。

| 选项       | 行为与边界                                                                                                                                                                                                                                                                        |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 自配 API   | 始终优先使用[免密钥搜索](web-search.md)。`--search-provider auto` 不设备用；`--search-provider deepseek --search-key-stdin` 仅在公共服务均不可用时使用独立密钥，可用 `--search-url` 指定兼容地址；`--search-provider keenable` 填入密钥后可作最后备用。不会借用模型 Key。         |
| 模型       | `--effort low/medium/high/max`（任选其一，默认 medium），按真实端点与协议映射。自配默认手动模型；`--api-catalog` 查询模型目录补充窗口和强度信息。`--api-vision` 声明该模型接受图片。`--api-check-tools` 可替代 `--api-tools` 执行真实工具探测，可能计费，不支持探测的协议会拒绝。 |
| 书库       | `--seed 文件` 经正常导入建立本次书库；`--document 文件` 同时将本轮资料限制到这些文档，不再给模型导入工具。多库路径加 `papers:` 或 `books:` 前缀。工作台仍按书库控制论文在线导入；本地文件导入工具限默认或完全访问模式。                                                           |
| 上下文     | `--attach 文件` 最多四项，图片、UTF-8 文本或文字版 PDF（PDF.js 提取），不作为书库文档导入。`--skill 名称` 从工作区内的 `.agents/skills/名称/SKILL.md` 等受支持来源选择。上述文件均相对于 `--workspace`，不能借此跨目录读取。                                                      |
| 工具与产出 | 与工作台共用 Pi 工具，按权限提供 `read`、`edit`、`write` 和命令执行等能力，不读取真实用户主目录的配置。报告、文件、分类和删除计划由工作台生成；计划仅输出供审阅，不自动应用。保留产出请显式选择新书库。                                                                     |
| 会话       | 终端逐轮提问或通过 `--mode rpc` 驱动；`--steer` 在首轮运行中追加，`--ask-continue` 仅在仍有可恢复检查点时由本人确认继续，可能计费。Ctrl+C 取消。无跨进程续聊或自动重发，不接管现有会话。                                                                                        |
| 运行时     | 默认按系统代理解析，不读取桌面端手动配置。`NEOREAD_CLI_PROXY=env` 使用无凭据的 HTTP(S) 代理环境，`direct` 不传代理；`NEOREAD_NODE` 可指定可信 Node 绝对路径。需要本机文档处理器时先 `pnpm build:processor`。                                                                      |

示例（输入密钥时不要录屏或开启命令回显）。模型和搜索各有一把密钥时，交互终端分别提示；专用管道按模型、搜索顺序各一行，输入结束后关闭。

```sh
pnpm -s agent:run --provider api --api-url https://example.org/v1 --model example --api-tools --api-key-stdin --search-provider deepseek --search-key-stdin --web-search --prompt '搜索并核对公开资料'
npm run agent:run -- --provider api --api-url http://127.0.0.1:8080/v1 --model example --api-tools --web-search=false --workspace ./test-workspace --attach note.md --prompt '总结附件'
```

离线复跑（仅本地合成服务，原生 Shell 样例需 macOS/Linux 和 curl）：

```sh
(cd apps/server && go test -p 1 ./cmd/neoread-agent ./internal/neoread -run '^Test(AgentCLI|WorkbenchFlags|CLIWorkspaceScope|APITerminalOptions)' -count=1)
node scripts/agent-parity.mjs
```

差分用同一目录、权限、模型和资料范围对照统一会话 HTTP 请求与 CLI 的真实 Pi 出站 JSON（含工具定义和阅读位置），覆盖有、无当前文档的提问。另用 EPUB 真实章节核对限定范围、原文引用和重新打开书库后的来源。本地搜索和网页读取返回受控样例，下载从回环地址获取仓库自带 PDF。计费、真实公网可达性及用户自行安装的扩展不在离线验证范围内。
