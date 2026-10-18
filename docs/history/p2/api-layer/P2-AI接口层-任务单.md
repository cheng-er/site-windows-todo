# P2 · AI 接口层（core，不接界面）· 任务单

> 1.6 起已移除电脑端随手记、我的一天、主窗口四象限/日历/统计、有截止视图、清单与模板界面及内置 AI；本文相关内容仅为旧版本记录，桌面组件、历史数据及 AI 改动记录/撤销继续保留。

> 2026-09-29 ｜ 设计与初验：Claude 主会话 ｜ 实施：你（子 agent）｜ 终验：Codex
> 这是 P2 的第 1 条。本次只做 **core 里的接口层和契约测试**，不接 RPC、不做界面、不存 key，那些留给后面的批次。

## 1. 背景

“工程记录”（Electron 43 + React + `node:sqlite`）以后要接 AI，用在随手记识别、我的一天排序、四象限体检、问答这些地方。设计已经定了：

- **接口做成通用的**，两种格式各写一个适配：
  - **OpenAI 兼容格式**：DeepSeek、Kimi、通义千问、智谱、豆包、OpenAI、Gemini 的兼容地址、OpenRouter、硅基流动、本机 Ollama / LM Studio 都走它；
  - **Claude 格式**：Anthropic 自己的 Messages API。
- **预设加自定义**：预设只是一份模板，填好了地址和格式；也可以自定义任意地址、key、模型名。
- **按用途选模型**：分“快的”“深的”“看图的”三种用途，默认三处用同一个模型。
- **能力靠“测试一下”探测**：能不能按固定 JSON 结构输出、能不能看图、能不能边生成边显示。不支持固定结构的，改用“提示词里要求输出 JSON、程序校验、最多重试一次”，仍然不合格就交回调用方退回规则版。
- **超时、失败一律交回调用方退回规则版**，不丢输入。不填 key 就完全不发请求。
- **测试只对本地假服务跑**两种格式的契约测试，不调用真实的厂商。

规划原文在 `D:\CCSwitch\claude\site-windows-todo\docs/history/p1/03-日常与AI助手-实施规划.md` 第四节 P2 第 1 条（主仓库，只读）。

## 2. 设计决定（照做）

1. **位置**：新建 `core/src/ai/**`，测试放在 `core/test/ai-*.test.ts`。不改其他任何文件。
2. **只依赖 Node 24 自带的能力**，比如全局 `fetch`、`AbortController`、`node:http`（只在测试里用）。**不装依赖**。发请求用的 `fetch` 必须可以注入，方便测试。
3. **类型**：
   - `ProviderConfig`：`{ id, name, format: 'openai' | 'anthropic', baseUrl, apiKey?, headers? }`；
   - `ModelRef`：`{ providerId, model }`；
   - `Purpose`：`'fast' | 'deep' | 'vision'`；
   - `AiConfig`：`{ enabled, providers, routes: Record<Purpose, ModelRef | null>, capabilities }`；
   - `Capability`：`{ ok, latencyMs, structured, vision, stream, checkedAt, error? }`，按“哪一家的哪个模型”记录。
4. **预设**：
   - 放一张表，只填名称、格式、默认地址；
   - 推荐模型名**只给 DeepSeek**：`deepseek-chat`、`deepseek-reasoner`，其余留空，由用户填；
   - 各家的地址以**官方文档**为准，实施时自己查证，查不到的留空并在交付说明里注明；
   - 预设至少有：DeepSeek、Kimi、通义千问、智谱、豆包、OpenAI、Gemini（兼容地址）、Claude、OpenRouter、硅基流动、Ollama、LM Studio。
5. **统一的调用入口**：`complete(config, req, deps)`。
   - `req` 包括：`{ purpose, system?, messages, images?, schema?, stream?, onDelta?, timeoutMs?, signal? }`。
   - 成功时返回 `{ ok: true, text?, json?, provider, model, usage?, ms }`，`provider`、`model` 用来在回答卡片底部写明用了哪家、哪个模型。
   - 失败时返回 `{ ok: false, reason, message }`，`reason` 只取这几种：
     - `not-configured`：没开、没有 key、这个用途没选模型，**一个请求都不发**；
     - `no-vision`：这个用途要看图，但所选模型不能看图；
     - `timeout`；
     - `http`：带状态码；
     - `network`；
     - `bad-json`：重试后还是不合格；
     - `aborted`。
   - **不抛异常**，调用方拿到失败就退回规则版。
