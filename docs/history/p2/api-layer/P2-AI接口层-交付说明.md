# P2 · AI 接口层 · 交付说明

> 实施：子 agent（Claude Opus 5.5）｜ 副本 `D:\CCSwitch\claude\site-windows-todo-p2ai`，分支 `codex/p2-ai-layer`，基于 `f8d7f28`
> 依据：`docs/history/p2/api-layer/P2-AI接口层-任务单.md`。本文件不代表验收结论。

## 进度

- 2026-09-29 开工：读完任务单、`03-日常与AI助手-实施规划.md` P2 第 1 条；确认分支 `codex/p2-ai-layer`、HEAD `f8d7f28`，工作区只有 5 个 fixtures 换行符 `M` 和任务单本身。
- 查证完官方文档（链接见文末“依据”）：OpenAI Chat Completions、Anthropic Messages / 流式 / 结构化输出，12 家预设地址。发现 DeepSeek 推荐模型名与任务单不一致，记入“需要设计方决定”。
- 先写测试：`core/test/ai-schema.test.ts`、`ai-presets.test.ts`、`ai-contract.test.ts`（含本地假服务）。实现前运行三个文件均失败（模块不存在），符合预期。
- 实现 `core/src/ai/`（types / schema / presets / redact / sse / adapter / openai / anthropic / call / complete / probe / index）。`node --test core/test/ai-*.test.ts`：109 项全过。
- 变异抽查（改完即还原，最终 `git status` 只有新增文件）：去掉打码 → 5 项 key 测试全红；去掉“没 key 不发”检查 → 3 项红；关掉 400 降级 → 4 项红。第一次抽查发现“日志不含 key”一项在去掉打码后仍绿（该场景的日志里本来就没带服务端原话），已让降级日志带上服务端的错误说明，重测变红。
- lint 首跑新文件有 1 error（`call.ts` 展开里多余的 `?? {}`）＋3 warning（函数可提到外层），已改。
- 终跑（PowerShell）：`npm run build` 退出码 0——core **634**（基线 525，+109）全过，app＋main **22 个文件 262 项**全过，架构边界检查通过；`npm run lint` 退出码 0，**68 warning、0 error**，新文件 0 条。

## 模块结构与接口

全部在 `core/src/ai/`，只用 Node 24 自带的 `fetch` / `AbortController` / `AbortSignal.any` / `TextDecoder`，没装依赖；没改任何已有文件。

| 文件 | 作用 |
|---|---|
| `index.ts` | 对外出口：`complete`、`probe`、`PRESETS`、`providerFromPreset`、`validateJson`、`extractJson`、`DEFAULT_TIMEOUTS`、`PROBE_PNG_BASE64` 与全部类型 |
| `types.ts` | `ProviderConfig`、`ModelRef`、`Purpose`、`AiConfig`、`Capability`（`capabilities[providerId][model]`）、`CompleteRequest`、`CompleteResult`、`AiDeps` |
| `complete.ts` | `complete(config, req, deps)`：路由、not-configured / no-vision 前置检查、总截止时间、结构化的“原生 → 400/422 降级提示词 → 校验 → 带错误说明重试一次 → bad-json” |
| `probe.ts` | `probe(config, ref, deps?, opts?)`：普通 / 固定结构 / 看图 / 流式四项，`opts.timeoutMs` 是四项合计上限（默认 60 秒） |
| `call.ts` | 发一次 HTTP：拼地址和头、读普通或流式响应，把失败归成 timeout / aborted / network / http；`resolveTarget` 检查地址、key、模型名 |
| `openai.ts` / `anthropic.ts` | 两种格式的适配器（只管形状），注释里写了文档链接 |
| `adapter.ts` | 适配器接口与公用小函数 |
| `sse.ts` | SSE 分帧（处理跨网络分片） |
| `schema.ts` | JSON Schema 子集校验、`extractJson`（整段 / 代码块 / 括号配平）、OpenAI strict 前提判断 |
| `redact.ts` | 打码：已知 key 原文与 URL 编码形式、`Bearer xxx`、`x-api-key: xxx` |
| `presets.ts` | 12 家预设（名称、格式、默认地址；只有 DeepSeek 带模型名），注释里逐条写来源 |

