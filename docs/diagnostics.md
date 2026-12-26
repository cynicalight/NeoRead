# 本地日志与诊断包

NeoRead 持续保存本地运行日志。用户在「设置 → 诊断 → 导出全部日志」或原生「帮助 → 导出诊断包」选择保存位置，生成 ZIP 后自行发送给开发者。没有自动上传。

桌面版的代理设置和 ChatGPT 连接检测也在「设置 → 诊断」中，可先排查连接，再按需导出日志。检测固定访问 `https://chatgpt.com/robots.txt`；跟随系统模式检测当前已生效配置，切换系统代理后需重启 NeoRead。

Agent 未连接时，点击卡片直接在浏览器发起授权；应用自动接收 SDK 回调，不再要求粘贴授权码或回调地址。浏览器显示成功仅代表回调已收到，应用收到换码、凭据保存与激活的完成确认后才更新连接。登录期间可取消，失败后可重新登录；重新登录失败不会替换已有连接。

`ai.connection.phase` 记录 `authorizing` / `exchanging`，`ai.connection.finish` 记录最终阶段与 `upstreamStatus`（未收到有效 HTTP 状态时为 `0`）。可按 `runId` 区分“仍在等待浏览器”和“回调后换码被上游拒绝”。终态还包含 `reasonCode`、`systemCode`、`errorType` 与最后一个 `callbackStage`。

登录补充以下诊断事件，均关联同一次 `runId` 和 `requestId`：

- `ai.connection.callback`：开始监听、监听成功或失败、收到请求、校验拒绝、接受回调、回调处理完成、取消、超时和关闭请求。记录端口与地址族；受控原因区分端口占用、地址不可用、state 不匹配、缺少授权码、重复回调、授权拒绝及路由或方法不匹配。`completed` 仅表示 SDK 回调处理完成，不表示换码、凭据保存和激活成功；`close_requested` 表示已请求关闭监听，worker 退出由外层确认。
- `ai.connection.request`：授权网络请求开始、收到响应、网络失败或响应正文读取失败。保留 HTTP 状态、耗时、异常类型和嵌套系统错误码，区分 DNS、连接拒绝、连接重置、网络不可达、TLS 和超时。
- `ai.connection.sdk`：SDK 最终失败的受控分类；即使 SDK 包装异常时丢弃 `cause`，仍能保留前面捕获的网络错误类型。

**授权失败响应正文的明确例外：** `ai.connection.request` 对 HTTP 4xx/5xx 响应，将完整正文写入 `upstreamErrorBody`。按用户要求，该字段不脱敏、不设长度上限；保留原始文本的空白和换行，落盘及桌面／服务端诊断包导出均保持字段值原样。成功响应正文不采集。若上游没有返回响应（例如连接被拒绝），不会伪造错误正文；正文读取失败则另记 `body_failed`。其他字段继续使用既有规则，回调参数不直接采集。历史日志无法补回此前丢弃的正文。 登录失败时，本次上游 HTTP 状态码与完整错误正文也会通过终态事件返回界面，显示在登录错误提示下方；正文按纯文本展示，可滚动、选择和复制，重试时清空上一轮详情。网络失败或未收到上游响应时保留原有错误提示，不展示历史请求的正文。

`GET /api/ai/quota?provider=codex|claude` 使用现有 loopback API 认证，仅读取 NeoRead 当前活跃的 Pi 连接，不读取 CLI 凭据、自定义 API 余额或任何 NeoRead 账户账务。Claude 显示 `seven_day` 周窗口的剩余百分比与重置时间；Codex 的 Sign in with ChatGPT 授权目前无公开的本应用 `client_id` 额度读取接口，明确显示不可用，不以账户周额度替代，也不切换登录通道。

额度响应中的 `remaining` 为 0—100 的百分比，`0` 是有效额度；缺连接、查询期间换号或上游未提供有效窗口时返回 `error`，不伪造零额度。重置时间如有则为 RFC3339。请求最多等待 15 秒并随调用方取消；worker 终态及退出确认后再次核对活跃凭据路径，拒绝旧账号结果。

`agent.quota.read` 记录 `requestId`、`provider`、`outcome`（`success` / `unavailable` / `failed` / `cancelled`）、`durationMs` 和安全 `errorCode`。仅实际失败时分类错误，成功及明确不可用的错误码为空；不保存凭据、请求头、账号 ID、额度响应原文或上游错误正文，界面错误也使用固定安全文案。

Zotero / EndNote 批量导入成功后，`import.translation_policy` 记录本次请求的 `autoTranslate`、目标 `library`、导入来源 `importSource` 和结果 `outcome`，通过 `requestId`、`documentId` 关联后续处理。该选项只用于新增论文，不改写已存在文档的任务状态；日志不记录论文内容或源文件路径。

## 导出范围

导出当前保留的全部 NeoRead 运行日志，包括正常、警告和错误事件、轮转文件以及之前的应用会话。不是仅提取错误或故障前后的时间窗口。功能上线前没有记录的历史和已经被保留策略删除的文件不能恢复。

