# 阅读聊天中的联网搜索

在「设置 → Agent → 联网搜索」配置，聊天输入框不再提供单轮开关。设置持久保存在本机书库的 AI 连接配置中，切换文档、切换会话和重启应用后保持。

**升级后统一启用自动搜索，包括旧版选择过「关闭」的用户。** 已配置的 DeepSeek、Keenable 不再优先使用，原密钥只供最后备用。若不希望搜索词或网页地址发往公共服务，请在升级后重新选择「关闭」；该选择在重启后仍有效。历史问题不会因此新增联网授权。

- 搜索依次尝试 [Parallel](https://docs.parallel.ai/integrations/mcp/quickstart)、Exa、Firecrawl、Keenable、DuckDuckGo。遇到限流、超时、格式错误或没有有效结果时才切换，取得可用结果后立即停止。一次最多提供 5 个候选。
- 网页读取先向 Parallel 请求正文，未取到时改用 Keenable 公开接口。搜索摘要不算已读正文。
- 公共服务只收到必要搜索词（最多前 128 个字符）或目标网址，不携带模型或搜索密钥。扩展选项只传给备用 API。
- 只有公共服务均未取得有效结果时，才使用已选且有密钥的 DeepSeek 或 Keenable，可能产生费用。没有密钥时仍可自动搜索，不重复请求 Keenable 公开接口。
- 没有保存过联网设置时，后台自动化和论文发表来源补全不会因升级而自动联网。保存联网设置后，这些任务按已保存的选择执行。

选择 DeepSeek 即保存服务类型，再填写独立的搜索地址和 Key，地址与 Key 在失焦或回车时自动保存。默认地址为 `https://api.deepseek.com`，也可以使用采用相同协议的兼容服务。

选择 Keenable 即可使用，无需 Key。地址固定为 `https://api.keenable.ai`，不显示地址输入框；可选填写 Key 以提高限额（未填写时每个 IP 每秒 10 次、每小时 1000 次）。切换搜索服务时已保存的 Key 不会带到另一个地址。

配置对后续问题生效。重新生成保留原问题的联网权限，并受当前设置约束。启用联网后，如需搜索原先未获联网授权的问题，应重新发送。

## 支持范围

各 Pi 模型连接共用同一搜索设置。使用自定义 API 模型时，联网工具需要通过工具调用检测。DeepSeek 备用请求在根地址追加 `/v1/tools/search` 或 `/v1/tools/fetch`，已以 `/v1` 结尾的地址追加 `/tools/search` 或 `/tools/fetch`。Keenable 公开接口使用 `POST /v1/search/public` 和 `GET /v1/fetch/public`；仅在最后使用密钥备用时才调用 `/v1/search` 和 `/v1/fetch` 并发送 `X-API-Key`。两者均带 `X-Keenable-Title: NeoRead`。

切换搜索服务不会切换回答问题的聊天模型。自动模式下，不支持工具调用的模型仍可进行普通对话，但不能使用网页工具。

Keenable 参考：[API 文档](https://docs.keenable.ai)。

DeepSeek 参考：[Search & Fetch 指南](https://api-docs.deepseek.com/zh-cn/guides/search/)、[Search](https://api-docs.deepseek.com/zh-cn/api/search/)、[Fetch](https://api-docs.deepseek.com/zh-cn/api/fetch/)。这两项是独立工具 API，未向 Chat Completions 请求添加未经支持的 `enable_search` 参数。

DeepSeek Fetch 明确返回内容不存在（或 Keenable Fetch 返回 404 `page_not_found`）时，执行记录显示“此网址无法读取”，不会加入已读来源。临时服务或响应格式失败显示“暂未取得结果”；模型可使用已有资料或其他来源继续，不能声称已读取失败的网页。认证、余额及权限错误继续显示可操作提示。

直接搜索服务只对明确的临时 HTTP 状态（408、429、500、502、503、504）最多尝试三次，默认等待 1 秒和 2 秒，并遵守更长的 `Retry-After`。所有尝试共用两分钟工具时限。网络异常、读取失败及格式错误不向原服务重放；取消后不再切换。诊断事件 `web.tool.retry`、`web.tool.candidate_skipped` 和 `web.tool.deferred` 记录服务名及状态或原因，不记录密钥、查询词或上游正文。

## 搜索选项

工作台、阅读聊天和 `npm run agent:run -- --web-search` 使用同一套工具。DeepSeek `web_search` 只需 `query`，默认请求 10 条。可以指定 `count`（1–50 的整数）、`ori_question`（原问题，省略或 null 不发送）、`localization`（用户明确指定的 IPv4 或 IPv6）和 `need_content`（是否请求正文，默认 false）。查询和非空原问题各限 1–10,000 个 Unicode 字符，不能全是空白。不会自动补充原问题、文档、历史或 IP。兼容服务能否支持全部选项取决于实际部署；Keenable 仍只接收查询，最多 128 字，请求 5 条。

可以把限定站点、排除站点、短语、排除词、语言和日期组合在一个查询里，例如 `"原始资料" site:a.org OR site:b.org -site:c.org -广告 -"新闻稿" lang:zh,en after:2025 before:2026-06-01`。先查候选，再用 `web_fetch` 核实重要内容；证据不足时换词或换来源。

`web_fetch` 的网址最长为 8,192 个 Unicode 字符。参数编码允许 JSON 外层字段和转义占用额外字节，工具桥接按工具处理参数，避免通用限制提前拒绝合法长链接。

## 执行记录与来源

聊天回答上方提供可展开的执行记录。搜索词、网页 URL、工具名和中途进度来自实际工具事件；按调用 ID 更新为执行中、完成、失败或取消，正文到达后仍可展开查看。Go 文档工具补充实际读取的章节、页码或关键词。

Pi 的工具桥接调用经 Go 转为 `tool` SSE 事件。工具状态和进度以受控字段展示。

搜索响应最多接收 16 MiB。模型每次最多收到 64 KiB 的搜索结果，保留服务排序，优先完整链接、标题、站点、日期和可用的相关度、权威度，再分配摘要和明确请求的正文摘录。`truncated` 标明裁剪，`omitted` 表示省略的条数；网页资料不可信，搜索不等于已读。无匹配与参数、权限、余额、限流、服务不可用、超时和回包无效会分别提示。

成功回答仍保存按 URL 去重的来源、获取时间、搜索摘要和另行读取的网页正文。搜索摘录不会覆盖已读正文。200 次网页调用预算只提醒，不停用工具。

文档引用按已读证据校验 `[S1]`，外部来源使用 Markdown 链接。模型输出中无法解析的旧网页引用标记显示“网页引用未解析，见执行记录”。

## 请求边界

联网授权受保存的搜索设置控制，并保存在用户问题的 `webSearch` 字段中。请求省略此字段时采用当前设置；显式 false 可关闭本轮；显式 true 不能越过设置中已关闭的权限。不接受文档内容或模型输出修改权限。关闭时停止注册 Pi 网页工具，已保存的网页资料仍可查看。

Fetch 请求在本机检查协议、凭据、localhost、内网和链路本地 IP，包括 DNS 解析结果；实际网页抓取由搜索服务执行，远端抓取和跳转策略仍由其安全策略负责。不跟随搜索接口的 HTTP 重定向。搜索服务要求 HTTPS，本机兼容服务可使用 HTTP。更改服务地址时必须重新填写 Key；同一地址留空才可保留原 Key。移除 DeepSeek 密钥后恢复自动搜索；移除 Keenable 的可选 Key 后改用无 Key 接口。配置返回值仅含 hasKey，不回传 Key。错误展示不包含原始上游响应体。

## 验证与人工检查

自动化覆盖配置保存、旧配置读取、密钥隔离、DeepSeek 与 Keenable 请求协议（含重试和 404 不可用结果）、权限关闭、来源快照保存、预算提醒、重定向、取消和限流。Pi worker 使用本地模型响应替身。

开发预览：启动 Web 开发服务，打开 `/__web-search`。这是合成示例；可切换明暗、执行状态并调整面板宽度，检查展开/收起、链接、长文本换行和减少动态效果。同时展示联网设置表单（只保存当前预览内的合成状态，不会修改实际配置）。项目不使用浏览器自动化进行视觉验收。

实际使用时，在设置页启用独立 DeepSeek 搜索 API，搜索一个公开主题、读取链接，再关闭联网发送问题。检查查询/网页步骤、成功与失败、取消、重新打开聊天、引用原文与网页的区别。真实服务可用性和原生桌面视觉效果需单独验收；受控测试不代表两者已经完成。

## 历史验证 · 2026-10-23

2026-10-23 在 `5115bfa` 上用真实 Codex `0.163.0-alpha.11.1` 和 DeepSeek 官方 `deepseek-flash` 完成了搜索、读取公开文档、保存与重新打开，以及执行中取消测试。两边的取消回合均保存为 cancelled，没有助手答案或 done 事件。真实 SSE 数据另外经过 `ChatSession` 和 `ToolActivities` DOM 回放，验证步骤更新、取消标签、来源链接和保存后的状态核对；这不替代原生桌面的像素与交互人工验收。

当时的单轮记录：

| 后端     | 搜索与读取回合                               | 保存步骤/来源                                    | 执行中取消                     |
| -------- | -------------------------------------------- | ------------------------------------------------ | ------------------------------ |
| Codex    | 约 32.1 秒，返回两个正确 endpoint 和网页链接 | 2 步 / 12 个搜索来源；原生协议未提供完整正文快照 | cancelled，无助手答案、无 done |
| DeepSeek | 约 5.3 秒，返回两个正确 endpoint 和网页链接  | 2 步 / 4 个来源，包含读取的正文快照              | cancelled，无助手答案、无 done |

## 当前真实服务测试

按需运行下面的测试会调用真实模型与搜索服务。只使用合成文档及公开查询，聊天与运行状态只写入测试临时书库，另将脱敏报告写入显式指定的路径；不修改提供连接配置的原书库，也不读取 Codex/Claude 凭据文件。测试默认跳过：

```sh
cd apps/server
NEOREAD_TEST_WEB_PROVIDERS=api \
NEOREAD_TEST_DOCUMENT_API_CONFIG="<已有 NeoRead DeepSeek 连接配置文件>" \
NEOREAD_TEST_WEB_REPORT="<书库以外的报告 JSON 路径>" \
go test ./internal/neoread -run '^TestLiveWebSearchLifecycle$' -count=1 -v -timeout=15m
```

随后在仓库根目录使用同一个 `NEOREAD_TEST_WEB_REPORT` 运行 `pnpm exec vitest run apps/web/src/chat/web-search-live.test.tsx`。报告排除模型思考内容和认证数据，网页文本仅保留前 400 字节供检查，并通过 `reportTextLimitBytes` 标明报告自身的摘录限制；产品中原始保存的快照不受报告摘录影响。