接口要点（对任务单的补充，没改任务单写定的字段）：

- 成功结果多带一个 `providerId`（任务单要求的 `provider` 放显示名，给回答卡片用）；失败结果在 `reason: 'http'` 时带 `status`。
- `ImageInput = { mediaType: 'image/png'|'image/jpeg'|'image/gif'|'image/webp', data: base64 }`，挂在最后一条 user 消息上。
- `AiDeps = { fetch?, now?, log? }`；日志每行先打码再交出。
- `probe` 多一个可选第 4 参数 `opts = { timeoutMs?, signal? }`，用来控制总时长。
- `ProviderConfig.baseUrl` 按各自官方 SDK 的约定：openai 格式带版本前缀、后面拼 `/chat/completions`；anthropic 格式不带 `/v1`、后面拼 `/v1/messages`。这样用户可以直接照抄厂商文档里给 SDK 的 base_url。
- 超时是**整次 complete 的总时长**（含降级和重试），默认 fast 20 秒、deep 60 秒、vision 60 秒，`req.timeoutMs` 覆盖。
- 不抛异常：`onDelta` 回调、注入的 `fetch`、日志函数抛异常都接住了。

## 两种格式依据的文档（2026-09-29 查证）

**OpenAI 兼容（Chat Completions）**
- 请求、鉴权 `Authorization: Bearer`、图片 `image_url`、usage：https://developers.openai.com/api/reference/resources/chat
- 流式分片 `chat.completion.chunk`、`data: [DONE]`、`include_usage` 最后一片：https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events
- 固定结构 `response_format.json_schema`（name / schema / strict）及 strict 的前提：https://developers.openai.com/api/docs/guides/structured-outputs
- 不发 `max_tokens`：参考页标注它已弃用，改用的 `max_completion_tokens` 不少兼容服务不认。

**Anthropic（Messages API）**
- 请求 / 响应 / 图片块 / tools / tool_choice：https://platform.claude.com/docs/en/api/messages
- 地址 `https://api.anthropic.com`、`anthropic-version`、`x-api-key` 与 `Authorization: Bearer` 两种鉴权：https://platform.claude.com/docs/en/api/overview
- 流式事件：https://platform.claude.com/docs/en/build-with-claude/streaming
- 结构化输出 `output_config.format`（已 GA）：https://platform.claude.com/docs/en/build-with-claude/structured-outputs
- **固定结构选了“强制调用工具”**，理由写在 `anthropic.ts` 顶部：`output_config.format` 只支持较新的一批模型（老模型 400），要求每个 object 都写 `additionalProperties: false`，各家“Anthropic 兼容”地址大多没实现；强制工具调用适用面最大，且本层反正自己校验、不合格重试一次。代价：不是约束解码；根不是 object 的 schema 不能当工具入参，直接走提示词。
- 鉴权头用 `x-api-key`：概览页称它为 legacy fallback、仍受支持；Messages 参考页示例用它，第三方 Anthropic 兼容地址也普遍认它。

## 预设地址的查证来源

| 预设 | 地址 | 来源 |
|---|---|---|
| DeepSeek | `https://api.deepseek.com` | https://api-docs.deepseek.com/ |
| Kimi | `https://api.moonshot.cn/v1` | https://platform.kimi.com/docs/guide/start-using-kimi-api（原 platform.moonshot.cn 已跳转到这里） |
| 通义千问 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope（见下方问题 3） |
| 智谱 | `https://open.bigmodel.cn/api/paas/v4` | https://docs.bigmodel.cn/cn/guide/develop/openai/introduction |
| 豆包 | `https://ark.cn-beijing.volces.com/api/v3` | https://www.volcengine.com/docs/82379/1330626 ——**页面是脚本渲染的，抓不到正文**，地址取自对该官方页面的搜索摘要（同一摘要提到 Coding Plan 用 `/api/coding/v3`，不作预设）。建议终验时人工打开核对 |
| OpenAI | `https://api.openai.com/v1` | https://developers.openai.com/api/reference/resources/chat（`POST /chat/completions`；文档 curl 示例主机为 `https://api.openai.com/v1/…`） |
| Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | https://ai.google.dev/gemini-api/docs/openai |
| Claude | `https://api.anthropic.com` | https://platform.claude.com/docs/en/api/overview |
| OpenRouter | `https://openrouter.ai/api/v1` | https://openrouter.ai/docs/quickstart |
| 硅基流动 | `https://api.siliconflow.cn/v1` | https://docs.siliconflow.cn/cn/userguide/quickstart |
| Ollama | `http://localhost:11434/v1` | https://docs.ollama.com/api/openai-compatibility |
| LM Studio | `http://localhost:1234/v1` | https://lmstudio.ai/docs/developer/openai-compat |