桌面运行日志在应用 `userData/logs` 下；正式版与 `NeoRead Dev` 的路径分开。Go 服务通过 `--logs` 和 `--session` 使用同一目录与会话 ID，每个进程写独立文件。独立服务默认使用 `<library>/logs`。日志单文件约 5 MiB；单条完整授权错误正文可以使文件超过轮转大小。运行日志按最后修改时间最多保留 7 天、目录总量约 100 MiB；启动和轮转时以及运行中定期清理最旧文件。

本地 HTTP 请求只在值得排查时记录：服务端 `http.finish` 与前端 `api.finish` 只写非读取请求（GET / HEAD / OPTIONS 以外）、状态码 ≥ 400 或耗时 ≥ 1 秒的请求，不再写 `http.start` / `api.start`。轮询、章节和页面资源等常规快速读取此前占日志九成以上；它们的 `requestId` 仍经响应头返回，下游事件照常携带。网络失败与取消仍记 `api.failed` / `api.cancelled`。

原有 `<library>/cache/<documentId>/translation-failures/*.txt` 也纳入导出。它们继续遵循原有每份文档最多 10 个文件的保留策略，不在运行日志目录的 100 MiB 限额内。导出不修改或删除这些源文件。

ZIP 包含：

- `logs/`：桌面生命周期、Go 请求及后台任务、AI 调用阶段、前端 API 和异常、服务标准错误。
- `legacy/translation-failures/`：已有翻译失败诊断，移除原始模型输出，新文件保留段落 ID、失败原因和全部尝试的解析统计。旧的交错格式在首次正文标记后全部移除，因此旧文件后续尝试的统计也会一并隐藏，避免模型伪造分隔符泄漏正文。
- `environment.json`：应用版本、构建提交、操作系统和架构、桌面运行时与时区；服务启动日志含 Go 版本。
- `settings.json`：白名单中的阅读/界面设置、主 Provider、聊天和翻译模型。桌面主进程缓存这些信息，服务退出后仍可导出。
- `manifest.json`：格式版本、导出时间、文件列表与修改时间、缺失/跳过的文件、日志写入失败次数、保留与脱敏规则。
- `README.txt`：供用户反馈时填写发生时间、操作步骤、预期和实际结果的提示。

日志按时间及 `sessionId`、`requestId`、后台 `taskId`、模型调用 `attemptId` 关联。HTTP 响应头 `X-NeoRead-Request-ID` 连接前后端；不改变聊天 SSE 事件和完成保存语义。日志记录阶段与结果，不记录滚动、鼠标移动或每个生成片段。

## 脱敏与边界

除上述授权失败响应的 `upstreamErrorBody` 例外，新日志不附带请求/响应正文、文档正文、聊天、批注、附件、剪贴板或环境变量全集。其他 HTTP 失败只记录状态、稳定错误码和请求关联 ID，用户可见错误文案仍返回界面，但不落入日志，因为文案可能包含论文标题或裸主机名。导出同时移除旧日志中的 `userMessage` 字段；被截断的旧记录也不会保留该字段后的动态文案。前端异常记录异常类型和调用栈，丢弃可能含任意内容的异常消息首行。

除原样保留的授权失败响应正文字段，采集和导出均处理结构化凭据字段、已知会话凭据、Bearer/Basic 认证、常见密钥和 JWT、URL、用户目录与 Windows 路径。URL 整体替换，避免查询参数、用户名或路径内携带凭据。旧翻译诊断的原始模型正文整体移除。原文件不变，ZIP 仅收集固定日志目录和固定翻译诊断路径，不递归打包书库、不读取 CLI 凭据文件，不包含 SQLite、PDF/EPUB、聊天或批注数据。

只接受固定字段、有限长度的渲染进程事件；IPC 校验主窗口和主 frame，浏览器模式 API 使用现有本地认证。符号链接、非普通文件和超过 32 MiB 的旧翻译诊断文件被跳过并记入清单；运行日志允许导出完整授权错误正文。导出仅读取固定日志目录与旧翻译诊断目录。文件在导出时按快照长度读取，ZIP 逐文件压缩，不将所有日志同时装入内存。

脱敏针对 NeoRead 的日志字段及上述规则，不是对任意未知文本的保密证明。添加日志时必须遵守不采集正文和凭据的约定，不能依赖导出正则补救任意原始数据转储。

## 日志开发规范

涉及后台任务、外部调用、解析与协议、持久化、重试或恢复的变更，应按本节评估现有日志能否定位受影响流程的失败。有诊断缺口时补充安全的结构化事件；新增功能和修复 bug 都按此原则处理，已有日志充分时无需新增埋点。纯样式、间距、图标等不改变行为的调整无需新增日志。

本节的详细字段供按需参考，不要求为满足清单而改造本次范围之外的历史流程，也不表示所有历史模块已实现下述事件或字段。采集与导出的隐私边界、日志失败不影响业务的要求始终适用。

### 接入与关联

