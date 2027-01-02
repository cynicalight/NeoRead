# Agent 流式输出：前后端对接约定

## 内置 Pi 与模型连接

Kimi Code 登录后自动读取当前账号的[模型目录](https://github.com/MoonshotAI/kimi-cli/blob/main/src/kimi_cli/auth/platforms.py)。在「设置 → Agent 连接 → Kimi Code」点「重新拉取模型列表」可立即刷新问答、工作区和翻译的可选模型。可用性以账号返回为准，空列表不会补入内置模型。旧选择不再可用时请重新选择；不会自动替换已指定的模型。临时网络故障优先沿用本次登录上次成功获取的目录，没有快照时使用内置目录。授权失效请重新登录；切换或断开账号会清除旧目录。Kimi 开放平台 API Key 连接不受影响。

当前模型生成由内置 Pi worker 执行。设置中的 ChatGPT、Claude 和 Kimi Code 账号使用 Pi SDK 授权。OpenAI、Anthropic、Kimi 开放平台及兼容服务通过同一个 API 入口填写地址、协议和 Key。桌面 Go 服务启动后在后台拉起常驻 worker，通过版本化 JSONL 交换请求、模型事件、工具调用与会话进度。普通会话在同一 Pi Agent Server 中并行，原生工作区独立运行。继续时以 Go 保存的状态为准。参见[无界面验收及逐次审批](agent-server.md)。模型侧读取工具仍由 Go 校验文档、会话、权限及预算。前端继续订阅同一 SSE 事件，保存以模型完成和本地事务提交为准。

`POST /api/ai/auth/{provider}` 通过 NDJSON 返回浏览器授权链接、设备验证码、`progress` 阶段（`authorizing` / `exchanging`）或终态。点击未连接卡片即发起登录，SDK 自动接收浏览器回调，不再暴露手动授权输入接口；浏览器成功页不代表本地连接已完成，只有换码、凭据保存和激活全部成功后才发送 `complete`。凭据以 NeoRead 连接为单位保存在本机。账号授权与 API Key 连接可并存，更换或断开连接会使旧能力结果失效，重新登录失败不替换旧连接。旧会话从已保存的消息和引用接续。

登录和模型目录查询是一次性 worker 操作：SDK 完成后写出终态，等待标准输出写入完成，再按成功/失败退出。Go 仍校验终态、退出码和凭据激活结果；浏览器预连接留下的空闲 socket 不应延迟本地连接完成。

`GET /api/ai/quota?provider=codex|claude` 区分两种额度：Codex 指 NeoRead 当前 ChatGPT 应用授权（`client_id`）的应用额度，不是账号周额度；Claude 指当前 NeoRead Pi 连接账号的周额度。当前公开 SDK 与文档未提供应用剩余额度的读取接口，因此 Codex 明确返回不可用，不请求账户级 WHAM 接口、不切换登录通道、不编造百分比或重置时间；用户可在 [ChatGPT 用量设置](https://chatgpt.com/settings/usage) 查看和管理应用限额。应用与授权范围见 [OpenAI 官方说明](https://developers.openai.com/siwc/token-sharing-open-source)。Claude 使用 SDK 解析并按需刷新凭据，只读查询 `seven_day` 用量，不启动模型回合或读取外部 CLI 凭据；短时窗口不能替代周窗口。查询期间换号或断开时丢弃旧账号结果，前端在连接刷新后隐藏旧额度；同一账号临时查询失败可保留上次确认值并提示错误。

API Key 模型的后台能力检测与当前 Agent 选择分离。仅当实时选中的 Agent 是 API Key 时，才弹出“全部模型均未通过图片理解检测”的全局警告；检测结束前切换到 Claude、Codex 等连接时保持静默。主动切换到 API Key 时也检查已缓存的检测结果，不能因后台检测已完成而漏掉提示。其他连接通过检测的状态不受 API Key 检测失败影响。

以下早期版本记录描述了外部 CLI 和旧 API 的协议演进。当前运行时以本节为准。

## Claude Code 文档工具 · 2026-11-03

全文索引就绪且不含图片时，Claude Code 文档问答与 Codex 共用本地文档 MCP（`get_outline`、`search_document`、`read_passage`、`read_pdf_pages`）、阅读预算和保存时的来源解析，回答中已读取的 `[S1]` 保存为可跳转的来源，未读取的编号按上文规则只保留文字。图片提问或索引未就绪时仍走原无工具路径。

`--safe-mode` 会同时禁用 `--mcp-config` 中的服务，因此文档问答不使用它，改为显式隔离：`--tools ""` 关闭内置工具，`--strict-mcp-config` 只加载 NeoRead 文档服务，`--allowedTools` 只放行上述四个工具，`disableAllHooks`、`--disable-slash-commands` 及 `CLAUDE_CODE_DISABLE_CLAUDE_MDS`／`CLAUDE_CODE_DISABLE_AUTO_MEMORY` 关闭 hooks、技能、CLAUDE.md 和自动记忆。MCP Bearer token 只通过环境变量传入。`init` 事件必须报告该服务已连接，且工具清单与放行清单完全一致，否则本轮失败、不回退。

每轮启动独立进程，不保存 Claude 会话；NeoRead 在上下文预算内重放最近的可见对话，较早记录会说明已省略。工具调用前的文字以 `draft` 显示，新消息开始时 `reset`；只有 `end_turn` 的最后一条消息、且与 `result.result` 一致时，才以 `delta` 提交并保存。工具调用以现有工具活动显示。

## 公式与来源标记兼容 · Issue #70 · 2026-10-17

正文和 SSE 保留提供方原始文本。渲染器同时识别 `$...$`、`$$...$$`、`\(...\)`、`\[...\]`，代码块、行内代码和普通转义不参与公式解析；静态与流式展示共用规则。

文档来源支持 `[S64]` 及 `citeS64`／`fileciteS64`，允许同一标记内以 `` 分隔多个来源。托管聊天通过 `read_sources {runId, attemptId, keys}` 增量公布本次尝试实际读取的段落编号及 `blockId`，不在事件中重复传送原文。流式正文中的完整引用一旦匹配，即可点击；客户端按文档、会话、运行、尝试和来源键查询当前原文，通过校验后按 PDF／EPUB 原生位置导航。未匹配的编号不推测位置。临时箭头不代表回答成功；保存后仍按消息自己的来源记录校验和跳转。旧消息缺失来源记录时只显示编号。

搜索返回的 `blockId` 也可直接作为原文引用，例如 `[c41151675761-182]` 或提供方的 `cite`／`filecite` 来源标记，无需再调用 `read_passage`。仅为有效文档会话中实际返回过的搜索结果登记跳转来源，保存其 `blockId`、原文、原生位置、版本与内容校验值；搜索不计入已读段落覆盖。仅搜索过、未在本轮读取的段落仍等回答保存后显示箭头。兼容回答中紧邻的显式对应关系 `[S1] c41151675761-182`，但不覆盖已有的正式 `sourceId`，也不根据编号推测段落。未知或过期的段落不能获得有效跳转。

兼容 `[S10 对应的摘要原文，blockId 5085806ae514-10]` 这类包含说明文字的方括号引用，`blockId` 与值之间可用空格、冒号或等号。只按其中明确且唯一的段落 ID 校验、保存和显示一个原文箭头，不把说明中的 `S10` 当成新分配的来源编号。未知段落、多处 `blockId`、未闭合引用和代码中的文字不会因此获得跳转。

来源记录跟随同一文档、同一聊天会话的已保存历史，不依赖当前模型或提供方的私有 continuation。切换模型、思考等级或提供方时，模型专属续接状态仍按连接标识隔离；可引用的历史来源按当前原文版本、段落正文及内容校验值重新确认，恢复其原有 `sourceId`／`blockId`，不要求再次读取。用户消息中的来源、其他聊天会话或文档的来源、过期或冲突的编号不能据此获得跳转；历史引用也不计为本轮新读段落。已有运行记录的 `readingCoverage.historicalCitationKeys` 记录可用历史引用键数量，不采集额外正文。

## 同步与重新生成 · Issue #62 · 2026-10-15

历史加载失败时显示“重新加载”，只读取历史记录。回答明确失败、主动停止或意外断流后统一显示“重新生成”，不随内部历史查询的成功或失败切换按钮。点击后内部先核对保存状态：已有完整回答就恢复，没有才重新调用模型。检查失败时提示“暂时无法读取对话记录，请稍后重试。”，保留原按钮和已有内容，不发起生成请求。已收到 `done`、确认保存但尚未读回记录时显示“恢复回答”，只查询消息，不重新调用模型。不会自动重放 POST。

新客户端为每个问题生成可选 `userMessageId`（32 位小写十六进制），发送与显式重新生成使用同一个 ID。服务端在聊天互斥锁内仅复用同一文档尚无回答的最后一条用户消息，保留其 ID、时间、正文、引用、附件和阅读位置，并将该问题排除在历史输入之外。已有答案、后续消息、跨文档 ID 或改变原问题的请求返回 409；未提供 ID 的旧客户端保持原行为。

有安全恢复点时提供“继续”，保留原run、问题和工具进度；后台仍运行时优先重新连接。没有恢复点时的重新生成使用点击时当前选择的提供方，以及服务端最新已保存的模型/思考配置；模型设置保存中禁用重新生成。原问题的阅读位置、引用和图片不会随当前页面变化而重取。新尝试替换当前前端半成品（含草稿和思考），不归档成另一条回答；查询失败或请求在流开始前被拒绝时保留旧内容。每次尝试的失败审计和用量保留；不删除其他完整对话。重新打开文档可从末尾未回答的用户消息恢复重试入口。停止、卸载和迟到事件仍受请求身份与取消信号隔离。

SSE 事件形状不变；`userMessageId` 是请求中的问题身份，不是 SSE 消息序号或断点续传协议。下方冻结表描述旧版约定，以上扩展优先。

## API 思考过程 · 2026-10-15

新增 `reasoning {text:string}`，流式转发 API 明确返回的 `delta.reasoning_content`，与答案的 `delta`、候选正文 `draft`、工具状态 `activity` 分开。一次提问中多个工具轮次的思考按顺序追加，轮次之间插入空行。前端把思考放在可展开的过程记录中。收到思考片段后同样禁止自动备用拼接。取消或断流时只在当前界面保留已收到的片段，不将其保存为成功回答。

成功保存时，提供方返回的思考文本进入助手消息的可选 `reasoning` 字段，刷新后可回看。它不属于 `content`，复制答案及历史问题组装不包含它。API 活动窗口中的原始 `reasoning_content` 仍按协议回传，不受展示格式影响；运行审计不重复保存这份续接字段，诊断日志不记录思考正文。思考展示和正文不再施加宿主字节上限。本扩展仅显示 API 返回的字段，Codex 原生 reasoning 事件继续不向正文或此通道转发。

## 持续文档会话 · 2026-10-15

Codex 文档会话保留持久 thread，并在同一 turn 内读取和回答。API 保存完整有效消息窗口，达到上下文阈值时用检查点压缩旧记录，工具调用与结果保持配对。此节替代下文旧两阶段成文策略和文档聊天的三分钟上限；文档交互上限为十分钟，取消始终有效。

普通 Codex/API 文本提问记录发送时的原生阅读位置，默认不附加当前整页或整章。页面总结操作也由 Agent 根据位置自行读取；主动引用只发送选中的原文及位置，不扩展所在章节；图片附件也不触发整页文字提取。优先提供生成概要；没有有效概要时才使用元数据摘要，不重复附带两份背景。旧普通聊天的历史原文额度不裁剪持久文档会话；后者由 Codex 原生压缩或 API 检查点管理。原生 Anthropic Messages 目前走文字预检索、持久消息与压缩，不宣称已支持自主工具调用。

新增 `draft {text:string,reset:boolean}`：API 的 content 在 stop/tool_calls 确认前以增量候选文本显示；reset=true 清除候选文本，不改变已提交的 delta。工具调用出现时丢弃候选文本；成功 stop 后用 delta 提交完整答案并清除候选显示，不再额外调用模型成文。Codex 按 agentMessage.phase 直接流出正式答案，工具与 commentary 不混入正文。缺少阶段的旧协议只能在完整消息/turn 结束后确认候选。draft 一旦可见也禁止自动切换备用，不能在可见部分输出后拼接另一模型答案。

前端显示候选文本以维持增量体验，但只将 delta 累积内容与服务端保存结果核对；错误/断流不会把候选内容保存为成功答案。DeepSeek 等提供方要求的续接字段保留在 API 活动窗口，并在同一模型的后续请求回传；可见思考通过上方独立通道展示和保存，不混入答案正文。

## #41 文档检索扩展 · 2026-10-14

全文工具问答沿用下方请求、正文追加、备用和成功保存约定，增加可选 `activity` 事件：`{phase:"indexing"|"reading"|"writing",message:string,tool?:string}`。原有五种事件的形状不变；不识别该扩展的客户端可以忽略它。

`activity` 只显示准备原文、检索/读取及生成答案的状态，不包含完整工具参数、原文工具结果、模型推理或进度百分比。Codex/API 的全文工具路径在读取阶段仅发送 `activity`，读取结束后用收集到的原文生成最终回答，才开始发送 `delta`。成功序列为 `status → activity* → delta+ → done`；备用与失败仍遵守下方终态规则。`activity` 不代表正文已经输出，也不代表请求成功。

`message` 可包含经过清理和长度限制的检索关键词、章节名或 PDF 页码，用于说明当前工具的目标和用途，例如“正在检索 ‘cobalt’ · 查找相关原文”“正在查看第 12 页 · 核对原文与相邻段落”；不传递完整参数 JSON。前端以书本图标和状态文字显示，原文或最终答案不包含这些状态。全文索引在导入／解析流程中提前准备，提问命中缓存不发送 `indexing`；只有补建或重建才发送该状态。

本扩展的 OpenAPI、SDK 解码、前端状态显示及共用 fixtures 随 #41 一起更新。下方 2026-10-05 冻结表保留作为原协议基线；其中“事件形状始终不变”指原有事件，新增 `activity` 以本节为准。

## 本轮联调冻结项 · 2026-10-05

本节是已确认的 LobeHub 前端迁移与后端统一适配工作的固定边界。两方分别执行 [前端任务](./frontend-streaming-migration.md) 和 [后端任务](./backend-streaming-adapter.md)，内部实现可自行决定；修改下表必须先由协调会话确认并同步两方，不能单方改变字段、追加/替换语义或完成条件。

| 项目             | 本轮固定约定                                                                                                                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 接口与认证       | `POST /api/documents/{documentId}/chat`；NeoRead 会话 Bearer token；JSON 请求。不是 Agent API Key。                                                                                              |
| 必填请求字段     | `provider: "codex" \| "claude" \| "kimi" \| "api"`、`prompt: string`、`context: string`；context 可为空。                                                                                       |
| 可选请求字段     | `references: SourceReference[]`、`attachments: string[]`，省略等价于空数组；附件是当前文档块 ID。不新增 connectionId 或客户端模型/认证字段。                                                    |
| 事件与 JSON data | `status {status:"reading"\|"reading-image"}`、`delta {text:string}`、`fallback {message:string}`、`error {error:string}`、`done {ok:true}`。仍使用独立 SSE event 行，不另包 type/payload 外壳。 |
| 正文             | delta 仅为新增原始文本，保留空格/换行；按到达顺序追加。不是累计全文、HTML 或 AST，不携带推理/工具/日志。                                                                                        |
| 成功终态         | 适配器确认成功且完整助手消息保存成功后，仅一次 done；最终全文从 messages 读取并替换临时回答，不再次追加。                                                                                       |
| 失败终态         | 流开始前非 200 JSON error；开始后仅一次 error，不再 done；终态后无正文。EOF 本身不代表成功。                                                                                                    |
| 取消/断流        | AbortSignal 断开请求并停止上游；不承诺取消事件。保存竞态/终态丢失由 messages 核对；不自动重新 POST。                                                                                            |
| 备用策略         | 最多从选定 Agent 切换到已配置且验证通过的对应备用 API；只允许首个正文之前切换，先 fallback 再 delta。已显示正文、主动取消、总超时均不自动切换；不能自动轮询另两种 Agent。                       |
| 请求限制         | 维持当前 prompt 16,000 / context 256,000 UTF-8 字节、最多 4 个附件、3 分钟总超时及交互请求并发限制。                                                                                 |
| 暂不支持         | wire 版本字段/协商、序号、messageId、usage、断点续传、正文替换事件。不得依赖未实现字段。                                                                                                        |

正常序列为 `status → delta+ → done`；备用序列为 `status → fallback → delta+ → done`；失败为 `status → [fallback] → delta* → error`，也可能在建立流前直接 HTTP 失败。SSE 注释可忽略；网络读取分片没有业务含义。主动取消或断网可能没有终态。

**实现状态边界：** 下方正文记录 `2afe113` 已交付行为。迁移目标会将“首段前可用配置内备用”统一到普通文字及图片/Kimi 路径，并把已支持的备用 HTTP API 改为真实流；这两项由后端 B2 交付，不能在交付前视为已实现。事件形状始终不变，前端需兼容单个大 delta。其余冻结项延续当前协议；后端须补足终态后拒绝迟到事件等边界测试。

联调至少共同覆盖成功、首段前备用、首段后失败、主动取消、无 done 断流、保存成功但同步查询失败。前端用相同事件 fixtures 回放，后端用 gated HTTP 测试验证首段在上游结束前送达。两方都不以“HTTP 200”或“已有文字”代替成功终态。

后端负责调用 Agent、过滤协议事件、及时发送回答片段，并在成功结束后保存完整回答。前端负责接收 SSE、维护临时回答及渲染状态。Markdown、公式、代码块的渲染方式、刷新频率、自动滚动及取消后的展示由前端决定。

`2afe113` 的三种 Agent 协议实现已合入 main。本轮统一服务来自 `backend/unified-streaming`，随 `frontend/lobehub-streaming` 联合分支合入 main。阶段实现及证据见 [后端进度](./implementation/backend-streaming-progress.md)。顶部冻结表保持不变。

## 1. 请求接口

```http
POST /api/documents/{documentId}/chat
Authorization: Bearer <当前 NeoRead 会话 token>
Content-Type: application/json
```

```ts
import type { SourceReference } from "@neoread/core";

type ChatRequest = {
  provider: "codex" | "claude" | "kimi" | "api";
  prompt: string;
  context: string;
  references?: SourceReference[];
  attachments?: string[];
};
```

`claude` 对应 Claude Code，`kimi` 对应 Kimi Code，`api` 对应设置中填写的 OpenAI 兼容 API（地址与 Key）。`references` 用于保存来源引用；EPUB 使用自身的 `href`、`locator` 等位置字段，PDF 使用页码，类型见 [neoread-core](../packages/neoread-core/src/index.ts)。

普通提问默认传空 `context` 和 `references`，并记录发送时的原生 `readingLocation`。手动引用、解释选区或提问批注时，只发送用户主动选择的原文和位置，不附带所在整章、邻近段落或全篇批注。图片附件不自动附加当前页文字。Codex/API 文档 Agent 根据概要、位置和问题调用工具；未具备文档工具的 CLI，仅在用户主动点击“总结当前页面／章节”等操作时通过阅读器取得该范围文字。无工具 API 的预检索仍复用后端原文索引。

持久文档 Agent 直接使用结构化会话、当前问题和明确引用，不再提前组装旧式完整历史提示词。只有普通无工具／图片适配路径按需组装兼容提示词。

客户端和服务端对显式原文附件统一执行 256,000 UTF-8 字节上限，超限提示用户减少引用，不静默裁剪，也不提供自动扩展章节后的裁剪弹窗。旧消息和来源仍保留。历史来源完整保留并去重；持久文档会话的上下文由 Pi、Codex 原生机制或旧 API compact 管理。

`attachments` 是当前文档已有图片块的 ID，例如 `p1-b1`，最多 4 项。后端读取并发送图片；前端无需在此请求中上传 base64。`prompt` 必须非空，最多 16,000 UTF-8 字节；`context` 最多 256,000 UTF-8 字节。没有摘录时传空字符串。

```json
{
  "provider": "codex",
  "prompt": "请解释这段内容",
  "context": "当前摘录……",
  "references": [],
  "attachments": []
}
```

通过 `fetch` 发起 POST 并读取 `response.body`。原生 `EventSource` 不适合此接口，因为需要 POST 请求体和 Authorization 请求头。复用现有 `configureAPI(token)` 与会话初始化，不另建 Agent 登录流程。

## 2. 响应与事件数据

成功建立输出流后，HTTP 状态为 `200`，响应头为：

```http
Content-Type: text/event-stream
Cache-Control: no-cache
X-Accel-Buffering: no
```

每个 SSE 事件由 `event:` 行、`data:` 行及一个空行组成。`data` 是 JSON；正文中的换行在 JSON 中转义。以下类型描述每个事件解析后的结构，**不是另外包在 HTTP 响应中的 JSON 对象**。

```ts
type ChatStreamEvent =
  | { event: "status"; data: { status: "reading" | "reading-image" } }
  | {
      event: "activity";
      data: {
        phase: "indexing" | "reading" | "writing";
        message: string;
        tool?: string;
      };
    }
  | { event: "delta"; data: { text: string } }
  | { event: "fallback"; data: { message: string } }
  | { event: "error"; data: { error: string; kind?: string } }
  | { event: "done"; data: { ok: true } };
```

| 事件       | 含义                                                        | 前端处理约定                                           |
| ---------- | ----------------------------------------------------------- | ------------------------------------------------------ |
| `status`   | 后端已开始处理。不是进度百分比，也不是回答正文。            | 可以进入等待回答状态。                                 |
| `activity` | 文档原文准备、读取或最终回答生成状态。                      | 更新本次请求的状态提示，不追加到正文。                 |
| `delta`    | 回答的新增文本片段。                                        | 按到达顺序追加到本次请求的临时回答，不能替换已有全文。 |
| `fallback` | 主 Agent 未输出文字便失败，已切换到通过能力测试的备用 API。 | 可以显示提示；不要将提示写入回答正文。                 |
| `error`    | 本次请求失败。流建立后 HTTP 仍然为 200。                    | 结束生成状态，显示错误；不要继续等待 `done`。          |
| `done`     | 完整回答已经成功保存到后端数据库。                          | 将本次请求标记完成，读取消息列表与已保存记录对齐。     |

`error.kind` 是可选的错误分类。例如 `content_policy` 表示模型明确因安全策略拒答；前端仍使用 `error.error` 显示说明。

`delta.text` 是原始回答文本，可能包含 Markdown。它不是累计全文，不保证是一个 token、一个字、一句话或完整的 Markdown 节点。后台不会把推理内容、工具输出、CLI 日志或重复的最终全文放入 `delta`。目前没有 message ID、序号、usage、心跳或断点续传事件。

一次成功响应示例：

```text
event: status
data: {"status":"reading"}

event: delta
data: {"text":"这段内容"}

event: delta
data: {"text":"说明了 HTTP 流式传输。\n\n"}

event: delta
data: {"text":"**关键点**是逐段接收数据。"}

event: done
data: {"ok":true}

```

后端在每个事件后调用 `Flush()`。网络和运行时仍可能合并多个事件，或把一个事件切成多个读取块。因此，一次 `reader.read()` 不等于一个事件，也不等于一个文本片段。

## 3. 完成、失败、取消与保存

正常顺序是 `status → delta… → done → 连接结束`。发生自动切换时为 `status → fallback → delta… → done`。失败可能发生在首个 `delta` 前，也可能发生在若干片段后；`error` 后没有 `done`。

用户消息在开始生成前保存。生成中的助手文字只存在于临时输出中；后端确认 Agent 成功完成后，才保存一条完整的助手消息，再发送 `done`。前端不要为每个 `delta` 创建一条持久化消息。

收到 `done` 后，可调用 `GET /api/documents/{documentId}/messages`，也就是现有 `api.messages(documentId)`。该接口返回的助手 `content` 是完整回答。不要再将它追加到临时回答，否则会重复显示。前端决定如何用已保存记录替换临时消息。

流开始前的校验、登录或并发错误使用非 200 HTTP 响应和 `{"error":"说明"}`。常见状态为 `400`、`401`、`404`、`409`；`409` 表示已有交互式 AI 请求运行。应先检查 `response.ok`，再选择 JSON 错误处理或 SSE 读取。

流开始后的失败使用 `event: error`。一旦已有文字送达，后端不会自动切换到另一个模型追加第二份回答。不完整的助手回答不会按成功结果保存。当前端没有收到 `done` 就遇到 EOF、网络错误或解析错误，应视为“完成状态未确认”。如果后端恰好已保存、但终止事件在网络中丢失，数据库仍可能有完整回答；应重新读取消息列表确认，不要断言一定没有保存。

取消使用本次 `fetch` 的 `AbortController.abort()`。连接断开会传播到后端 Context，终止 CLI 并清理临时工作目录。主动取消不保证还能收到终止事件。用户消息不会因此回滚；若取消与保存同时发生，仍以消息列表为准。前端决定是否保留临时文字供查看，但不能将其显示成已保存的成功回答。

后端每次生成的超时为 3 分钟；完整回答不再施加宿主字节上限。Agent 启动或思考期间可能只有 `status`，暂时没有 `delta`。受管理聊天使用原run事件接口自动重连并去重，不对断流自动重放新聊天POST；有resumable检查点时使用独立continue接口。

## 4. 各 Agent 的后端适配

| Provider | 后端获取的增量事件                                                                                 | 对前端的统一输出                   |
| -------- | -------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `codex`  | `codex app-server` 的 `item/agentMessage/delta`                                                    | `delta {text}`                     |
| `claude` | Claude Code `stream-json` 的 `content_block_delta / text_delta`，启用 `--include-partial-messages` | `delta {text}`                     |
| `kimi`   | Kimi Code ACP 的 `session/update / agent_message_chunk`                                            | `delta {text}`                     |
| `api`    | Chat Completions SSE 中 choice 0 的 `delta.content`；`reasoning_content` 走独立思考通道            | `delta {text}`、`reasoning {text}` |

前端无需解析上述 CLI 协议，也无需为不同 Agent 编写 SSE 分支。纯文字及带图片请求都使用相同事件结构。Codex 的完整消息事件仅用于补齐未发送后缀与一致性校验，不会重复发送已有内容。

本轮 `backend/unified-streaming` 已将 `text-api` / `image-api` 接到 OpenAI Chat Completions SSE：发送 `stream:true`，只消费 choice 0 的 `delta.content`，要求 `finish_reason:stop` 与 `[DONE]`。不支持 SSE 的上游明确报错，不自动再发非流请求；尚未声明其他 API 协议兼容性。正文及图片输入共用相同适配器与输出。前端仍须兼容单个大 delta。

本轮普通 Codex/Claude 文字、Kimi 和图片均使用统一备用策略：首段前仅切到已配置且通过所需能力验证的对应备用 API；先 fallback 后 delta。首段后失败、客户端取消、总超时均不切换。后台任务的失败 attempt 单独丢弃，不混入备用正文。配置在请求开始时建立快照，不在生成中途读取新 key 或模型。

当前 `/api/ai/config` 仍是无密钥的配置/验证状态读取入口；只返回 hasKey，保留文字和图片验证结果。CLI 登录状态由现有 providers 接口提供，不把安装、登录、文字能力、图片能力混为一个状态。本轮没有新增连接目录或 connectionId。

错误和成功终态由同一 SSE writer 门控。写入/Flush 失败取消上游；Codex 尝试 turn/interrupt，Kimi 发送 session/cancel 并等待原 prompt response，400ms watchdog 强制回收。Claude 先 SIGINT 再有界强制退出。取消开始后拒绝正文；Claude result 后忽略迟到文字且仍要求进程正常退出。Kimi 校验 sessionId 和协商版本。

## 5. 前端工作范围

已有接入点是 [packages/api-client/src/index.ts](../packages/api-client/src/index.ts) 的 `chat()` 和 [apps/web/src/Workspace.tsx](../apps/web/src/Workspace.tsx) 的发送流程。当前 SDK 使用 `onDelta(text)` 转发片段，已有 `AbortSignal`、`onFallback`、错误处理与完成检查；当前界面通过 `setStream(previous => previous + text)` 追加内容。`status` 尚未通过 SDK 回调暴露。前端同事可在此基础上决定是否调整接口和渲染实现。

需要前端确认以下行为：

1. 使用流式 UTF-8 解码和跨读取块缓冲；正确处理一个读取块含多个事件、一个事件跨多个读取块，以及中文字符被切开的情况。
2. 在请求结束前持续显示 `delta.text`。如为性能合并刷新，应保持文字顺序，不等待完整响应才渲染。
3. Markdown、代码围栏、公式等可能暂时不完整，渲染策略由前端决定。回答内容应按不可信文本处理。
4. `done` 后对齐已保存消息；`error`、主动取消、异常 EOF 都能结束生成状态，并与成功状态区分。
5. 切换文档或开始新请求后，旧请求的回调不再修改新会话的显示。
6. 长回答的自动滚动、用户上翻后的滚动策略，以及每帧批量刷新由前端决定。

这里没有要求前端增加模拟打字动画。后端提供的是 Agent 实际到达的片段，前端按需要组织渲染。

## 6. 联调与验证

后端自动测试覆盖三种 Agent 的纯文字和图片 HTTP/SSE 请求。测试中的 Agent 发出第一段后会暂停，只有 HTTP 客户端收到并确认该段，才继续输出和完成，因此能检测后端缓冲和遗漏 `Flush()`。另有重复完成事件、跨会话事件过滤、RPC 操作拒绝、失败、取消、临时目录清理及不完整回答不落库的测试。

```sh
cd apps/server
go test ./internal/neoread -run 'TestAgent|TestCodexProtocolBoundaries|TestChatStreamsOverHTTP|TestChatPartialFailure' -count=1
```

真实调用可选以下测试，只发送内置原创提示，并使用 CLI 自身登录：

```sh
NEOREAD_TEST_STREAM_PROVIDER=codex go test ./internal/neoread -run '^TestLiveAgentStreaming$' -count=1 -v
NEOREAD_TEST_STREAM_PROVIDER=claude go test ./internal/neoread -run '^TestLiveAgentStreaming$' -count=1 -v
NEOREAD_TEST_STREAM_PROVIDER=kimi go test ./internal/neoread -run '^TestLiveAgentStreaming$' -count=1 -v
```

本次本机实测：Codex CLI 0.160.0 返回 193 个片段，首段约 6.1 秒、完成约 10.6 秒；Kimi 返回 214 个片段，首段约 6.2 秒、完成约 11.8 秒。这些是一次请求的记录，不是延迟承诺。Codex 另通过合成图片识别测试。Claude Code 2.1.220 当前未登录，已验证模拟协议，真实生成待具备登录环境后验证。

人工联调可在合并后的仓库运行 `pnpm dev`，打开终端输出的带会话 token 的 NeoRead 地址。使用已登录的 Agent，分别测试长段落、代码块、公式和图片问题，确认首段提前显示、没有最终全文重复、取消后不再追加、失败后能重新发送。不要求用浏览器自动化验收；界面效果由前端同事人工确认。

官方协议参考：[Codex App Server](https://learn.chatgpt.com/docs/app-server)、[Claude Code 流式响应](https://code.claude.com/docs/en/headless#stream-responses)。

## 本轮类型与回放证据

[OpenAPI](./openapi.yaml) 的 `ChatStreamEvent` 描述原有五事件与可选 `activity` 扩展；`text/event-stream` 实际仍是 SSE 文本，没有 JSON envelope。生成类型位于 `packages/api-client/src/schema.d.ts`。可共用 [v1 fixtures](./fixtures/agent-streaming-v1.json)，覆盖成功、文档工具状态、备用、部分失败和无终态断流。`TestFrozenStreamFixtures` 通过实际 writer 回放，检查事件形状、正文追加及终态后拒绝事件；前端使用相同文档工具 fixture 验证状态不混入正文。

本轮真实 CLI 的版本、文字/合成图片首段与完成时间、取消结果及未验证项，以 [后端进度](./implementation/backend-streaming-progress.md) 为准。上文原有历史实测仅描述先前基线。Claude 未登录、商业备用 API 实测、合并前端后的真实人工验收仍待完成；模拟协议和 HTTP gated 测试不替代这些验收。

## 统一会话与每轮文档上下文

阅读器、快捷聊天、工作台和无头客户端统一按 `sessionId` 定位会话。会话的 `documentId` 仅表示可空的创建来源，`relatedDocumentIds` 用于筛选；消息和运行的 `documentId` 表示发送时的当前文档，空字符串表示无焦点。切换窗口只更改下一次输入，不改变正在执行的运行。旧版按文档寻址的接口继续校验关联，文档来源跳转始终按实际证据校验。

- `GET /api/chat-sessions` 返回全部会话，支持 `documentId` 和 `workspaceId` 交集筛选。`POST` 可指定初始关联文档和工作区。
- `GET /api/chat-sessions/{session}` 返回单条会话和最新运行；`PATCH` 修改名称、侧栏状态或授权，`DELETE` 删除会话，`POST .../fork` 从最近已提交回答分叉。
- `GET .../{session}/messages` 读取同一会话的完整历史。文档导出只包含该文档的问答。
- `POST .../{session}/chat` 通过 JSON 或 multipart 提交问题，返回 `202 ChatRun`。`focusedDocumentId` 指定本轮当前文档；`readingLocation`、`references` 和原文摘录随问题保存。`libraries` 与 `documentIds` 独立限定书库范围，焦点超出范围的请求不会保存或执行。
- `GET .../{session}/runs/{run}/events` 回放并订阅同一运行；取消、审批、插话、继续均从运行定位原问题，而非当前窗口。`GET .../runs/{run}/read-sources/{attempt}/{source}` 由运行解析原文文档，核验版本和出处。
- 手动会话的文档工具可显式传 `documentId`，无当前文档时必填。跨文档结果按 `[R…]` 书库来源引用，不复用另一份文档的局部原文编号。会话重新聚焦或范围改变时，按本轮获准内容重建历史，禁止复用不匹配的 Pi 原生上下文。

阅读器自动带上文档和位置，工作台不继承上一轮的位置。`@` 只向问题插入文档标题，不设置 `documentIds` 或 `libraries`。

运行由 Go 服务管理，不依赖发起 POST 或订阅 SSE 的连接。最多同时运行四个会话，每个会话同时只运行一次；超过上限返回 429，同会话重复运行返回 409，均不保存新问题。切换文档、会话、侧栏或断开事件连接不会取消运行。前端按 session 保存独立的消息、思考、候选文本和取消状态，重新进入会话时查询服务端并订阅现有 run，不自动重新 POST。停止应用会取消并等待所有文档任务；重新打开时把残留 running 记录核对为已完成或已中断，由用户显式继续未回答的问题。

自有 Agent 通过 `apps/agent` 的 pi SDK worker 执行模型与工具循环。Go 用私有临时目录启动进程，通过版本化 JSONL stdio 传入配置、已接受的 pi entries 和允许的工具清单；密钥不放入命令行。worker 使用内存凭据、内存 SessionManager 和显式 ResourceLoader，仅在用户明确授权时加载项目扩展和 MCP；本机工具遵循会话的工作区授权。读取工具仍在 Go 中绑定当前文档、版本、权限、预算和审计。Pi 第 255 轮通过 steering 提醒模型优先补充必要证据并尽快完成，不直接终止或禁用工具；可恢复的工具参数和执行错误回填模型，取消、失效文档/尝试及不可关联的协议错误仍为失败。API 连接与推理强度规则沿用 NeoRead，禁止跨源请求和跟随重定向；CLI 后端继续使用自身协议与登录。

Pi 只在历史、配置和工作区授权一致时复用会话。Pi 的 `prompt` 完成且 `waitForIdle` 收敛后，常驻进程发送本轮终态，一次性进程还需要正常退出。最终答案完成来源记录解析后，Go 才在同一事务提交答案和 continuation。未匹配到已读来源的编号不导致失败，仅不生成跳转元数据；缺少正常终态、取消、超时、保存失败都不覆盖此前正式接受的 continuation；独立的私有运行checkpoint用于安全继续，不被当作成功助手消息。`done` 只在答案持久化后发送。运行事件也存入 SQLite，便于重新订阅已结束的 run；临时草稿不作为成功 assistant 消息保存。

pi 原生 entries 保留工具调用配对、推理协议字段及压缩记录。历史图片与其他工具结果一起保留在原生 entries；Pi 压缩决定哪些内容仍进入模型上下文。移除宿主正文、候选正文、思考、运行事件和 native entries 的固定字节上限，不新增裁剪或淘汰算法。

后台翻译、概要、分类和公式处理继续使用既有链路。自有 Agent 仍按已有能力检测结果选择工具或预检索；本次没有扩充模型检测/登录协议。安装包通过现有 Electron 的 Node 模式运行 worker，不要求用户安装 Node。打包 smoke 在移动后的资源目录验证 pi 的模型流、工具往返和 entries，防止依赖意外从开发 checkout 解析。

## 2026-10-23：联网授权与工具执行记录

聊天 POST 入口接受可选 `webSearch: boolean`。省略时跟随已保存的联网配置，未配置时默认自动搜索；显式 false 关闭本轮。该值保存在用户消息，重新生成必须与原问题一致。支持范围和请求边界见 [联网搜索](web-search.md)。

增加 `event: tool`，`data` 为统一的 `ToolActivity`：`id`、`kind`（search/web/tool）、`tool`、`title`、可选 `target`/`url`/`detail`、`status`（running/completed/failed/cancelled/unavailable/deferred）、`startedAt` 和可选 `finishedAt`。同一个 id 更新同一步；正文、思考、done 或错误不删除已有步骤。执行记录不再设固定数量上限，记录独立于回答正文，不作为 delta 追加。

成功的助手 Message 可带 `tools` 与 `webSources`。网页来源保存 URL、标题、search/page 类型、获取时间、可选正文快照和 truncated 状态，不与原文位置引用混用。独立会话已有运行事件存储同时保留失败和取消过程；客户端恢复同一个 run 时按 id 合并步骤。

新增事件不改变 `done` 的含义：完整 Provider 结束、原文来源校验和回答/执行记录保存成功后才发送 done。取消、部分输出失败不追加备用答案；开启联网的回合也不静默切换搜索后端。

## 过程展示：shadcn Trace

侧栏用 Base Nova Trace 将思考、工具调用和网页来源显示在同一组过程记录里。执行中默认展开，并显示当前工具、目标和并行调用数量。结束后默认折叠为操作摘要，失败数和取消数保留在摘要中。展开后，工具详情可逐项查看，失败原因直接显示。手动切换的展开状态在流式更新和折叠外层时保留。

临时 `activity` 直接显示为 Trace 行，不推断历史执行记录或工具结果。实际执行步骤仍来自 `tool` 事件并按 id 更新，来源快照仍来自已保存的 `webSources`。渲染组件沿用现有 SSE、持久化、来源校验和取消语义。运行中标题、折叠高度和箭头动画尊重减少动态效果设置。开发预览位于 `/__web-search`，可切换运行中、完成、失败、取消和明暗主题，也可拖窄预览区。

默认和完全权限共用 Pi 工具。默认权限的敏感调用通过 `approval` 等待决定；拒绝或请求过期不得执行，恢复历史记录不会重复授权。只有单独信任项目扩展时才加载扩展和 MCP。只读和仅编辑工作区模式使用 Pi 的文件工具，由 Go 校验每次文件操作。

Work 执行记录在 `tool` 事件里增加可选的 `work` 对象。它标明工具由 Pi 或 NeoRead 执行，包含经过脱敏并限制大小的请求参数、文本输出、结构化结果、文件变更及可用的退出码和耗时。Go 宿主的文档、书库、网页和受限工作区工具与 Pi 工具共用运行 ID 和调用 ID。只有工具实际提供进度时才流式更新。取消保留已经展示的输出，迟到的进度不会覆盖终态。

Work 按流中顺序交错显示提供方可见的思考、普通过程说明和工具卡。`status.workTimeline` 标识 Work 并带回已保存续跑的过程，`draft.reset=true, keep=true` 把工具回合或插话前已正常结束的候选正文转成过程说明，正式回答仍只从 `delta` 提交。工具由首次出现的 `tool` 事件定位，同一调用后续事件只更新卡片。成功后按同样顺序保存到 `Message.workTimeline`。旧 Work 记录可从已保存的运行事件恢复思考和工具位置。

普通 Chat 继续使用折叠摘要。过程文字、参数与输出留在本地对话记录中，不写入诊断日志。页面 `/__work-trace` 可切换 Work/Chat、运行中、完成、失败和取消。

书库列表、元数据、正文搜索、正文读取和批注工具返回 `resources`，并在 `tool.resources` 中携带同一组引用。编号在同一会话内唯一：Pi 会保留之前轮次的工具结果，新一轮从会话已有的最大编号续接，同一资源沿用原编号。回答只引用实际返回过的 `[R1]` 等编号，可以引用之前轮次的资源；未登记的编号保留为文字。文档和批注走阅读器目标导航，正文点击时根据文档、PDF 页或 EPUB 章节、块 ID 和原文指纹重新校验。位置失效时仍可打开文档。资源引用随工具记录保存，不从展示用的截断文本恢复。

## Pi 运行恢复契约

ChatRun新增可选resumable。POST `/api/chat-sessions/{session}/runs/{run}/continue` 无需重新提供问题正文，成功返回202 ChatRun；沿用原run ID及问题ID，不能并发继续或跨 API 配置、模型配置、文档版本和后续问题恢复。该恢复尝试重新开始事件序列，客户端明确继续时清理未完成文本并保留已完成工具，之后按同run事件流接收。普通断线重连不重置序列，核对并跳过完整重放前缀。

worker的checkpoint/ACK是Go与Pi之间的私有协议，不直接出现在UI事件或公共ChatRun中。保存确认失败禁止下一次模型或工具调用；工具执行中恢复点不可继续，避免重跑状态不明的工具。模型连接失败自动恢复仍使用Pi自身的会话重试与压缩机制。

## 工作台会话

工作台可用 `/api/chat-sessions` 创建不绑定当前文档的本地会话；普通聊天不限制检索范围。它沿用应用已配置的模型和联网设置，不依赖额外账号。`library_list` 和 `library_metadata` 还返回 `importedAt`（UTC 入库时间），与书目日期 `date` 分开。

`library_metadata`、`library_tags`、`library_note` 和 `library_annotations` 默认读取，读当前文档可省略 `document`。写入须明确 `action`，并用 `document` 指定完整 ID；只有批量标签使用 `documentIds`。元数据更新仅在 `patch` 中提交要修改的字段。

工作台支持本地定时任务和报告产出。定时任务用只读工作区执行。成功提交的 Markdown 报告可在产出视图中修改；工作区文件产出在交付前核对源文件，失败或取消不发布。

运行中可用原输入框提交补充指令；`run_instruction` 事件回报排队、已应用或未应用，不改变原问题或开启第二轮。重建模型上下文时包含已应用的补充指令，未送达的不重放。工作台会话可分叉、置顶或删除。确认删除后，会话和全部消息无法恢复，书库中的文档、批注正文和已发布的产出不受影响。

`library_folders` 按本轮范围查看目录及文档数量，包括整个书库范围内已保存的空目录。手动对话可用 `library_plan_folder_changes` 拟定新建目录和批量归类。先选用合适的已有目录；只有明确要求或没有合适目录才新建。方案随完成的回答保存，只有用户在界面确认后才按原清单整批写入；默认不移除其他目录归属，目录或文档状态已变化时不写入。