地址统一去掉结尾斜杠（拼接时也会再去一次）。没有留空的预设。

## 测试清单

运行：`node --test core/test/ai-*.test.ts`（也随 `npm test` / `npm run build` 跑）。共 109 项。

- `ai-schema.test.ts`：7 种 type 的正反例、联合 type、无 type；required / additionalProperties:false / 未写时放行 / enum（字符串与非字符串）/ items 下标路径 / 嵌套路径 / 多处错误全列；extractJson 的整段、空白、带 json 标注的代码块、无标注代码块、夹在文字中、字符串里的括号、非 JSON、残缺 JSON。
- `ai-presets.test.ts`：12 家齐全、DeepSeek 第一、id 不重复、只有 Claude 是 anthropic 格式、地址形状、只有 DeepSeek 带模型名、预设不带 key、`providerFromPreset` 三种情况。
- `ai-contract.test.ts`，本机 `node:http` 假服务同时模拟两种格式：
  - OpenAI：普通回答（地址、`Bearer` 头、无 `x-api-key`、system 在最前、usage 映射）；结尾斜杠与自定义头；无 system；固定结构（json_schema、strict=true）；strict 前提不满足时 strict=false；流式（`onDelta` 顺序、拼接、最后一片 usage、`stream_options`，且有一片被故意从中间切开）；要流式却回整段；看图请求体形状；原生结构不合格 → 带错误说明重试合格；
  - OpenAI 降级：`json_schema` 返回 400 → 提示词（system 里带 schema）→ 第一次不合格、重试合格（共 3 个请求，第 3 个带上次原文和错误说明）；两次都不合格 → bad-json；已探测 structured=false 时直接走提示词；
  - Anthropic：普通回答（`/v1/messages`、`x-api-key`、`anthropic-version: 2023-06-01`、无 Authorization、max_tokens、多个 text 块拼接）；无 system；强制工具（input_schema / tool_choice / 取 tool_use.input）；根为 array 的 schema 走提示词；流式（事件解析含 ping、分片被切开、usage 两处合并）；流式 error 事件 → http；看图块形状；tools 被 400 → 降级、重试合格；两次不合格 → bad-json；
  - not-configured 7 种（总开关、无 key、空白 key、用途没选、服务商不存在、模型名空白、地址空）：注入 fetch 调用次数与假服务请求数都为 0；
  - 失败分类：超时、流式读到一半超时、默认超时值、401/500 × 两种格式（带 status）、200 但响应认不出、连接被掐断、端口无服务、signal 中途中止、signal 预先中止（0 请求）、onDelta 抛异常、注入 fetch 抛异常；
  - 路由：三种用途各走各的服务商和模型；vision 选了 vision=false 的模型 → no-vision 且 0 请求；其他用途带图同理；未探测时照常发；能力表不串到别家同名模型；
  - probe：两种格式四项全过（4 个请求、带内置 PNG）；PNG 是合法 1×1；结构化与看图被拒只记这两项；普通问答 500 时其余三项照测；不按流式回 → stream=false；结构化回了不合格 JSON → false 且不重试；全部挂住时 300ms 截止按时返回；无 key 不发请求；不看总开关和路由；checkedAt 用注入时钟；
  - key 打码：服务端回显 key（两种格式、错误说明保留）；流式 error 事件回显；底层异常信息带 key；成功 / 超时 / 降级 / 探测的日志；探测结果的 error；
  - 注入的 fetch 确实被使用。

## 没覆盖到的情况