1. 检查受影响的入口、阶段、重要分支和保存边界，确认公共层已有记录能否说明失败原因。HTTP 中间件和 API client 已有请求日志；业务代码捕获的异常若缺少诊断信息，再在相应边界补充，未捕获异常监听无法覆盖此类异常。
2. 复用现有日志入口：Go 使用 `Server.diagnosticEvent` 或接入诊断 Store 的 `slog`，API 适配使用 `apiLog`；渲染进程使用 `reportDiagnostic`，桌面主进程使用诊断服务的 `record` / `logs.record`。新代码使用稳定事件名和结构化字段，不另建原始文本日志或直接转储任意对象。
3. 按实际链路复用 `sessionId`、HTTP `requestId`、后台 `taskId`、模型调用 `attemptId` 或解析 `runId`，保留必要的父子关联；每个操作无需具备全部 ID。一次业务操作包含多个任务或尝试时，应能从入口追到具体失败；后台任务脱离 HTTP 生命周期后仍需保留起源关联，独立任务则生成自己的任务 ID。关联 ID 不替代各自的取消和超时控制。
4. `DiagnosticEvent`、`validateDiagnosticEvent`、桌面 IPC 和 `POST /api/diagnostics/events` 有字段白名单与长度限制。新增渲染进程字段时，同步更新共享类型、两条接收路径的校验、脱敏和测试。下文的业务字段按需要接入，不是现有前端事件可以直接附带的字段全集；禁止把额外数据序列化进 `detail` 绕过白名单。

### 关键流程与按需字段

按本次变更涉及的边界参考下表，选择能区分故障的必要字段，无需为每个功能实现所有行或补齐全部字段。已有公共事件足以说明的步骤不重复记录；高频循环按阶段或批次汇总。

| 边界                   | 记录内容                                                                                                                                                                                                                               |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 实际运行环境与进程     | 应用版本、构建提交、正式版或 Dev、运行时版本；依赖版本、受控安装来源或脱敏后的可执行文件标识在会话/进程启动或依赖变化时记录并复用，无需每次调用额外查询版本。记录相关进程的启动/退出阶段与退出码，版本信息应对应实际调用的可执行文件。 |
| 导入、解析与后台任务   | 开始、阶段切换、终态、阶段耗时、处理/失败数量；区分空文字页、未处理页和解析失败。原生进程可能在返回前退出的阶段，先写入阶段事件；PDF 的具体字段见下文。                                                                                |
| 协议解码与数据校验     | 协议或校验规则版本、事件类型、受控字段路径、期望/实际类型、稳定失败原因；未知值归为 `unrecognized`。合法状态枚举可记录，任意字符串或整个失败 payload 不进入日志。                                                                      |
| 能力、配置与任务状态   | 影响后续行为的旧状态、新状态、触发原因、变更是否保存；区分显式能力检测、配置变化和运行时请求失败。记录因能力、版本冲突或资源不可用而提前拒绝执行的原因。                                                                               |
| 重试、降级、缓存与恢复 | 触发原因、尝试序号、上限、退避时间、是否已产生可见输出；缓存命中/失效或跳过处理的原因。取消等待、停止重试和恢复后的结果也要有终态。                                                                                                    |
| 外部服务调用           | 服务与操作类别、上游状态、受限请求 ID、安全错误码、耗时，适用时记录解析后的 `Retry-After` 等待时长。分别记录本地接口状态和上游状态，不把完整 URL、响应头或错误正文写入日志。                                                           |
| AI 流式输出            | 调用开始、首个真实正文、首个 SSE Flush、Provider 终态、协议校验和业务完成；失败时记录阶段及是否已有可见输出。流内错误、提前 EOF、超时和主动取消应可区分，避免逐 delta 写日志。                                                         |
| 引用校验与结果保存     | 来源校验的稳定失败原因、受控来源编号、证据数量、原文修订标识、阅读停止原因；保存时区分校验失败、修订变化、资源删除、写入失败和提交失败。记录结果是否真正提交，正文和完整工具轨迹继续留在各自的业务存储中。                             |

### 事件、原因与终态

- 事件名使用稳定的小写标识，如 `translation.stream_rejected`；遵循现有 `^[a-z][a-z0-9_.-]{0,79}$` 约定，不在事件名中插入文档 ID、路径或动态错误文案。
- 每个长操作记录开始和一个业务终态，并记录 `durationMs`；终态明确区分成功、失败和取消，需要重启恢复的任务另行表达暂停或中断。同层终态由一个位置负责，避免多层 catch 为同一次失败重复收尾。进程崩溃可能只留下开始或阶段记录，此时结论是终态未知，不能补造成功或失败。
- `errorCode` 表达稳定错误大类，如 `protocol`、`timeout`、`save`；必要时用受控 `reasonCode` 和 `phase` 细分，如 `unsupported_status`、`config_field_type_mismatch`、`unknown_citation_source`、`corpus_revision_changed`。用户提示仍可保持简洁，诊断字段应能区分不同触发点，不能只剩 `Error` 或一条通用“未完成”。
- 日志级别按事件所描述的结果选择：正常阶段、成功、用户主动取消为 `info`；因异常决定继续有限重试或降级的决策事件为 `warn`；单次尝试或业务操作的失败终态为 `error`，包括导致该层失败的协议校验或保存错误。失败尝试后来重试成功时，业务最终事件为 `info`。预期的空文字页或无需处理项记录为正常结果，不作为故障。
- 区分 HTTP 响应建立、Provider 完成、内容校验通过和业务保存成功。HTTP 200、已有文字或模型返回成功都不能替代保存终态；用明确阶段说明耗时的起止，API client 收到响应头的耗时不能当作完整 SSE 耗时。