6. **两种格式的适配器**：
   - 请求和响应的格式、鉴权头、图片怎么传、流式事件怎么解析，**以官方文档为准，自己查证**，并在代码注释里写明文档链接：OpenAI 兼容的 Chat Completions，Anthropic 的 Messages API。
   - 固定结构输出：
     - OpenAI 兼容一边，用 `response_format` 的 `json_schema`；
     - Claude 一边，用强制调用某个工具、以工具的 `input_schema` 为结构，或者用官方当前推荐的办法，写明理由。
7. **JSON 校验**：
   - 自己写一个小的 JSON Schema 子集校验，支持 `type`、`properties`、`required`、`items`、`enum`、`additionalProperties: false`，不装依赖；
   - 不支持固定结构的模型：在提示词里要求输出 JSON，从回复里取出 JSON（能处理代码块包裹的情况），校验；
   - 不合格就带上错误说明**重试一次**，仍然不合格就返回 `bad-json`。
8. **能力探测**：`probe(config, ref, deps)`，依次做四项：
   - 普通问一句，记录能不能用、用了多久；
   - 试固定结构；
   - 发一张内置的 1×1 PNG，试看图；
   - 试流式。
   每一项失败只把这一项记成 false，不影响其他项；总时长受超时控制。
9. **超时**：默认 `fast` 20 秒、`deep` 60 秒、`vision` 60 秒，可以覆盖。
10. **日志和错误信息里不能出现 key**，要加测试证明。

## 3. 测试（先写测试）

用 `node:http` 在本机起一个假服务，同时模拟两种格式。至少覆盖：

- 两种格式的普通回答、固定结构回答、流式回答（带 `onDelta` 的分片顺序和拼接结果）、看图的请求体形状；
- 鉴权头的写法正确；
- 不支持固定结构时（假服务对 `json_schema` 返回 400），降级成“提示词加校验”：
  - 第一次输出不合格、重试后合格，算成功；
  - 两次都不合格，返回 `bad-json`；
- `not-configured` 的几种情况都**不发请求**：假服务的请求计数为 0；
- 超时、401 / 500、网络断开、`signal` 中止，各自返回对应的 `reason`；
- 按用途路由；`vision` 用途选了不能看图的模型，返回 `no-vision`；
- `probe` 部分失败时，其余项照样有结果；
- key 不出现在错误信息和日志里；
- JSON 校验子集本身的单元测试。

**不调用任何真实的厂商接口。**

## 4. 地点与约束

- **副本**：`D:\CCSwitch\claude\site-windows-todo-p2ai`，分支 `codex/p2-ai-layer`，当前是 `f8d7f28`。
  - 主仓库只读；
  - 别的副本（`-p1`、`-p1b3`、`-p1c`）都不要进，那边有别的实施者。
- **只新建**：`core/src/ai/**`、`core/test/ai-*.test.ts` 和交付说明。如果类型检查或架构边界检查要求改配置才能收进新目录，先停下来问。
- `node_modules` 是 junction，不要动；`core/test/fixtures/` 下有 5 个 json 显示为 `M`，是换行符问题，别动。
- 命令：core 测试参照 `package.json` 里现有的写法；`npm run build`、`npm run lint` 在 PowerShell 里跑。
- 不装依赖；不 commit、不 reset、不 stash、不 clean；不碰任何数据库；不结束别人的进程。

## 5. 验收与交付

- `npm run build`、`npm run lint` 都要通过。基线：core **525**；app＋main **22 个文件 262 项**；lint **68 warning、0 error**。core 的测试数只能增加，lint 警告不能增加。
- 开工就新建 `docs/history/p2/api-layer/P2-AI接口层-交付说明.md`，每做完一步追加一行进度。最后补全：
  - 模块结构和接口；
  - 两种格式各自依据的文档链接；
  - 预设地址的查证来源；
  - 测试清单；
  - 没覆盖到的情况。
- 最后用不超过 200 字回报。不要宣布验收通过。