- **没有对任何真实厂商跑过**（任务单禁止）。各家兼容地址对 `response_format.json_schema`、`stream_options`、图片的实际支持只能靠“测试一下”去探；例如 Gemini 兼容页没写 `json_schema`，Ollama / LM Studio 页也没写。
- 看图探测只认“服务端正常应答”；若某家兼容服务**静默丢掉图片**照常回答，会误判成能看图。
- 不自动重试 429 / 5xx（任务单要求失败交回调用方退回规则版；只有结构不合格那一次重试）。
- OpenAI 的 `refusal` 当成普通文字返回；Anthropic 的 thinking 块、多个 choices 不处理。
- 结构化请求**忽略 `stream`**（见 `types.ts` 注释）：结构化结果要整段校验，重试时分片会把两次输出混在一起。Anthropic 流式里的 `input_json_delta` 会攒起来解析，但不交给 `onDelta`。
- 测试文件不在 `tsc` 检查范围内（`core/tsconfig.json` 只 include `src` 与 `migrate`，与现有测试一致），只靠 Node 运行时擦类型执行。
- 响应体 200 但格式认不出，归为 `http`（带 status 200）——任务单的 reason 列表里没有更贴切的一类。

## 需要设计方决定的问题

1. **DeepSeek 推荐模型名可能已失效。** 任务单要求 `deepseek-chat`、`deepseek-reasoner`，已照做。但 DeepSeek 官方更新日志（https://api-docs.deepseek.com/updates）写明这两个旧名“将在三个月后（2026-07-24）停用”，期间分别指向 `deepseek-v4-flash` 的非思考 / 思考模式；当前模型与价格页（https://api-docs.deepseek.com/quick_start/pricing）只列 `deepseek-flash`、`deepseek-v4-pro`。今天 2026-09-29，已过停用日。可选：(a) 保持任务单原样；(b) 改成 `deepseek-flash`、`deepseek-v4-pro`；(c) DeepSeek 也留空。改动只涉及 `presets.ts` 一行和 `ai-presets.test.ts` 一处断言。
2. **本机模型（Ollama / LM Studio）不需要 key**，但按“不填 key 就完全不发请求”，用户得随便填个字符。可选：保持现状、在设置页提示；或允许 `localhost` / `127.0.0.1` 地址免 key。
3. **通义千问地址**：官方现推荐带业务空间 ID 的 `https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`，同时注明原域名 `dashscope.aliyuncs.com` 仍可用。预设填了原域名；要不要改成让用户填 WorkspaceId 的模板？
4. **Anthropic 必填 `max_tokens`**，现固定 4096（探测用 256）。“深的”用途写长日报可能不够；要不要在 `req` 里加可选 `maxTokens`？
5. **Claude 固定结构的办法**选了强制工具调用而非官方新的 `output_config.format`（理由见上）。如果只接 Anthropic 官方新模型，可以改成后者，拿到约束解码。
6. **能力未探测时**，看图请求照常发送，由服务端决定成败；若希望“没测过就不给看图”，要在 `complete` 里把能力缺失也当 no-vision。

## 返工 r1（2026-09-29，按设计方对上面 6 个问题的决定）

1. **DeepSeek 模型名 → (b)**。再次核对价格页 https://api-docs.deepseek.com/quick_start/pricing：API 实际要传的是 `deepseek-flash`（轻量）和 `deepseek-v4-pro`。价格页原话说 `deepseek-v4-flash` 是“旧名，仍被接受，但对应模型已退役”；首页 https://api-docs.deepseek.com/ 的示例也写 `"model": "deepseek-flash"`。更新日志里的 `deepseek-v4-flash` 是写那条日志时的名字，现在已是旧名，所以前后并不矛盾。`presets.ts`：`models: ['deepseek-flash', 'deepseek-v4-pro']`，并新增 `suggest: { fast: 'deepseek-flash', deep: 'deepseek-v4-pro' }`（只有 DeepSeek 有）；注释里写了链接和核对日期。
2. **本机免 key**：`call.ts` 新增 `isLocalHost(baseUrl)`，只认主机名恰好是 `localhost`、`127.0.0.1`、`::1`（URL 里写成 `[::1]`），大小写不敏感。这三类地址没填 key 或 key 为空白时照常发送，并且**不带鉴权头**（OpenAI 不发 `Authorization`，Anthropic 不发 `x-api-key`，`anthropic-version` 照发）。其余地址仍然 not-configured，一个请求都不发。`isLocalHost` 从 `index.ts` 导出，方便以后设置页提示。
3. **通义千问**：保持原域名，预设注释写明官方另有带 WorkspaceId 的新地址（官方推荐优先用它），以及 WorkspaceId 在哪里查。
4. **`req.maxTokens`**（可选、正整数；非正整数忽略）：
   - Anthropic：传了用传的，不传 4096（`DEFAULT_MAX_TOKENS`），探测 256（`PROBE_MAX_TOKENS`）；
   - OpenAI 兼容：**只在传了时才发 `max_tokens`，不传就不发**，探测也不发。原因见下面第 1 个待定问题。
   - 结构化请求的降级和重试，每一次请求都带上 maxTokens。