例如，译文快照因未知状态值而被拒绝时，应能留下类似下面的安全校验摘要。这是待按规范接入的事件示例，不表示当前已自动生成：

```json
{
  "event": "translation.stream_rejected",
  "level": "error",
  "requestId": "example-request-id",
  "phase": "snapshot_validation",
  "errorCode": "protocol",
  "reasonCode": "unsupported_status",
  "field": "status",
  "actualState": "unrecognized"
}
```

`actualState: "unrecognized"` 表示收到的未知状态值已归一化，不保存原始字符串。合法的 `idle` 表示尚未请求翻译的段落，必须正常接受，不触发该拒绝事件。

它能指向前后端状态约定；仅记录“译文事件格式无效”无法区分状态不兼容、字段缺失和 JSON 解码失败。`field` 应来自受控 schema；用户定义的动态键名统一归一化。编号、数量、布尔值和修订标识按诊断需要记录，配置仅记录变更标识或是否匹配，不单独散列或记录凭据。

### 隐私、完整性与验证

沿用上文的采集与导出边界。上述明确例外仅适用于授权失败响应正文。原始异常消息、CLI 配置、工具参数/结果、模型输出和文档内容不能作为通用诊断附件；用白名单原因、类型和计数替代。需要指纹时采用现有受限实现，并说明它只用于比对，不能作为内容或根因证明。可能产生大量重复事件的高频路径应聚合或限频，同时保留首次原因、累计次数及最终结果；低频有限重试可逐次记录。日志写入失败不得影响阅读、保存、流式完成和取消语义，也不得递归上报日志失败。

提交前只检查本次适用项，复用已有验证覆盖；无需为每个功能新增一套日志专项测试：

- [ ] 仅改业务逻辑且已有日志足够：执行相关业务验证即可，无需新增埋点或诊断测试。
- [ ] 新增或修改关键业务事件：通过相关回归测试或最小复现验证受影响的正常路径和关键失败/取消路径，确认必要的阶段、原因及关联能区分故障、说明结果是否保存。复用已有测试，必要时补充稳定字段断言，不快照整份动态日志。
- [ ] 修改日志传输、字段白名单、脱敏、落盘或导出：针对受影响边界运行或补充诊断回归，验证相应的字段/长度限制、写入失败、故障时导出或缺失报告。涉及采集或脱敏规则变化时，使用可识别的正文/凭据标记验证落盘及导出均不泄漏。
- [ ] 涉及诊断变更时，在变更说明中交代埋点、验证结果及仍需样本或复现的限制；纯文档修改只需内容、链接与差异检查。

排查未找到事件的情况时，先核对实例、版本、会话、时间范围和 `manifest.json` 的缺失报告，不据此断言操作未执行。

## 故障时导出

- React 渲染错误的备用界面保留「导出全部日志」按钮。
- 服务异常退出、渲染进程崩溃或启动失败时，原生提示提供「导出诊断包」，可导出后退出。
- 原生帮助菜单与 Electron 导出逻辑独立于 React 和 Go 服务；桌面导出不调用服务，也不打开书库数据库。
- 桌面主进程完全崩溃时，重新启动后可导出此前已经写入磁盘的日志。磁盘不可写时只保留有限内存尾部，并在清单报告丢失写入。
- 浏览器开发模式通过认证的 `POST /api/diagnostics/events` 记录前端事件，通过 `GET /api/diagnostics/export` 下载服务能访问的日志；浏览器没有桌面进程，服务停止后需要恢复服务才能读取磁盘日志。

无法读取或在导出过程中消失的日志会在清单中注明。桌面包存在缺失或写入失败时显示提示。文件写入失败不应阻止阅读、保存或已有 API 返回；取消系统保存对话框不生成诊断包。

日志能缩小问题范围，但依赖特定文件内容的解析/渲染问题可能仍需要用户另行提供样本。

## 手动验收

1. 在独立开发书库中启动桌面版，导入样本并打开、切换主题；从设置导出，检查 ZIP 含正常事件和运行环境，且没有文档或数据库。
2. 退出并重启，再导出，检查两次会话均在日志中。
3. 让开发环境服务异常停止，使用原生故障提示导出；确认不需要服务恢复。
4. 使用开发者工具触发未捕获异常，检查前端异常日志；React 错误备用界面和渲染进程崩溃路径由回归测试覆盖，人工检查原生帮助菜单仍可导出。
5. 取消保存，检查没有残留目标 ZIP；保存到不可写位置时应提示失败，可重新选择位置。

