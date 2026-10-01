# P2 · AI 接口层 · 独立终验

> 2026-09-29｜终验：Codex｜结论：**不通过**
>
> 副本：D:\CCSwitch\claude\site-windows-todo-p2ai  
> 分支：codex/p2-ai-layer  
> 基线：f8d7f283e2056680c25ea0f509e58566cc21ea31；验收对象为其上的未提交新增文件。
>
> 基准：任务单、交付说明“返工 r1”的六条设计决定，以及初验明确接受的 OpenAI maxTokens 行为。实施方与初验的运行结果未作为本报告的验证证据；以下命令、源码核对及本地复现均由终验方独立完成。未修改实现或项目测试。

## 1. 结论与运行结果

正常请求、两种格式的鉴权和图片形状、原生固定结构、JSON 提示词降级及重试、本机免 key、用途路由，以及常规失败分类均通过。**发现三个阻断问题：D1 key 片段泄露、D2 未完成/无效流式响应误报成功、D3 对象 enum 的字段顺序误判。**

| 检查 | 本次独立结果 |
|---|---|
| node --test core/test/ai-*.test.ts | **127/127 通过**，退出码 0 |
| npm run build（PowerShell） | **通过，退出码 0**；架构边界、TypeScript、core **652/652**、app＋main **22 文件 262/262**，产物构建完成 |
| npm run lint（PowerShell） | **通过，退出码 0；68 warning、0 error**；AI 新增文件无警告 |
| TEMP 独立边界用例 | **30 项，15 通过、15 失败**；失败归并为下述 3 个根因，不是 15 个独立缺陷 |
| 范围与不改动检查 | 终验前记录的 **482 个文件 SHA-256 全部未变**；只新增本终验报告；HEAD 不变、暂存区为空 |

npm 另有已有的 electron_mirror 项目配置提示；它不是新增的 lint 警告，命令实际退出码均为 0。

## 2. 阻断问题与补验标准

### D1 · 高：先截断再打码，已知 key 的前缀进入错误信息和日志

**依据：任务单第 2.10 条，日志和错误信息里不能出现 key。两种格式均复现。**

定位：

- core/src/ai/call.ts:78：`redact(clip(message), secrets)`，先裁到 300 字符，再整串匹配 key。
- 同文件 :141：无法识别的 HTTP 200 响应先 `raw.slice(0, 80)`。
- core/src/ai/schema.ts:40：校验错误展示值先裁到 40 字符。
- core/src/ai/redact.ts:18：已知 key 按完整字符串替换；裁断后的片段匹配不到。Bearer / x-api-key 兜底只覆盖特定前缀，普通错误文本无效。
- complete 的失败日志再打码时，拿到的已是被裁断的字符串，因此错误与日志一起泄露。

独立用例全部使用明确虚构的 key：

~~~text
K = SYNTHETIC_KEY_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmno
~~~

| 本地假响应/输入 | 实际返回和日志 |
|---|---|
| HTTP 503，error.message = 270 个 x + K | 留下 `SYNTHETIC_KEY_0123456…` |
| HTTP 200，无法识别的纯文本 = 60 个 x + K | 留下 `SYNTHETIC_KEY_012345` |
| schema 只允许 secret = "allowed"，返回 {"secret": K}，两次均不合格 | bad-json 中留下 `SYNTHETIC_KEY_0123456789ABCDEFGHIJKLMNO…` |

上述 3 类 × 2 种协议，共 **6 项独立断言失败**。短错误文本中完整 key 的正向脱敏对照测试通过，所以问题不是“没调用 redact”，而是秘密在它之前已经被截断。证据 JSON 同时保存了返回值与日志回调内容。

**补验标准：**两种协议的长 HTTP 错误、不可识别的 200 响应、schema 校验错误均不得暴露已知 key 的连续片段；错误信息和日志都要检查。应覆盖所有提前截断/格式化位置，不能只修 call.ts 的 300 字符裁切。既有完整 key、Bearer、x-api-key 脱敏与可读错误说明仍须通过。

### D2 · 中：流式没有正常结束，甚至全是无效数据，仍返回成功

**依据：任务单第 2.5、2.6、2.8 条及流式协议。两种格式均复现。**

定位：core/src/ai/call.ts:124–136。循环读取到 EOF 后，只检查 streamErr；没有记录是否看到协议结束标记，直接返回 `ok: true`。适配器已经提供 step.done，但这里只用来 break。core/src/ai/probe.ts:108 据此再把至少收到一段文本的流记成支持。