5. Claude 固定结构：保持强制工具调用，未改。
6. 能力没探测过：保持现状，未改。

**新增 / 改动的测试**（core 共 127 项，比 r0 多 18 项）：
- `ai-presets`：DeepSeek 模型名改为新名；按用途推荐只有 DeepSeek 有；不再出现 `deepseek-chat` / `deepseek-reasoner` / `deepseek-v4-flash`。
- not-configured：原来“没有 key”“key 是空白”两例改用非本机地址 `https://api.example.invalid/v1`（假服务在 127.0.0.1，按新规则属于本机）；新增 `localhost.example.com`、`127.0.0.2`、Anthropic 非本机三例，都断言注入 fetch 调用 0 次。probe 的“没有 key”一例同样改成非本机地址，并断言 fetch 调用 0 次。
- 本机免 key：127.0.0.1 没有 key（OpenAI，无 Authorization）；127.0.0.1 空白 key（Anthropic，无 x-api-key、有 anthropic-version）；本机填了 key 仍带头；`localhost` / `LOCALHOST` / `[::1]` 没有 key 会发请求且无鉴权头（用注入 fetch，不依赖本机 IPv6）；probe 在本机无 key 能测完四项。
- maxTokens：OpenAI 传了发、不传不发；Anthropic 传了用传的、不传 4096；非正整数（0、-5、1.5、NaN）忽略；结构化降级 + 重试共 3 个请求都带；probe 的 Anthropic 四项都是 256、OpenAI 四项都不带。
- 变异抽查（已还原）：`isLocalHost` 恒为真 → 6 项红；去掉本机免 key → 6 项红；OpenAI 不发 max_tokens → 2 项红。

**终跑（PowerShell）**：`npm run build` 退出码 0，core **652**（基线 525，+127）全过，app＋main **22 个文件 262 项**全过，架构边界检查通过；`npm run lint` 退出码 0，**68 warning、0 error**，新文件 0 条。`git status` 除 5 个 fixtures（换行符）外只有新增文件。

**r1 留给设计方的问题**
1. **OpenAI 兼容一边的默认值**：“不传时默认 4096”这条我只用在 Anthropic 上。OpenAI 一边如果默认也发 `max_tokens: 4096`，OpenAI 参考页写明 `max_tokens` 不兼容 o 系列，这些模型的每个请求都会 400；推理模型的思考 token 也算在里面，4096 可能不够用。如果要两边都默认 4096，只需改 `openai.ts` 一行和两条测试。
2. OpenAI 一边用的字段是 `max_tokens`，没用 `max_completion_tokens`：各家兼容服务普遍只认前者。代价是 OpenAI 官方的 o 系列传了 maxTokens 就会被拒。

## 返工 r2（2026-09-29，依据 `docs/history/p2/api-layer/P2-AI接口层-终验.md` 的 D1～D3 和设计方决定）

**先写测试**：终验 §2 的复现例子全部写成测试（`ai-contract.test.ts` 新增“返工 r2 · D1/D2/D3”三组，`ai-schema.test.ts` 新增两组，共 30 项）。修复前运行，新增的 22 项断言失败、其余通过。其中 Anthropic 长错误一例起初没有复现：错误体里带的 `type` 前缀把 key 挤到只剩 3 个字符。去掉 `type` 后复现，失败项由 21 变为 22。修完后 157/157 通过。