自动测试覆盖脱敏、跨会话/级别导出、旧翻译诊断、ZIP CRC、轮转和过期清理、符号链接边界、IPC frame 校验、离线桌面导出、React 错误界面以及 HTTP ResponseController Flush 兼容。全项目检查仍要求 `pnpm typecheck`、`pnpm test`、`pnpm build`。视觉验收采用人工检查。

## 书库工具诊断

- `chat.library_tool.start` 和 `chat.library_tool.finish` 使用同一个 `taskId`，同时记录 `requestId`、`runId` 和工具名。终态有阶段、原因码和耗时。参数校验、工具未授权、数据读取失败、部分结果、超时和主动取消可以区分。
- `chat.library_import.file.start` 和 `chat.library_import.file.finish` 还带批内文件序号、格式和目标书库。失败原因可以定位到打开源文件、暂存、格式校验、写入原件、数据库事务和处理任务入队。批次终态汇总已导入、已存在、失败和取消数。
- 联网导入使用同一组书库工具事件，工具名为 `library_import_paper`，失败阶段区分工具参数校验、在线解析或下载、暂存和入库。诊断不记录论文链接、DOI 或标题。
- 筛选和正文工具记录受控范围、分页、结果数或是否有译文。搜索会报告因未解析或读取失败而未完整检索的文档数。聊天执行记录显示简短结果和失败提示，诊断事件仅保存受控字段，不采集原始路径、标题、搜索词、筛选文本、正文、工具结果或底层错误文本。

## Pi 模型失败诊断

「设置 → 诊断 → 本地日志 → 保存翻译失败详情」默认关闭。开启后，每次失败的翻译尝试会在书库的 `cache/<文档 ID>/translation-debug/` 留下本机专用的 JSON 文件，即使补译成功也能查看首次失败。每份文档保留最近 10 个文件。文件含本批原文、模型返回的文字（最多 4 MiB，截断时 `truncated` 为 `true`）和失败原因。它们不随诊断包导出。关闭开关停止写入，已有文件可在本机手动删除。请勿公开分享含有敏感原文或译文的文件。

PDF 校验详情 `checks` 按输出块编号列出首个阻止保存的问题。`line`、`sentence` 和 `part` 从 1 开始，`offsetUTF16` 是在对应原文块内从 0 开始的 UTF-16 偏移。执行相似度计算时，`matched / compared` 表示顺序匹配比例。长度、数字、单位、公式、引用和合并边界检查可独立拒绝结果，不一定有相似度数值。

`generation.start.operation` 区分 `translation`、`chat` 和其他生成。按 `requestId` 关联同一翻译批次的重试，按 `attemptId` 对照 `generation.finish` 和 `pi.worker.failed`，`requestCount` 是该 worker 内的请求数，不等于失败段数。`protocol` 标识模型协议。未知事件保留原有 `providerEvent=unrecognized` 语义，另记首个 `unknownSseEvent` 和 `unknownJsonType`，只允许协议词组成的有限长度名称；其他值仍为 `unrecognized`。`unknownEventCount` 分别累计两种字段，最多 10000。正常完成但含扩展事件时查看 `pi.worker.unknown_event`；直连协议查看 `api.finish`。

`content_policy` 表示有明确内容过滤证据；`refusal` 仅表示模型拒绝，不推断具体原因。`incomplete_response` 表示未取得完整结果，包括 Responses 在处理中提前结束。HTTP 200、未知事件名或 `in_progress` 均不足以判断安全拒绝。常规翻译失败日志不保存原始模型输出。开启本地详情前的历史回复无法恢复。

`pi.worker.failed` 记录一次 Pi 生成 worker 的失败或取消，覆盖聊天和非聊天生成；登录、模型目录和额度继续使用各自已有事件。它通过 `attemptId` 关联 `generation.start / finish`，通过 `runId` 关联 worker，并保留可用的 HTTP `requestId`。后台聊天及继续请求只传递起源请求 ID，仍独立于 HTTP 连接取消。

事件包含失败阶段 `phase`、细分原因 `reasonCode`、Pi 停止原因 `stopReason`、提供方停止原因 `providerStopReason`、最后收到的协议事件 `providerEvent`、提供方状态 `providerStatus`、白名单提供方错误码 `providerErrorCode`、上游 HTTP 状态、受限网络错误码、模型请求次数、是否已有可见文字或思考，以及 worker 报告的可续接状态。不逐片段写日志；HTTP 200、部分输出和可续接均不表示回答已完成或保存成功。

例如，HTTP 错误为 `http_error`；发起请求失败为 `fetch_failed`；流内失败为 `provider_error`；输出达到限制为 `output_limit`；明确内容过滤为 `content_policy`；Responses 完成状态不合法为 `invalid_completion_status`；空回答为 `empty_answer`；进度保存失败为 `checkpoint_failed`。进程异常退出、无效 worker 事件及缺失完成结果也有各自原因。请求次数包括 Pi 的重试和工具后续请求，阶段和上游状态对应最后一次模型请求，`partialOutput` 覆盖整个运行。

