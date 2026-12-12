# API 厂商适配与错误诊断

协议实现入口为 `api_profile.go`。以下是官方文档依据，自动测试使用模拟 HTTP/SSE 响应，不代表七家真实账号均已实测。

## 地址与协议

`APIConnection.protocol` 由用户在 `openai`（Chat Completions）、`responses`（OpenAI Responses）、`anthropic`（Messages）、`gemini`（Google Gemini）中选择。老配置的空值或 `auto` 仍按地址推断，设置页显示推断结果，原样保存时不改写旧值，以免检测结果失效。

自动识别仅匹配 HTTPS 官方主机和已知 API 根路径，不根据模型名、域名子串或中转返回的模型归属切换厂商。非官方地址默认 OpenAI Chat Completions；手动选择 Responses、Anthropic Messages 或 Google Gemini 后使用对应认证和请求格式。OpenAI 官方地址的 Responses 沿用 Chat Completions 的强度档位，写入 `reasoning.effort`；Google 官方地址选择 Gemini 时使用 `/v1beta` 与 `x-goog-api-key`，按声明的档位写入 `generationConfig.thinkingConfig.thinkingLevel`。中转地址保持用户提供的根路径，不自动添加 `/v1` 或 `/v1beta`。Chat Completions、Responses 和 Gemini 都经过工具检测后启用文档工具：Responses 以扁平 `function` 定义发送工具，以 `function_call` / `function_call_output` 条目往返；Gemini 以 `functionDeclarations` 发送工具，保留轮次内的 `thoughtSignature` 并以 `functionResponse` 往返。Anthropic Messages 暂不支持 Go 直连的文档工具轮次。不支持 Azure 或 Vertex 专用认证。