**D1 · key 片段泄露**
- `redact.ts` 新增唯一出口 `sanitize(text, secrets, max)`，顺序固定为“完整 key 整段替换 → 压空白 → 截断”。
- 所有对外文字都经过它：`CompleteFail.message`（`call.ts` 的 `fail()`）、每一行日志（`complete.ts` 的 `makeLogger`，上限 500）、回喂给模型的错误说明（`feedback`，每条上限 200）。probe 的 `error` 取自 `fail()` 的 message，日志走同一个 logger。
- 去掉上游所有提前截断：`call.ts` 的 300 字 `clip` 删掉，由 `sanitize` 统一处理；认不出的 200 响应不再 `raw.slice(0, 80)`；`schema.ts` 的 `show()` 不再截到 40 字。
- 测试：两种格式各覆盖 503 长错误（270 个 x + key）、认不出的 200（60 个 x + key）、schema 取值带 key 两次不合格导致的 bad-json，逐一检查返回值、全部日志和回喂说明里有没有 key 的任意连续片段（长度 6 及以上）；另有打码后说明仍可读（保留 401、invalid、`***`），以及 probe 长错误。原有完整 key、Bearer、x-api-key 的测试照常通过。
- 变异抽查：把 `sanitize` 改回“先截断后打码”，2 项变红；已还原。

**D2 · 流式没收到结束事件也报成功**
- `call.ts`：流式只有收到格式规定的结束事件（OpenAI 的 `data: [DONE]`，Anthropic 的 `message_stop`），且中间没有错误事件和坏数据，才算成功。
- reason 取值：
  - 没收到结束事件就读到 EOF，包括一个事件都没有：**`network`**，意思是连接在消息完整之前就断了。
  - 事件格式坏了（data 不是 JSON 对象）：**`http`**，带 status。理由：这是服务端回了不符合协议的响应，和 r0 起就有的“200 但响应体认不出 → http”同类。`bad-json` 专指“按 schema 校验、重试后仍不合格”，混用会让调用方误以为是模型没按结构输出。
  - 错误事件：`http`，与原来一致。
- 已经通过 `onDelta` 发出的分片照发，但结果仍是失败（测试里断言了这一点），日志不写“完成”。
- 仍然容忍：`ping`、SSE 注释行、Anthropic 未知事件类型、OpenAI 带未知字段的合法 JSON 分片（各有测试）。
- 适配器 `push` 新增返回 `invalid`；probe 的流式项据此判为 false，其余三项不受影响。
- 测试：两种格式各覆盖提前 EOF、只有 `data: not JSON`、合法事件中间夹一条坏数据（后面仍有结束事件）、空 event-stream、probe 流式项提前结束。原有的正常流、分片顺序、usage、流式超时、中止、error 事件测试全部通过。
- 变异抽查：去掉“没收到结束事件”判断，6 项变红；已还原。

**D3 · enum 对象按字段顺序比较**
- `schema.ts` 新增 `jsonEqual`：对象忽略成员顺序、递归比较，数组按顺序比较，其余用 `===`。依据 JSON Schema 实例相等性 https://json-schema.org/draft/2020-12/json-schema-core#section-4.2.2 。`enum` 改用它。
- 顺带修正：原先的 `JSON.stringify` 比较会把 `{a:1, b:undefined}` 当成 `{a:1}`。
- 测试：换序相等、嵌套换序相等、数组顺序要一致、键或值不同要拒绝（含多键、少键、undefined 成员）、对象 / 数组 / null / 数字 / 字符串之间互不相等、标量 enum 保持原行为；两种格式走完整入口（structured=false），模型回 `{"v":{"b":2,"a":1}}` 时首轮合格，只发 1 个请求。

**N1（非阻断，只改注释）**：重新查了官方工具页 https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools#forcing-tool-use ，确认 Claude Opus 5.5、Sonnet 5.5、Fable 5.1、Mythos 5.1 对强制工具（any / tool）一律回 400。`anthropic.ts` 顶部原来写“对所有支持工具的模型都成立”，已改为准确说明：这些模型会先吃一次 400 再降级为提示词；做过“测试一下”后 `structured` 记为 false，之后不再白发；`structured=false` 只表示本层选的原生方式不可用。行为未改（r1 决定保留强制工具）。

**终跑（PowerShell）**：`npm run build` 退出码 0，core **682**（基线 525，+157）全过，app＋main **22 个文件 262 项**全过，架构边界检查通过；`npm run lint` 退出码 0，**68 warning、0 error**，AI 新文件 0 条。`git status` 除 5 个 fixtures（换行符）外，只有新增的实现、测试文件和本批次文档。