Worker 只提取固定枚举和计数，Go 接收端再次白名单校验；未知值归为 `unrecognized`，缺失值为 `none` 或 0。原始错误文案、错误栈、任意模型名、地址、工具参数和正文均不进入该事件。旧 worker 没有诊断字段时仍记录通用原因及 Go 侧观察到的部分输出。这些字段用于缩小故障范围：SDK 未暴露的底层原因仍可能需要上游日志，不能仅凭 `provider_error` 判定断网或某种具体服务故障；旧诊断包中已经丢失的信息无法补回。

`paper.title.ai` 记录 AI 标题识别结果，也记录同一次识别生成的译名保存失败。`paper.title_backfill.finish` 记录诊断页手动补译的结果与计数，按 `requestId` 关联模型调用；均不记录原标题或译名。

## API 适配诊断

常用 prompt 存在书库数据库的 `preferences:chat-prompts`，不随桌面服务端口变化。前端 `chat.prompts.load_failed` 区分服务端读取失败、服务端数据格式无效、旧浏览器存储读取失败、旧 JSON 解析失败及旧数据格式无效；失败时保留原始数据，不开放空列表写回。`chat.prompts.save_failed` 区分内容校验失败与服务端写入失败。旧配置仅在数据库写入成功后清理，清理失败记录 `chat.prompts.migration_cleanup_failed`，数据库中的已保存列表（包括空列表）始终优先。事件仅含受控原因，不记录描述、提示词、原始异常或存储正文。

API 厂商规则、实际强度映射、上游错误分类和请求关联字段见 [API 厂商适配与错误诊断](api-provider-compatibility.md)。新增 API 错误事件只记录安全的结构化证据，不保存厂商可能回显正文的原始错误 message。

## PDF 本地解析诊断

`pdf.parse.start / spawned / stage / finish` 使用 `runId` 和 `documentId` 关联一次解析，并记录 `ortProvider`（`auto` 优先启用内置 ONNX WebGPU 后端，或降级为 `cpu`）。记录原生 Canvas、ONNX Runtime、PDFium（`pdfium_load`）加载、PDF.js 加载、输出目录准备、模型校验、推理会话创建（`session_create`）、PDF 读取与打开（PDF.js 为 `pdf_open`，PDFium 为 `pdfium_open`）、逐页渲染/推理/文本提取、附件与清单写入等阶段。页面由 PDFium 渲染；`pdfium_open` 失败表示 PDF.js 能打开而 PDFium 打不开此文件。`stage` 是正在执行的阶段；后续阶段出现表示前一阶段已返回。失败时记录白名单异常类型和系统错误码、异常指纹，最终事件记录退出码、耗时、取消状态，以及标准错误的字节数、有限尾部指纹和截断标记。

不保存原始异常消息、调用栈或子进程标准错误正文，它们可能含 PDF 正文、文件名和用户路径。即使原生进程直接崩溃，Go 仍记录最后收到的阶段和退出码；尚未进入 JavaScript 时，最后阶段为 `bootstrap`。`exitCode=-1` 表示没有正常退出码（例如未启动或被信号终止）；被信号终止时 `signal` 记录信号名称（如 `segmentation fault`、`trace/breakpoint trap`、`killed`），否则为空。Windows 上崩溃体现在 `exitCodeHex`。`timeout` 表示解析子进程达到时间上限。本地解析失败时，`processing.finish` 的 `errorCode` 为 `local_parse`，不归入 `upstream`。

解析子进程在 `page_render` 阶段崩溃（被信号终止，或 Windows 上以异常码退出）时，服务端跳过该页的渲染重新解析整个范围，每份文档最多跳过 3 页。每次运行各有一组 `pdf.parse.start / finish`：`start` 的 `skipRenderPages` 列出本次跳过的页，`finish` 的 `page` 是最后阶段所在页。被跳过的页只保留文字，不生成版面块，清单的 `warnings` 中有对应说明。

在 `ortProvider=auto` 下，若解析或扫描抽查子进程在 `session_create`、`page_inference` 或 `page_ocr`（仅 PaddleOCR）阶段异常退出或崩溃，或在这些阶段卡住超时（模型加载 60 秒、首页推理 60 秒、之后每页推理 30 秒、PaddleOCR 文字识别 120 秒；系统文字识别不使用 GPU，不计时也不视为 GPU 故障；只约束 GPU，CPU 不设阶段上限），服务端结束该子进程，记录一条 `warn` 级别的 `pdf.parse.gpu_fallback`（`reason` 为 `crash` 或 `timeout`，含阶段、页码；崩溃时另含退出码与信号），并立即用 `NEOREAD_ORT_EP=cpu` 重试本次任务。子进程创建 WebGPU 会话抛错后会在进程内改用 CPU 并输出 `gpu_fallback` 事件，服务端同样记录 `pdf.parse.gpu_fallback`（`reason=session_error`）。上述任一情况下任务最终在 CPU 上成功时，记录 `pdf.parse.gpu_disabled`，关闭设置中的「GPU 加速」（`settings` 表 `layout.gpu=off`），并留下待确认通知（`layout.gpu_notice=1`），界面据此提示一次；保存失败记录 `pdf.parse.gpu_disable_failed`。CPU 也失败时不改设置，下次任务仍先用 GPU。用户在设置中手动开关时记录 `pdf.parse.gpu_preference`。Linux 版始终使用 CPU，`/api/gpu` 返回 `reason=platform`，设置中不显示该开关。