官方说明：OpenAI 流式有 `data: [DONE]`，Anthropic 消息流以 message_stop 结束；HTTP 响应体读完不能证明应用层消息完整。[OpenAI Chat 流式与 usage](https://developers.openai.com/api/reference/resources/chat)、[Anthropic Streaming](https://platform.claude.com/docs/en/build-with-claude/streaming)。

独立复现：

1. 本地服务返回 200、text/event-stream；OpenAI 发一段合法 delta，finish_reason 仍为 null；Anthropic 发 message_start、content_block_start、text_delta。正文均为 "partial"，随后 res.end()，不发结束标记。
2. 两种格式的 complete 都返回 `{ ok: true, text: "partial", ... }`，日志写“完成”；不是失败结果，调用方无法据此退回规则版。
3. 四项 probe 中仅流式一项使用这种提前结束的响应，最终两种格式都给出 `stream: true`。
4. 服务端改成仅发送 `data: not JSON\n\n` 后结束，complete 仍然返回 `ok: true, text: ""`。

以上 **6 项独立断言失败**。带结束标记的正常流通过；真正销毁 TCP socket 的对照用例正确返回 network。这一区别说明，缺口是“HTTP 层正常收尾、应用层流不完整/不可识别”，不是已有的 socket 异常分支。

**补验标准：**正常完成、提前 EOF、空/无效 SSE 必须区分；未完成或不可识别的响应不能成功，probe.stream 应为 false，并使用现有失败 reason 表达失败。仍须容忍协议允许的 ping/未知事件，保持分片顺序、usage、正常流、流式超时/中止和 error 事件行为。

### D3 · 中：enum 用 JSON.stringify 比较，把对象字段顺序当成语义

**依据：任务单第 2.7 条支持 JSON Schema 子集中的 enum；没有把 enum 限定为字符串或标量。**

定位：core/src/ai/schema.ts:58。

~~~js
validateJson(
  { enum: [{ a: 1, b: 2 }] },
  { b: 2, a: 1 }
)
~~~

按 JSON Schema，应返回空错误列表：对象成员顺序不影响相等性。当前却报“不在 enum 中”。嵌套对象换序也复现。[JSON Schema 实例相等性](https://json-schema.org/draft/2020-12/json-schema-core#section-4.2.2)、[enum 定义](https://json-schema.org/draft/2020-12/json-schema-validation#section-6.1.2)。

进一步通过两种协议的完整入口验证：令模型已知 structured=false，schema 的 v 允许 `{a:1,b:2}`，假服务两次返回 `{"v":{"b":2,"a":1}}`。实际各发了 2 次请求后返回 bad-json；本应首轮合格。**2 项完整入口＋1 项嵌套直接校验，共 3 项独立断言失败。**

**补验标准：**按 JSON 值相等性比较 enum：对象忽略成员顺序、嵌套递归比较，数组仍比较顺序；真正的键/值差异应拒绝。两种格式下合法结果应首轮通过，不能消耗重试。既有标量 enum 测试应保持。

## 3. 逐项验收

| 任务要求 | 结论及本次证据 |
|---|---|
| 位置、Node 24 内置能力、fetch 可注入 | **通过**。12 个实现文件仅在 core/src/ai 内互相引用；HTTP 统一走 call.ts 的 ctx.fetch；无新增依赖、RPC、界面、key 存储。构建边界检查通过。 |
| 类型与按用途路由 | **通过**。ProviderConfig / ModelRef / Purpose / AiConfig / Capability 及成功、失败结果字段对照源码；项目测试覆盖 fast/deep/vision 各自选模型、不同厂商同名模型的能力不串用。 |
| OpenAI 请求、响应、鉴权、图片 | **通过**。本地真实 HTTP 抓到 /v1/chat/completions、Bearer、system 消息、data URL image_url；结果 content、usage 映射正确。项目测试另覆盖结尾斜杠、自定义头、无 system。 |
| Anthropic 请求、响应、鉴权、图片 | **通过**。抓到 /v1/messages、x-api-key、anthropic-version: 2023-06-01、顶层 system、max_tokens、base64 source 图片块；文本与 usage 正确。 |
| 流式 | **部分通过，D2 阻断**。项目测试的跨分片读取、文字拼接/顺序、usage、error 事件通过；独立正常流通过；提前结束与无效流失败。 |
| 原生固定结构 | **通过，受能力限制**。OpenAI 使用 response_format.json_schema；Anthropic 使用工具 input_schema＋指定 tool_choice，取 tool_use.input。源码保留本地校验。见第 4 节的模型适用边界。 |
| JSON 提示词＋校验＋一次重试 | **流程通过，enum 正确性受 D3 阻断**。独立测试两协议 400/422 拒绝原生 → 提示词错误输出 → 合格输出，共 3 次请求成功；再次不合格则 3 次后 bad-json。提示词保留原 system，重试带前次输出和错误说明，maxTokens 每次保留；schema＋stream 不回调分片。项目测试覆盖已知不支持时直接提示词、代码块 JSON 提取。 |
| not-configured 不发请求 | **通过**。关闭、无路由、无服务商、空地址、非本机空 key、空模型名，独立注入 fetch 计数均 0。预先中止和 no-vision 亦为 0。 |
| 本机免 key | **通过**。两格式测试 localhost / LOCALHOST / 127.0.0.1 / [::1] 可发且无鉴权头；localhost.evil.invalid、127.0.0.2、局域网 IP、远端地址无 key 均拒绝；项目测试证明本机填 key 仍发送鉴权头。localhost/IPv6 使用注入 fetch 检查决策，真实 HTTP 假服务绑定 127.0.0.1。 |
| 超时、HTTP、网络、中止、不抛异常 | **常规分支通过，D2 是流式遗漏**。项目覆盖 401/500、无监听端口、流式超时、注入 fetch/onDelta 异常；独立两协议验证 503→http/status=503、挂起→timeout、socket.destroy→network、用户中止→aborted，均为返回结果。降级前等待 65ms、后续挂起，在同一个 110ms 总期限约 114ms 返回 timeout，并非每次重置。 |
| 默认时限 | **通过源码＋测试断言**。fast 20,000ms，deep/vision 60,000ms；独立短期限验证计时器机制。未实际等待每个默认时限。 |
| probe 四项和部分失败 | **基础通过，流式完整性受 D2 阻断**。项目测试覆盖各项隔离、顺序四次、图片、原生结构不合格、不降级、不重试、总期限。probe 是用户主动探测入口，源码有意不看总开关和用途路由；普通 complete 才按开关拒绝。 |
| key 不进入错误/日志 | **不通过，D1**。既有短文本脱敏通过不足以覆盖截断边界。 |
| 预设与 DeepSeek 名称 | **通过官方文档对照**，见第 4 节；未对预设地址执行 API 调用。 |
| build、lint、基线回归 | **通过**。652 core＝基线 525＋AI 127；app＋main 262；lint 68。 |
| 改动范围 | **通过**。仅新增 12 个 AI 实现、3 个 AI 测试及本批次文档；原有 5 个 fixtures 的 M 状态未动，无其他既有文件变化。 |

### r1 六条决定的落实

| 决定 | 终验 |
|---|---|
| DeepSeek 使用 deepseek-flash / deepseek-v4-pro，仅该预设给模型建议 | 源码、预设测试、官方首页一致；fast/deep 建议对应正确。 |
| 三种本机主机无 key 可发，且不带鉴权头 | 按上表验证通过；远端无 key 仍为零请求。 |
| 通义保留旧地址，注释说明 WorkspaceId 新地址 | 代码与官方说明吻合；没有擅自改成需要填充的模板。 |
| 可选正整数 maxTokens；Anthropic 默认 4096/探测 256；OpenAI 不传则不发 | 项目测试通过；源码过滤 0、负数、小数、NaN；独立验证两协议降级和重试保留 77。初验已接受 OpenAI 这一例外，不再按默认 4096 判失败。 |
| Anthropic 保留强制工具方案 | 落实；原生被 400 拒绝后提示词降级实测通过。 |
| 未探测的看图请求照常发送 | 源码及项目测试通过，独立带图普通请求也未预填 capability。 |

## 4. 官方文档核对

查证日为 2026-09-29。以下为本次独立打开/检索的官方资料。文档核对证明协议与预设的依据，**不等于真实厂商联调通过**。

- **OpenAI：**[Chat API](https://developers.openai.com/api/reference/resources/chat)、[流式事件](https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events)、[Images and vision](https://developers.openai.com/api/docs/guides/images-vision)、[Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs)。请求/响应、Bearer、图片块、delta、usage、json_schema 形状吻合；严格对象约束中的 required 与 additionalProperties:false 有对应判断，不满足时不用 strict=true，结果仍在本地校验。
- **Anthropic：**[Messages 创建](https://platform.claude.com/docs/en/api/messages/create)、[API 概览](https://platform.claude.com/docs/en/api/overview)、[Vision](https://platform.claude.com/docs/en/build-with-claude/vision)、[Streaming](https://platform.claude.com/docs/en/build-with-claude/streaming)、[工具定义](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)。x-api-key 仍受支持，版本头正确；system、图片、text/tool_use、usage 与事件字段吻合。流结束处理有 D2。

**非阻断说明 N1：**anthropic.ts:26 所说“强制工具调用对所有支持工具的模型都成立”过于绝对。当前官方工具页明确列出部分模型（包括 Opus 5.5、Sonnet 5.5）拒绝 any/tool 强制选择并返回 400。r1 已决定保留该方案，而本次验证 400→提示词降级能工作，因此不另列实现阻断；交付时应准确说明模型适用范围。cap.structured=false 在本实现里指所选原生方式未通过，不能泛指该模型没有其他结构化输出能力。[官方限制](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools#forcing-tool-use)。

| 预设 | 源码 baseUrl | 本次官方证据 |
|---|---|---|
| DeepSeek | https://api.deepseek.com | [Your First API Call](https://api-docs.deepseek.com/) 列出地址及两个当前模型名 |
| Kimi | https://api.moonshot.cn/v1 | [快速开始](https://platform.kimi.com/docs/get-api-key) 的 OpenAI 客户端示例 |
| 通义千问 | https://dashscope.aliyuncs.com/compatible-mode/v1 | [OpenAI 兼容](https://help.aliyun.com/en/model-studio/compatibility-of-openai-with-dashscope) 明确旧域名仍可用，推荐 WorkspaceId 专属域名 |
| 智谱 | https://open.bigmodel.cn/api/paas/v4 | [对话补全](https://docs.bigmodel.cn/api-reference/%E6%A8%A1%E5%9E%8B-api/%E5%AF%B9%E8%AF%9D%E8%A1%A5%E5%85%A8) 的完整 /chat/completions 示例；原交付链接本次读取失败，已用该官方页交叉核对 |
| 豆包 | https://ark.cn-beijing.volces.com/api/v3 | [火山方舟兼容 OpenAI SDK](https://docs.volcengine.com/docs/ark/compatible-with-openai-sdk?lang=en) 正文示例；本次取得正文，不只依赖交付说明中的摘要 |
| OpenAI | https://api.openai.com/v1 | [Images and vision](https://developers.openai.com/api/docs/guides/images-vision) 的 Chat Completions HTTP 示例 |
| Gemini | https://generativelanguage.googleapis.com/v1beta/openai | [官方 OpenAI compatibility](https://ai.google.dev/gemini-api/docs/openai) |
| Claude | https://api.anthropic.com | [API overview](https://platform.claude.com/docs/en/api/overview) |
| OpenRouter | https://openrouter.ai/api/v1 | [Quickstart](https://openrouter.ai/docs/quickstart) |
| 硅基流动 | https://api.siliconflow.cn/v1 | [Quickstart](https://docs.siliconflow.cn/docs/userguide/quickstart) |
| Ollama | http://localhost:11434/v1 | [OpenAI compatibility](https://docs.ollama.com/api/openai-compatibility)，本地服务示例和免 key 说明 |
| LM Studio | http://localhost:1234/v1 | [OpenAI Compatibility](https://lmstudio.ai/docs/developer/openai-compat)，默认示例端口 1234 |

DeepSeek 官方首页明确列出 **deepseek-flash、deepseek-v4-pro**，并注明 deepseek-v4-flash 为仍接受的旧别名、对应旧模型已退役；这支持 r1 的修改。本次价格页能取得官方搜索内容，但重复读取正文不稳定，故模型名主要以可直接读取的首页交叉确认；价格页现有说明仍保留 V4 Pro 服务。[官方首页](https://api-docs.deepseek.com/)、[Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/)。

## 5. 证据与重跑方式

本次使用 Node **v24.15.0**，所有 npm 命令在 PowerShell 中运行。

日志与原始观测目录：

`C:\Users\程环宇\AppData\Local\Temp\codex-ai-final-20260929-014019`

- ai-tests.log：新增项目测试 127 项。
- build.log：完整构建、core 652、app＋main 262。
- lint.log：68 条 lint warning，退出码已单独核实为 0。
- independent-tests.log：30 项独立契约断言，15 失败。
- independent-evidence.json：实际返回值、日志、请求体、请求计数、probe 结果；所有 key 都是虚构测试值。
- before-hashes.json、before-status.txt、head.txt：验前快照。
- fixture-redirect.jsonl：硬编码旧库路径的 8 次 exists/copy 操作全部重定向到合成库。
- local-network.jsonl：测试期间经全局 fetch 的实际请求均为 127.0.0.1；没有触发外部请求拦截。

独立脚本与隔离辅助文件：

`C:\Windows\Temp\codex-ai-final-20260929-014019`

在本副本内重跑独立脚本：

~~~powershell
$env:AI_AUDIT_DIR = 'C:\Users\程环宇\AppData\Local\Temp\codex-ai-final-20260929-014019'
$env:NODE_OPTIONS = '--import=file:///C:/Windows/Temp/codex-ai-final-20260929-014019/local-network-only.mjs'
node --test 'C:\Windows\Temp\codex-ai-final-20260929-014019/independent-ai.test.mjs'
~~~

独立脚本导入的是本副本实际 core/src/ai 代码；假服务由 node:http 在 127.0.0.1 随机端口启动并自行关闭。没有复制一份实现替代被验代码；没有修改项目测试。

完整构建的隔离条件：

~~~powershell
$env:AI_AUDIT_DIR = 'C:\Users\程环宇\AppData\Local\Temp\codex-ai-final-20260929-014019'
$env:TEMP = 'C:\Windows\Temp\codex-ai-final-20260929-014019/tmp'
$env:TMP = $env:TEMP
$env:NODE_OPTIONS = '--import=file:///C:/Windows/Temp/codex-ai-final-20260929-014019/synthetic-only.mjs --import=file:///C:/Windows/Temp/codex-ai-final-20260929-014019/local-network-only.mjs'
node --test core/test/ai-*.test.ts
npm run build
npm run lint
~~~

synthetic-only.mjs 只重定向既有 write-gate.test.ts 对写死旧库的 exists/copy 访问到本次新建的 legacy-synthetic.db；测试和实现文件未改。该合成库由 TEMP 中 make-legacy.ts 新建，仅 3 条虚构事项及一条时间线，没有从真实库复制数据。未打开、复制或修改正式库、开发库或真实旧库。

上述环境变量限检查进程；重跑时建议另开临时 PowerShell。证据目录属于 TEMP，系统清理后脚本/日志可能不再保留；第 2 节已写出无需聊天记录即可重建的复现条件。

## 6. 范围核对与未验证边界

- 验前、验后逐文件校验 SHA-256：原有 482 个文件均未改变，包含这 15 个待验实现/测试文件和 5 个 fixtures。
- 5 个 fixtures 的 M 状态验前已存在；git diff 的内容统计为空，提示换行转换，本次未写入它们。
- 本次工作区唯一额外文档为本报告。没有新增依赖、改变 junction、改源码或项目测试；无 commit/reset/stash/clean，未结束他人的进程。
- 没有调用任何真实 AI 厂商接口；联网行为仅为阅读官方文档。没有验证真实账号的权限、额度、模型视觉语义、计费、厂商兼容偏差或线上网络表现。
- localhost / IPv6 的免 key 判断以注入 fetch 验证；实际套接字测试只覆盖 127.0.0.1，不声称已完成本机 Ollama/LM Studio 或 IPv6 联调。
- probe 的看图项只是验证带图请求被接受，不足以证明模型真正理解图像。未探测能力时发送请求是 r1 已接受的决定。
- schema 请求按现有契约忽略 stream，避免重试结果混入 onDelta；本次验证该行为，没有要求新增结构化流式输出。
- 默认 20/60 秒常量已核对，以短期限验证总时限行为；未逐个等待默认时长。
- 本批次没有接 RPC/UI、没有 key 持久化；不以桌面界面或调用方的规则版回退流程作为已验项目。

## 7. 总结论

**不通过。**

构建、lint、127 项新增项目测试和既有回归通过，但独立复现确认 D1、D2、D3 违反本批次契约。应完成这三项返工并按第 2 节补验后再判通过。N1 为文档适用范围说明，不单独构成实现阻断。本次只检查和报告，未修代码、未提交。



## 8. 补验 · 返工 r2（2026-09-29）

> 独立补验：Codex。**总结论：不通过。**
>
> D1、D3 补验通过；原 30 项独立脚本全部通过。D2 原复现和本次放宽条件的主要路径已通过，但增加的 SSE 尾帧检查发现一个遗漏：**EOF 时尚未由空行结束的事件也被当成有效结束信号**。下文保留原终验历史，不覆盖第 1～7 节。
>
> 地点、分支、基线未变：D:\CCSwitch\claude\site-windows-todo-p2ai，codex/p2-ai-layer，f8d7f283e2056680c25ea0f509e58566cc21ea31。依据第 2 节补验标准及交付说明末尾 r2 设计决定，明确接受 OpenAI 的“非空 finish_reason＋正常 EOF”放宽。

### 8.1 本次亲跑结果

| 检查 | 结果 |
|---|---|
| 上轮独立脚本原样重跑 | **30/30 通过，退出码 0**。临时副本与上轮脚本 SHA-256 相同，未调整原断言。 |
| node --test core/test/ai-*.test.ts | **162/162 通过，退出码 0**；较上轮 127 项增加 35 项。 |
| 本次额外独立用例 r2-extra.test.mjs | **50 项，45 通过、5 失败，退出码 1**。5 项失败均归于 8.3 的同一个尾帧问题。 |
| npm run build（PowerShell） | **首次即通过，退出码 0**。core **687/687**，app＋main **22 文件 262/262**；边界检查、TypeScript 与产物构建通过。 |
| npm run lint（PowerShell） | **通过，退出码 0；68 warning、0 error**，未超过上限。 |
| n2-status-drift | **本次全量运行未出现失败**，因此未作无必要的单独重跑；不代表其历史偶发问题已修复。 |
| 不改动检查 | 补验前记录的 483 个文件，执行检查后全部 SHA-256 未变；最终仅向本报告追加本节。HEAD 不变，暂存区为空。 |

### 8.2 D1、D3 逐条补验

**D1：通过。**

源码核对：

- redact.ts:24 的 sanitize 先 redact，再压缩空白、最后截断；call.ts:72、complete.ts:55 的错误出口及日志调用它。
- 原不可识别 HTTP 200 响应的 80 字符提前截断已取消（call.ts:150）。
- schema.ts:44 的 show 保留完整值；错误反馈在 complete.ts:68 打码后再限长，不先破坏 key。
- 原复现中的 HTTP 503 长错误、不可识别的 200、schema 取值错误，在两种协议下均不再泄露前缀。实际错误中的虚构 key 已变为 ***，bad-json 仍保留字段路径和错误含义。

额外独立覆盖：

- 每种协议分别将 key 放在 0、35、60、190、270、295、300、490 个填充字符后，覆盖 HTTP 错误、不可识别 200、注入网络异常、流式 error 四种来源，**32 组/协议，共 64 组**。
- 对返回 message 和每条日志逐个检查虚构 key 的所有连续 6 字符片段；全部未出现。该检查同时覆盖更长的连续片段。
- schema 连续两次不合格仍为 bad-json；第二次请求末条 user 消息中的错误反馈、最终错误、日志均无上述片段。
- probe 长错误及其日志通过；401、invalid token、*** 等可读信息仍保留。原有完整 key、Bearer、x-api-key 场景随项目测试通过。

本次使用的都是合成测试 key，没有读取或使用真实 key；结论针对 D1 的完整已知 key 被提前截断这一根因。

**D3：通过。**

源码 schema.ts:55–67 改为递归比较，:83 的 enum 使用该比较：对象按自有成员和值比较，数组逐项比较。

- 上轮的对象换序与嵌套换序原复现均通过。
- 两协议完整入口均在 structured=false 下测试，换序对象**首轮即成功，只发 1 次请求**，不再消耗重试。
- 增加“对象内数组含对象”的嵌套换序，仍首轮通过；将数组元素真正调换位置则两次后 bad-json。
- 直接验证标量、null、数组/对象类型差异、成员增删、键/值不同，以及 __proto__ 自有属性；合法值接受，真实差异拒绝。项目测试中的 undefined 成员差异也通过。

### 8.3 D2 · 原复现与放宽路径通过，但 SSE 未完成尾帧仍误报成功

**已通过的两种正常结束条件：**

1. OpenAI 收到完整 SSE 事件中的 [DONE]，即便之前没有非空 finish_reason，也成功。
2. OpenAI 已收到完整事件中的非空 finish_reason，随后正常 EOF，也成功；测试 stop、length，均保留 finish_reason 后到达的 usage，probe.stream=true。

Anthropic 收到完整 message_stop 成功；仅有 message_delta.stop_reason 而缺少 message_stop 仍返回 network，未错误套用 OpenAI 的放宽。

| 异常/兼容路径 | 本次实际结果 |
|---|---|
| 两协议空 SSE、仅注释、正文后提前 EOF | network；已经发出的 partial 分片仍可收到，但最终失败，日志不写“完成” |
| 两协议 data 为破损 JSON、null、数组、字符串，后面即使有结束事件 | http，status=200 |
| 两协议显式 error 事件 | http |
| 两协议正文后异常断开 TCP | network |
| 两协议正文后继续挂起至期限 / 用户中止 | 分别 timeout / aborted |
| OpenAI finish_reason 为 null、空字符串或非字符串 | network |
| OpenAI 有 finish_reason 后异常断开 / 超时 / 用户中止 | 分别 network / timeout / aborted，没有提前成功 |
| OpenAI 有 finish_reason 后再来坏数据 / error 事件 | http |
| 注释、ping、未知事件、未知字段的合法对象 | 正常流仍通过；分片顺序不变 |
| 原脚本两协议的缺结束事件、无效 SSE、probe 提前结束 | 全部由原先的误成功改为失败；probe.stream=false |

**遗留阻断：SSE 末尾事件未由空行结束，也被派发给适配器。**

源码定位：

- core/src/ai/sse.ts:32–34：读到 EOF 后直接执行 parseBlock(buf)，并 yield 最后一个尚未匹配事件分隔空行的缓冲区。
- core/src/ai/call.ts:133–145：相信该事件，进而置 done 或接受 endedByEof()。
- core/src/ai/openai.ts:91、:98：尾部文本中的 [DONE] 或 finish_reason 被当作有效完成信号。
- Anthropic 的 message_stop 同样受影响，probe 再据此把 stream 判为 true。

SSE 规范明确：EOF 时仍待完成的数据必须丢弃；缺少最后空行的事件不得派发，流结束本身不等于最后事件已完成。[WHATWG SSE 解析规则](https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation)。

这里没有推翻设计方的 finish_reason 放宽：失败例中，**此前从未收到含结束标记或非空 finish_reason 的完整 SSE 事件**；能带来“完成”的字段只存在于 EOF 时尚未成帧的尾部。放宽解决的是完整 finish_reason 事件之后不再发送 [DONE]，没有授权将未完成 SSE 事件视为已收到。

最小复现：本地 node:http 返回 200、text/event-stream，先发完整的 "partial" 文本事件；然后分别执行以下结束操作（字符串末尾刻意没有换行或空行）：

~~~js
// OpenAI：前面的文字分片 finish_reason 为 null
res.end('data: [DONE]')

// Anthropic：前面已发 message_start、content_block_start、text_delta
res.end('event: message_stop\ndata: {"type":"message_stop"}')

// OpenAI：此前仍无 finish_reason，唯一的结束原因在未成帧的尾部
res.end('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}')
~~~

实际观测：

- 上述 3 类 complete 均为 **ok:true、text:"partial"**，日志写“完成”，应判消息未完成。
- 前两类再用于四项 probe，其他三项正常，流式项也误报 **stream:true**。
- 共 **5 项新增独立断言失败**；它们是一个根因的 5 个入口/协议实例。

这是原 D2“未完成流被报成功”的剩余边界。原来的 30 项独立脚本全部通过，说明旧复现已修；增加尾帧条件后仍有上述遗漏，故 D2 暂不关闭。

**下一轮补验标准：**

- 区分“完整 SSE 事件”和“EOF 时还留在缓冲区的未完成事件”；未完成的 [DONE]、message_stop、finish_reason 不得提供正常结束信号。
- 上述 3 类 complete 应失败；两协议对应 probe.stream=false。
- 完整 [DONE] / message_stop 仍成功；完整非空 finish_reason＋正常 EOF 仍成功并保留后续 usage。
- 保持上表所有错误分类、注释/ping/未知字段兼容性及原 30 项独立脚本通过。

### 8.4 之前通过项、范围和证据

之前通过的两协议普通回答、鉴权/图片、原生固定结构、400/422 降级、校验重试一次、用途路由、本机免 key、未配置零请求、maxTokens、总时限、no-vision 等，均随原独立脚本与项目 AI 测试重新通过。全量 core 和 app＋main 回归也通过；未发现本次返工引入这些路径的退步。

相对上轮文件哈希快照，r2 变化为 7 个 AI 实现文件（adapter、anthropic、call、complete、openai、redact、schema）、2 个 AI 测试文件，以及初验/交付文档；仍在原批次允许的新增文件内。sse.ts 本轮未改，遗漏位于它已有的 EOF 处理与本轮结束判定之间。N1 过度概括的注释已按上轮意见更正，未改变 r1 已选定的强制工具方案。

本次证据目录：

- 日志与观测：`C:\Users\程环宇\AppData\Local\Temp\codex-ai-r2-20260929-022559`
- 独立脚本和辅助文件：`C:\Windows\Temp\codex-ai-r2-20260929-022559`

| 文件 | 作用 |
|---|---|
| original-independent-tests.log / independent-evidence.json | 原 30 项的本次结果与返回值 |
| r2-extra-tests.log / r2-extra-evidence.json | 新增 50 项，含 5 个失败、实际 SSE 字节串、日志、请求数、probe 值 |
| ai-tests.log、build.log、lint.log | 项目 162 项及完整构建/lint |
| before-hashes.json、before-status.txt、changed-since-r1.json | 补验前状态、与上轮对照 |
| report-before.md | 原报告完整副本，用于确认本次仅追加 |
| fixture-redirect.jsonl、local-network.jsonl | 合成库重定向和本地 fetch 记录 |

原脚本 SHA-256：

`238C66D28F2CB581919622E27E588A305441655B9F78B23D9DDBA4E426262B57`

两条独立复验命令（在指定副本执行，脚本直接导入本副本实际实现）：

~~~powershell
$env:AI_AUDIT_DIR = 'C:\Users\程环宇\AppData\Local\Temp\codex-ai-r2-20260929-022559'
$env:NODE_OPTIONS = '--import=file:///C:/Windows/Temp/codex-ai-r2-20260929-022559/local-network-only.mjs'
node --test 'C:\Windows\Temp\codex-ai-r2-20260929-022559/independent-ai.test.mjs'
node --test 'C:\Windows\Temp\codex-ai-r2-20260929-022559/r2-extra.test.mjs'
~~~

完整 build 仍采用上轮相同的隔离办法：TEMP/TMP 指向本轮英文临时目录；预加载 synthetic-only.mjs，将 write-gate 的硬编码旧库 exists/copy 操作重定向到**本轮新建**的合成库，记录 8 次重定向。未读取或复制真实旧库、正式库、开发库；没有修改项目测试。网络拦截预加载覆盖测试进程，本轮记录的实际 fetch 全部为 127.0.0.1，没有外部 API 请求尝试。

本次只读源码、运行检查，并追加本报告；无 commit/reset/stash/clean，没有安装依赖、改变 junction 或写入 fixtures。真实厂商联调、实际模型能力及桌面接入仍未验证，沿用原报告边界。

### 8.5 补验总结论

**不通过。**

**D1、D3 通过；D2 原复现和已批准的放宽行为通过，但未完成 SSE 尾帧仍会造成 complete/probe 误成功，需补齐这一剩余边界。** build、lint 和既有回归均通过，未遇到 n2-status-drift 偶发失败。本次未修改实现或项目测试。


## 9. 补验 · 返工 r3（2026-09-29）

> 独立补验：Codex。**总结论：通过。**
>
> 第 8 节失败的 5 项原样重跑全部通过，D2 的未完成 SSE 尾部误成功问题关闭。D1、D3 和此前通过项回归通过。下文仅追加本次结果，保留第 1～8 节历史结论。
>
> 工作副本：D:\CCSwitch\claude\site-windows-todo-p2ai；分支 codex/p2-ai-layer；HEAD 仍为 f8d7f283e2056680c25ea0f509e58566cc21ea31。依据第 8 节补验标准和交付说明末尾“返工 r3”，以实际源码和本次亲跑结果判定。

### 9.1 第 8 节失败的 5 项

原 r2-extra.test.mjs 未改断言、未改脚本内容，直接导入本副本当前实现。两种格式均由本地 node:http 返回 200、text/event-stream，先发送完整的 partial 正文事件，再发送未由空行结束的尾部。

| 原失败项 | 本次实际结果 | 判定 |
|---|---|---|
| OpenAI complete：尾部 data: [DONE] 没有空行 | ok:false、reason:network；已发出的 partial 保留，日志不写“完成” | 通过 |
| Anthropic complete：尾部 message_stop 没有空行 | ok:false、reason:network；已发出的 partial 保留，日志不写“完成” | 通过 |
| OpenAI complete：唯一的非空 finish_reason 在未收尾的事件中 | ok:false、reason:network，未借 EOF 放宽误成功 | 通过 |
| OpenAI probe：流式响应的 [DONE] 没有空行 | stream:false；ok、structured、vision 均为 true，共 4 次本地请求 | 通过 |
| Anthropic probe：流式响应的 message_stop 没有空行 | stream:false；ok、structured、vision 均为 true，共 4 次本地请求 | 通过 |

以上 3 个 complete 的失败说明均为“流式响应在结束事件之前就断开了”。实际 SSE 字节串、返回值、分片和日志见本轮 r2-extra-evidence.json 的 unframed terminal、unframed finish、unframed probe 记录。

### 9.2 EOF 丢弃与 finish_reason 放宽

**源码核对：** core/src/ai/sse.ts:25–30 仅在找到分隔空行后调用 parseBlock 并派发；:35 的 EOF 分支直接 return，已无对剩余 buf 调用 parseBlock 的路径。按 [WHATWG SSE 解析规则](https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation)，流结束时未由空行结束的待派发数据应丢弃。

相对 r2 文件哈希快照，call.ts、openai.ts、anthropic.ts 和其余 AI 实现均未改变。call.ts:133–145 仍由有效事件决定完成；openai.ts:98、:105 仍记录完整事件中的非空字符串 finish_reason，继续读到正常 EOF；Anthropic 的 endedByEof 仍为 false。

**独立补充抽查：** 本次另在 TEMP 新建 r3-tail.test.mjs，11 项测试全部通过，覆盖 131 组组合检查（74 组直接读取字节流、57 次本地 HTTP complete）：

- LF、CRLF、CR 三种行结束；整块输入和逐字节输入。完整中文、多行 data 正确派发，后面的未收尾结束标记、finish_reason、错误、普通文本、坏 JSON 一律不派发。尾部无换行或只有一个行结束都丢弃。
- UTF-8 中文字节被截断在 EOF 时，decoder 最后刷出的尾部也不会变成事件。
- 两种格式的 complete：未收尾正文不会多发一个 onDelta；未收尾错误或坏 JSON 不会被适配器当成已收到的事件；此前没有有效完成信号时，最终仍为 network。
- 完整 OpenAI finish_reason 后收到未收尾的正文、error、坏 JSON 或 usage，再正常 EOF：仍按已批准的放宽成功，尾部不改变正文、分片或 usage。这里的成功依据是**此前已经收到的完整 finish_reason 事件**，尾部本身不提供完成信号。
- 同样的 error 或坏 JSON 补上空行后，确实返回 http；完整的后续正文和 usage 会正常收下。三种行结束下的完整 [DONE] / message_stop 均成功。

原 r2-extra.test.mjs 同时再次验证：

| 路径 | 结果 |
|---|---|
| 完整 [DONE]，此前没有 finish_reason | 成功 |
| 完整 finish_reason 为 stop / length，正常 EOF，无 [DONE] | 成功；后续完整 usage 保留为 inputTokens:9、outputTokens:4 |
| 上述放宽用于 OpenAI probe | stream:true |
| finish_reason 为 null、空字符串、非字符串 | network |
| 已有完整 finish_reason，之后 TCP 异常断开 / 挂起超时 / 用户中止 | 分别 network / timeout / aborted，没有提前成功 |
| 已有完整 finish_reason，之后收到完整的坏数据 / error 事件 | http |
| Anthropic 只有 stop_reason、没有 message_stop | network |
| 空流、只有注释、正文后提前 EOF | network |
| 完整 SSE 事件中的坏 JSON、null、数组、字符串 / 显式错误 | http |
| 注释、ping、未知事件、带未知字段的合法对象 | 正常路径继续兼容 |

项目新增测试也已读过断言并亲跑：ai-contract.test.ts:1219 起的 r3 组共 8 项，覆盖原 5 项、单个换行尾部和补齐空行的正例；ai-sse.test.ts 共 6 项，直接约束分帧和 EOF 丢弃。独立脚本的结果与项目测试一致。

### 9.3 D1、D3 与此前通过项

**D1：通过。** 原 30 项中的长 HTTP 错误、不可识别 HTTP 200、schema 反馈泄露复现全部通过；r2-extra 中两协议 × 4 种错误来源 × 8 个截断位置的 64 组检查全部通过，返回信息、日志、schema 重试反馈和 probe 错误没有合成 key 的连续 6 字符片段。401、invalid token、*** 等必要说明仍可读。redact / complete / schema 相关实现与 r2 哈希一致。

**D3：通过。** 两协议的嵌套对象换序首轮即合格，只请求一次；数组实际换序仍在两次校验后返回 bad-json。标量、对象 / 数组 / null 的类型边界、键值增删及 __proto__ 自有属性继续按原独立断言通过。schema.ts:55–67、:83 的递归相等判断与 r2 未变。

两协议普通响应、鉴权头、图片、原生固定结构、400/422 提示词降级、校验后只重试一次、用途路由、maxTokens、总时限、no-vision、本机免 key 的三个主机、未配置零请求等，均随原独立脚本和项目 AI 测试通过；本轮没有放宽这些断言。全量 core 和 app＋main 回归通过，未发现已通过项退步。

### 9.4 本次亲跑结果

所有命令在上述副本执行，npm 命令使用 PowerShell。退出码均为 0。

| 检查 | 结果 |
|---|---|
| 原 independent-ai.test.mjs 原样重跑 | **30/30 通过** |
| 上轮 r2-extra.test.mjs 原样重跑 | **50/50 通过**，包含原失败的全部 5 项 |
| 本轮 r3-tail.test.mjs | **11/11 通过**，边界组合见 9.2 |
| node --test core/test/ai-*.test.ts | **176/176 通过** |
| npm run build | **首次通过**；架构边界、TypeScript、core **701/701**、app＋main **22 文件 262/262**、esbuild / Vite 构建通过 |
| npm run lint | **68 warning、0 error**，符合“不超过 68”；AI 文件无 lint 警告 |
| n2-status-drift | 本次全量运行未失败，无需单独重跑；不代表其历史偶发问题已修复 |

本轮日志与观测目录：

`C:\Users\程环宇\AppData\Local\Temp\codex-ai-r3-20260929-025250`

独立脚本与隔离辅助文件目录：

`C:\Windows\Temp\codex-ai-r3-20260929-025250`

| 证据 | 内容 |
|---|---|
| original-independent-tests.log / independent-evidence.json | 原 30 项的日志与实际结果 |
| r2-extra-tests.log / r2-extra-evidence.json | 原 50 项及 5 项历史失败的本次通过证据 |
| r3-tail-tests.log / r3-tail-evidence.json | 新增尾部边界检查、实际 SSE 和返回值 |
| ai-tests.log / build.log / lint.log | 项目测试、完整构建与 lint |
| before-hashes.json / changed-since-r2.json / git-status-before.txt / final-state.json | 检查前后范围、与 r2 对照、仅报告追加核验 |
| report-before.md | 追加前报告的完整副本 |
| fixture-redirect.jsonl / local-network.jsonl | 合成旧库重定向、本地 fetch 记录 |

复用脚本 SHA-256，均与上轮相同：

- independent-ai.test.mjs：`238C66D28F2CB581919622E27E588A305441655B9F78B23D9DDBA4E426262B57`
- r2-extra.test.mjs：`DBDB0481AB940F7BFCFEAA4ED8F944D09539AFA0179997F615C18320A380E45E`

### 9.5 范围、数据隔离与未验证边界

与 r2 快照相比，返工实现仅 sse.ts 改变；测试为 ai-contract.test.ts 改动及新增 ai-sse.test.ts，另有交付 / 初验文档更新。本报告已有的第 8 节是上轮补验追加内容。没有其他实现文件变化。

本轮检查前记录了 484 个文件的 SHA-256；所有检查完成、追加报告前，484 个文件均未变化。最终核验仅本报告追加第 9 节，原报告字节前缀完整保留；HEAD 未变、暂存区为空。原有 5 个 fixtures 的状态和字节未改，没有修改应用源码或项目测试。

完整 build 沿用此前隔离办法：在本轮英文 TEMP 路径新建合成旧库，通过预加载将 write-gate 的硬编码旧库 exists / copy 操作重定向过去，记录 **8 次重定向**。没有读取、复制正式库、开发库或真实旧库。网络预加载限制 fetch 到 loopback；本轮记录的 **618 次实际 fetch 全部为 127.0.0.1**，没有外部请求尝试。免 key 主机断言使用注入 fetch，没有连接那些服务。

未调用真实厂商接口；真实模型能力、各厂商在线行为、实际桌面接入仍未验证。结论针对本批接口层契约及已指定的 r3 修复范围。无 commit / reset / stash / clean，未安装依赖、改变 junction 或改写 fixtures。

### 9.6 补验总结论

**通过。**

第 8 节原失败的 5 项全部通过，D2 关闭；未收尾 SSE 尾部一律丢弃，已批准的 finish_reason 放宽保留。D1、D3 与此前通过项回归通过；build 通过，lint 68 warning、0 error。