**r2 留给设计方的问题**
1. OpenAI 兼容一边把 `data: [DONE]` 当作唯一的结束事件。官方文档如此，Ollama、LM Studio 等常见兼容服务也会发；但如果有兼容服务只发 `finish_reason` 不发 `[DONE]`，本层会判成 `network` 失败，调用方退回规则版，同时 probe 的流式项记为 false。要不要把“收到 finish_reason 非空的分片”也算作结束？目前按“只认格式规定的结束事件”的决定没有放宽。
2. 最新的 Claude 旗舰模型不支持强制工具（N1），固定结构请求在这些模型上每次都要先失败一次，除非先做过“测试一下”。如果以后主要接这些模型，可以考虑改用官方推荐的 `output_config.format` 或 strict tool。r1 决定保留现方案，此处只做提示。

**r2 补充（设计方决定放宽上面第 1 个问题）**：OpenAI 兼容格式下，收到 `[DONE]`，或者收到过非空 `finish_reason` 且之后连接正常关闭、中途没有报错也没有断流，都算正常结束。其余情况仍按 r2 判为失败。Anthropic 仍只认 `message_stop`。实现方式：适配器新增 `endedByEof()`，OpenAI 一边在收到非空 finish_reason 时置真，并且继续读到 EOF，以便收下之后的 usage 分片；连接异常断开时读 body 会抛错，走 network。先补的 5 项测试是：只有 finish_reason、正常关闭算成功（修复前失败，修复后通过）；有 finish_reason 但之后异常断开，判为 network；有 finish_reason 之后来了坏数据，判为 http；finish_reason 为 null，判为 network；Anthropic 有 stop_reason 但没有 message_stop，判为 network。终跑：`npm run build` 退出码 0，core **687**（+162）全过，app＋main 22 个文件 262 项全过；`npm run lint` **68 warning、0 error**。

## 返工 r3（2026-09-29，依据 `docs/history/p2/api-layer/P2-AI接口层-终验.md` §8.3 和设计方决定）

**问题**：`sse.ts` 读到 EOF 时，把缓冲区里还没被空行结束的尾部也当成一个事件派发。所以末尾没有空行的 `data: [DONE]`、`message_stop`、带 finish_reason 的分片，都被当成了正常结束信号。

**修复**：`sse.ts` 在 EOF 时直接丢弃未成帧的尾部，只派发被空行结束的完整事件，依据 WHATWG SSE 规范（链接见 `sse.ts` 顶部）。`call.ts` 与适配器未改。已批准的 finish_reason 放宽照旧：非空 finish_reason 必须出现在完整事件里，之后连接正常关闭才算正常结束。

**先写测试**：
- `ai-contract.test.ts` 新增“返工 r3”一组，共 8 项。终验 §8.3 的 5 项检查全部写成测试：OpenAI 尾部 `data: [DONE]`、Anthropic 尾部 `message_stop`、OpenAI 唯一的非空 finish_reason 在尾部，这三类 complete 都应判 network 失败、日志不写“完成”；两种格式的 probe 流式项遇到未成帧尾部，都应记 stream=false，其余三项照常。另加 3 项：尾部只有一个换行也算未成帧；补上空行后三类都成功（对照）；`\r\n` 空行照样算成帧（对照）。
- 新建 `ai-sse.test.ts`（6 项），直接测 `readSse`：完整事件派发、任意位置切开的分片能拼回、没有换行的尾部丢弃、只有一个换行的尾部丢弃、`\r\n` 和 `\r` 都能分帧、空流或只有注释时不派发。
- 修复前运行：终验要求的 5 项加上同类的 1 项 complete 和 2 项 readSse，共 8 项失败，其余通过。修复后，AI 测试 176/176 通过。

**终跑（PowerShell）**：`npm run build` 退出码 0，core **701**（基线 525，+176）全过，app＋main **22 个文件 262 项**全过，架构边界检查通过；`npm run lint` 退出码 0，**68 warning、0 error**，AI 文件 0 条。本轮只改了 `core/src/ai/sse.ts`，新增 `core/test/ai-sse.test.ts`，并改动 `core/test/ai-contract.test.ts`。