Windows 上只有检测到独立显卡时才使用 WebGPU：服务端用 DXGI 列出适配器，对每个硬件适配器创建 D3D12 设备并读取 `D3D12_FEATURE_DATA_ARCHITECTURE.UMA`，`UMA=false`（自有显存）才算独显。只有核显、只有软件适配器（WARP，`Microsoft Basic Render Driver`），或检测失败时，服务端首次解析前记录一条 `info` 级别的 `pdf.parse.no_discrete_gpu`（`adapters` 为全部适配器名称），本次服务生命周期内直接使用 `NEOREAD_ORT_EP=cpu`。核显上 WebGPU 版面推理曾长时间无响应（issue #419），WARP 则用 CPU 模拟 GPU，均不如 CPU 后端可靠。

`ocr.scan.detected` 表示发现扫描正文，不表示文字识别已经完成。旧缓存的只读抽查记录 `ocr.scan_probe.start / finish`；实际识别进入 `pdf.parse.stage` 的 `page_ocr`。长 PDF 正常推进不会因为总时长超过 30 分钟而中断；超时针对后台 worker 无进展。`ocr.download.start / finish` 通过 `taskId` 对照用户主动下载模型的结果，记录模型版本、字节数、受控失败原因，不含 PDF 内容或 OCR 文本。

用户安装包含此改动的版本后，对同一 PDF 点击重试，等待成功或失败再导出诊断包即可。无需开启调试模式或提供书库数据库。新增日志用于定位故障，不代表已修复原有解析问题。

### 原生初始化崩溃的补充证据

阶段事件同步写入子进程管道，避免原生代码突然退出时丢失缓冲区内的最后阶段。每个阶段记录 Node/Electron 版本、进程 RSS、JS 堆与外部内存、系统可用及总内存；`session_create` 额外记录 ONNX Runtime 版本。系统可用内存是采样值，不能单独证明或排除内存不足。

开启 ONNX 初始化详细输出后，Go 在内存中按固定特征提取 `nativeDiagnostics`：线程池创建、会话初始化、WebGPU 或 CPU 执行后端启用与算子图划分、图优化、张量初始化、初始化完成，以及 Crashpad 未连接、分配失败、Node 致命错误等。只导出固定分类码，不保存原始行；未知消息仍仅保留字节数与尾部指纹。分类跨管道分片且保留早期特征，内存使用有上限。分类码表示观察到的消息，不能替代原生崩溃栈或作为单独的根因证明。会话初始化完成后，ONNX 的 info / verbose 行（WebGPU 下每个算子一行，每页上千行）不再分类，也不进入 `nativeTrace`；ONNX 警告、错误以及 Node / Electron 的失败消息照常分类。

最终事件的 `nativeTrace` 额外保留最近 32 个白名单原生源码文件名与行号（例如 `inference_session.cc:534`），不含本机路径和原始消息。它用于对照原生库源码缩小初始化内部的失败范围。

最终事件增加 `exitCodeHex`。Windows 的 `0xFFFF7003` 对应 Crashpad 未连接到崩溃处理程序，不能据此判断最初的异常原因。本次补充不会恢复旧诊断包中已丢弃的 stderr，也不保证所有原生崩溃均可仅凭日志确诊。

## Pi worker 管道通信

`pi.worker.start` 记录本次操作的 `runId`、操作类别、进程号及是否复用常驻 worker。常驻进程单独记录 `pi.resident.ready`、`pi.resident.exit` 和启动失败，便于区分单轮模型错误与进程退出。`pi.worker.send` 对发送给 worker 的 `start`、`toolResult`、`checkpointAck` 等消息记录 `phase=start/finish`、耗时和安全 `errorCode`，不记录提示词、令牌、工具参数或结果正文。某次发送只有开始而没有结束时，可定位到宿主向 worker 写入管道的等待；仍需结合 worker 进程、工具活动和模型终态区分后续等待位置。

宿主独立持续读取 worker 的 stdout，再按原顺序处理事件。这样在回传 PDF 图片等大工具结果时，worker 同时发送的检查点仍能被接收，避免 Windows 双向管道背压互相等待。常驻进程按尝试 ID 分发回包；一次性进程 还须读到 stdout EOF 并确认进程正常退出。共享进程取消仅中断指定尝试；不兼容握手记录 `pi.rpc.incompatible`，缓存失效重建记录 `pi.rpc.history_miss`，审批结果记录 `pi.approval.finish`。Provider 完成及本地保存后才确认回答完成。