自定义 API 仅采用服务端明确声明的档位或用户配置。官方域名用于选择请求地址、认证方式和协议；相同的模型 ID 在不同端点可以具有不同的能力。Anthropic Messages 目录明确声明支持手动 thinking 而没有 adaptive thinking 时，按 token 预算编码；缺少这些元数据时保留未知状态。[Anthropic Models API](https://platform.claude.com/docs/en/api/models/list)

## 新增档位来源

Go 的 `EffortSource` 定义于 `effort_source.go`。自定义 API 在此注册；账号连接在 `piProviders` 表登记，公共注册表自动装配账号来源。Pi 账号的供应商响应解析放在 `apps/agent/src/effort-sources/`，通过 `connections.ts` 的注册表关联 SDK 工厂、授权地址和目录读取器。协议编码复用现有实现。列表顺序即滑条顺序；字段缺失表示未知，空数组表示确认不可调，认证或网络错误沿现有错误通道返回。保留来源的错误，才能区分需要重试和需要手工填写的情况。

账号手填值按当前登录和模型 ID 保存，在原始能力未知时生效；来源后来给出可用档位或确认固定模式时使用探测结果。目录缓存只保存探测值。编辑后由公共层重新计算有效档位，界面和实际发送共用该结果。

## 用户选择与实际参数

问答、翻译、图片和聊天面板均从模型目录的 `effortInfo` 读取实际可用档位和默认档位。保存值以连接、任务和所选模型为键。自动模型使用空模型键，随后再解析推荐模型。服务端用同一规则生成目录和请求。固定或未知模式显示「固定／自动」。

显式模型设置优先。ChatGPT 和 Kimi 使用登录账号返回的档位；Claude 根据内置 SDK 的 reasoning、forceAdaptiveThinking 和 thinkingLevelMap 获取预算模式或具名档位，重复的原生值合并。中转可通过 `effort.supported_levels` 声明有序的原生值。没有声明档位或预算能力的端点使用模型自身设置，也可以手动配置。旧 Claude 的预算档分别对应 1024、4096、8192、16384 个 token。保留仍可用的选择。初次使用或原选择失效时，默认使用可用列表的中间档，偶数档取中间偏低的一项。空列表由模型自行处理。

手动添加模型 ID 后，先读取列表元数据。列表缺少档位时，查询当前端点的 `GET /models/{id}`，沿用连接认证，按连接与模型缓存结果。Anthropic 连接可以读取 `capabilities.effort` 中每个档位的支持标记。无可用档位信息时，设置页按从低到高编号，每行填写一个实际请求值。行末的加号在下方插入一行，删除后自动重新编号。留空时由模型自行处理。

Kimi Code 订阅连接用当前登录凭据请求 `GET https://api.kimi.com/coding/v1/models`，按 `data[].reasoning.effort.valid` 的顺序显示档位。未返回档位字段时状态为 unknown，可以在对应的账号连接配置页点击「填写档位」；明确返回空列表或声明不支持思考时状态为 fixed。当前 Kimi 连接使用 Chat Completions，会跳过目录里明确指定 Anthropic 或 Responses 路由的模型。Claude 订阅连接沿用 Pi SDK 目录；通过 Claude Console API Key 配置的自定义连接可读取 Anthropic Models API。[Kimi 官方目录实现](https://github.com/MoonshotAI/kimi-code/blob/main/packages/oauth/src/managed-kimi-code.ts) · [Anthropic 认证说明](https://code.claude.com/docs/en/legal-and-compliance)

ChatGPT Work/Codex 的 Ultra 受到产品、模型和账号权限影响。NeoRead 的账号连接使用 Responses 协议，仅展示该连接可发送的档位。自定义端点显式声明 `ultra` 或其他传输值时，选择器可直接使用。Claude 的 adaptive thinking 由协议编码器设置，滑条显示该模型的 effort 或预算选项。[OpenAI 产品档位](https://help.openai.com/en/articles/20001275-chatgpt-work-and-codex) · [Responses 推理参数](https://developers.openai.com/api/docs/guides/reasoning) · [Claude effort](https://platform.claude.com/docs/en/build-with-claude/effort)

协议构造器仅发送允许的字段：Messages 不带 n、stream_options 或 reasoning_effort；Chat Completions 不带 output_config；不混发 Gemini 的两种思考配置；不主动发送会与思考模式冲突的 temperature/top_p。协议或规则版本变化会使旧能力检测失效。

检测使用同一参数构造器和已保存强度。成功代表请求被接受并完成，不代表端点实际应用了档位。不会根据回答长度、耗时或一次 token 数认定强度生效。

## 错误与日志

错误按 HTTP 状态、厂商业务码、通用结构化 code/type/status 分类；具体 code 优先于宽泛 type，数值业务码只在对应厂商解释。文案不作为自动重试依据。未知错误保留未知原因，不一律归因于 effort。参考 [OpenAI](https://developers.openai.com/api/docs/guides/error-codes)、[Anthropic](https://platform.claude.com/docs/en/api/errors)、[Google](https://ai.google.dev/gemini-api/docs/troubleshooting)、[Kimi](https://platform.kimi.ai/docs/api/errors)、[GLM](https://docs.bigmodel.cn/cn/api/api-code)、[DeepSeek](https://api-docs.deepseek.com/quick_start/error_codes/) 的错误文档。

读取最多 64 KiB 的 HTTP 错误体；同样识别 HTTP 200 中的业务错误和 SSE 错误。任意错误正文只在解析时使用，不写入日志。已知错误码、白名单参数名、受限请求 ID、错误体长度与摘要指纹进入日志；未知 code/type 记为 unrecognized。响应可能包含用户正文，因此不保存原始 message、请求正文或回答内容。

复用现有本地日志、脱敏、轮转和导出。`api.start` / `api.response` / `api.error` / `api.finish` 记录厂商、协议、模型、用户选择档位、发送档位、规则来源与版本、阶段、耗时、是否已有输出。通过 `requestId`、`attemptId`、`apiRequestId` 关联调用；有厂商 request ID 时一并保存。HTTP/流内上游失败的用户提示带诊断编号。

不会删除 effort 后重试，也不会从 SSE 自动重试为非流式。已有备用连接的显式切换行为保留；已经输出正文时不切换、不把失败轮次保存为成功。Claude 必须收到成功 stop_reason 和 message_stop，Chat Completions 必须收到成功 finish_reason 和 [DONE]。