## Work 诊断

「默认权限」和「完全权限」使用相同的原生 Work 工具。完全权限或项目扩展未确认、目录不一致时记录 `chat.session.trust_required`，只记录会话、请求和所选权限，不记目录。

`chat.session.mode_changed`、`chat.session.work_permission_changed` 记录会话切换 Work 与权限档位；`chat.workspace.default_failed / picker_failed` 记录默认工作区与目录选择失败。运行前的失败记录为 `chat.workspace.setup_failed`，`errorCode` 为 `create_config_directory`、`invalid_permission`、`open_workspace` 或 `tools_unsupported`，不记录工作区路径和系统错误文案。

默认和完全权限的 Work 使用按会话常驻的独立 worker。`pi.work.ready / not_ready / exit` 可通过进程号与 `pi.worker.start` 关联，区分首次启动、单轮失败和进程关闭。Windows 无法绑定进程组时记录 `pi.worker.process_group_failed` 并拒绝启动。MCP 服务器发送的日志在会话进程退出时收集；连接问题的界面通知仍实时写入 stderr。

桌面退出时先关闭服务的标准输入，再等待后端清理 Work 和其他运行中的任务。优雅关闭失败时记录 `server.stop_failed`，再请求结束后端进程。

Pi、扩展和 MCP 服务器只以文本报告问题，因此 worker 的 stderr 与 MCP 服务器发来的日志按原文收集，作为上文“原始异常不进入诊断”的例外。每行记为一条 `pi.worker.log`：`pid`（与 `pi.worker.start` 关联运行）、`stream`（`stderr` 或 `mcp`）、`line` 和 `truncated`。单行超过 16 KiB 截断，每个进程最多保留 2000 行，超出的行数记为 `pi.worker.log_dropped`。`line` 只替换已配置的 API Key 等密钥，不做路径、URL 或凭据格式的通用脱敏，可能包含本机路径、命令输出、扩展或 MCP 返回的内容；Node 自身的运行时警告也会出现在这里。

Work worker 会把以下信息写入 stderr：扩展加载失败（`[pi extension] load failed`，含路径和错误）、扩展钩子抛错（`[pi extension] <钩子> failed`，含路径和堆栈），以及 Pi 扩展的界面通知（`[pi info|warning|error]`）。MCP 服务器连接失败、需要登录等状态通过界面通知报告；其余界面调用仍按无界面处理，选择和确认不会等待用户。

每次 Work 运行结束记录一条 `chat.work.finish`，带 `runId`、`sessionId`、权限档位、结局（`completed` 或错误类别）、耗时，以及 Pi 工具和 NeoRead 宿主工具调用数、完成/失败/取消/未结束数和被拒绝的工具调用数（同时计入失败数）。工具参数、输出和文件内容只保存在对话记录中。

## 联网搜索配置与权限

`web.search.config_saved / config_rejected` 记录保存结果、搜索服务类型和是否配置密钥；`web.search.permissions` 记录一次提问请求的提供方、请求的联网状态及设置核验后的授权结果，均带 `requestId`。不采集搜索服务地址、任何 Key、搜索词、网页内容或问题正文。

## PDF 显示渲染

译文 PDF 导出记录 `pdf.translation_export.start / stage / failed / cancelled / download_requested / print_dialog_closed`，用 `requestId` 关联一次导出。阶段为读取 Markdown、排版、生成 PDF、请求下载，不记录文件名、正文或异常原文。桌面端 `download_requested` 表示已请求下载，不代表已经完成磁盘写入；网页端 `print_dialog_closed` 只表示打印窗口关闭，不代表用户保存了 PDF。取消会销毁桌面端的临时打印窗口；临时窗口禁用脚本、应用 preload 和外部资源请求，并在失败或超时后清理。失败终态使用固定 `errorCode` 和 `reasonCode` 分类：快照读取、模块加载、排版、保存、下载及未知异常。取消使用 `reasonCode=user_cancelled`，保持 info 级别。

`pdf.render.failed` 记录阅读实例首次页面或局部高清渲染失败，`detail` 只包含固定的 `pipeline=object-colors/original` 和 `layer=page/detail`。不记录原始异常、文档文本或路径。每个实例最多一次，避免持续失败造成日志洪泛。对象级配色、画布替换与人工验收范围见 [PDF 对象级配色](pdf-object-colors.md)。

### 通用文档导出

`document.export.start / download_requested / print_dialog_closed / failed / cancelled` 覆盖导出弹窗的原文、译文和批注流程，以 `requestId` 关联，仅记录目标类别、格式和耗时。`markdown.pdf_export.*` 覆盖独立 Markdown 文档生成 PDF 的步骤。不记录文件名、正文或异常原文。打印窗口关闭只表示用户结束打印操作，不表示已保存文件。
