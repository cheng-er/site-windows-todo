/* AI 接口层 · 预设（任务单 §2.4）
 *
 * 预设只是模板：名称、格式、默认地址。选了预设照样可以改地址、填任意模型名；
 * 也可以完全自定义（不经过这张表，直接构造 ProviderConfig）。
 * 推荐模型名**只给 DeepSeek**，其余留空由用户填——各家模型更新太快，写死了就是过期信息。
 *
 * DeepSeek 推荐模型名（返工 r1，2026-09-29 核对）：
 *   以模型与价格页 https://api-docs.deepseek.com/quick_start/pricing 为准，
 *   API 实际要传的 model 字符串是 `deepseek-flash`（轻量，DeepSeek-V4.1-Flash）和
 *   `deepseek-v4-pro`（DeepSeek-V4-Pro）；首页 https://api-docs.deepseek.com/ 的示例同样写 "model": "deepseek-flash"。
 *   更新日志 https://api-docs.deepseek.com/updates 里出现的 `deepseek-v4-flash` 是**旧名**
 *   （价格页原话：旧名仍被接受，但对应模型已退役），`deepseek-chat` / `deepseek-reasoner`
 *   按更新日志已于 2026-07-24 停用。所以不用这几个旧名。
 *   用途建议：快的 → deepseek-flash，深的 → deepseek-v4-pro。
 *
 * baseUrl 的写法跟随各自官方 SDK 的约定（见 types.ts 里 ProviderConfig.baseUrl 的注释）。
 * 统一去掉结尾斜杠。各条来源（2026-09-29 查证）：
 *
 *   deepseek     https://api-docs.deepseek.com/                       base_url="https://api.deepseek.com"
 *   kimi         https://platform.kimi.com/docs/guide/start-using-kimi-api   https://api.moonshot.cn/v1
 *   qwen         https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope
 *                预设保持原域名 https://dashscope.aliyuncs.com/compatible-mode/v1（官方注明仍可正常使用）。
 *                官方另提供带业务空间 ID 的新地址（并推荐优先使用）：
 *                https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1，
 *                WorkspaceId 是用户自己的，在百炼控制台“业务空间详情”里查；需要时用户自行改地址。
 *   zhipu        https://docs.bigmodel.cn/cn/guide/develop/openai/introduction   https://open.bigmodel.cn/api/paas/v4/
 *   doubao       https://www.volcengine.com/docs/82379/1330626（火山方舟“兼容 OpenAI SDK”）
 *                https://ark.cn-beijing.volces.com/api/v3（Coding Plan 用户另有 /api/coding/v3，不作预设）
 *   openai       https://developers.openai.com/api/reference/resources/chat   https://api.openai.com/v1
 *   gemini       https://ai.google.dev/gemini-api/docs/openai   https://generativelanguage.googleapis.com/v1beta/openai/
 *   claude       https://platform.claude.com/docs/en/api/overview   https://api.anthropic.com
 *   openrouter   https://openrouter.ai/docs/quickstart   https://openrouter.ai/api/v1
 *   siliconflow  https://docs.siliconflow.cn/cn/userguide/quickstart   https://api.siliconflow.cn/v1
 *   ollama       https://docs.ollama.com/api/openai-compatibility   http://localhost:11434/v1/
 *                （Ollama 不校验 key；本机地址本层允许不填 key，见 call.ts isLocalHost）
 *   lmstudio     https://lmstudio.ai/docs/developer/openai-compat   http://localhost:1234/v1（同上，可不填 key）
 */

import type { ApiFormat, ProviderConfig, Purpose } from './types.ts'

export interface ProviderPreset {
  id: string
  name: string
  format: ApiFormat
  /** 查不到官方地址时留空字符串 */
  baseUrl: string
  /** 推荐模型名；只有 DeepSeek 有 */
  models: readonly string[]
  /** 按用途的推荐（只有 DeepSeek 有）：快的用轻量那个、深的用 pro */
  suggest?: Readonly<Partial<Record<Purpose, string>>>
}

export const PRESETS: readonly ProviderPreset[] = [
  { id: 'deepseek', name: 'DeepSeek', format: 'openai', baseUrl: 'https://api.deepseek.com', models: ['deepseek-flash', 'deepseek-v4-pro'], suggest: { fast: 'deepseek-flash', deep: 'deepseek-v4-pro' } },
  { id: 'kimi', name: 'Kimi', format: 'openai', baseUrl: 'https://api.moonshot.cn/v1', models: [] },
  { id: 'qwen', name: '通义千问', format: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: [] },
  { id: 'zhipu', name: '智谱', format: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: [] },
  { id: 'doubao', name: '豆包', format: 'openai', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', models: [] },
  { id: 'openai', name: 'OpenAI', format: 'openai', baseUrl: 'https://api.openai.com/v1', models: [] },
  { id: 'gemini', name: 'Gemini', format: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', models: [] },
  { id: 'claude', name: 'Claude', format: 'anthropic', baseUrl: 'https://api.anthropic.com', models: [] },
  { id: 'openrouter', name: 'OpenRouter', format: 'openai', baseUrl: 'https://openrouter.ai/api/v1', models: [] },
  { id: 'siliconflow', name: '硅基流动', format: 'openai', baseUrl: 'https://api.siliconflow.cn/v1', models: [] },
  { id: 'ollama', name: 'Ollama（本机）', format: 'openai', baseUrl: 'http://localhost:11434/v1', models: [] },
  { id: 'lmstudio', name: 'LM Studio（本机）', format: 'openai', baseUrl: 'http://localhost:1234/v1', models: [] },
]

/** 按预设生成一份 ProviderConfig。id 默认同预设 id；未知预设返回 null。 */
export function providerFromPreset(
  presetId: string,
  over: { id?: string; apiKey?: string } = {},
): ProviderConfig | null {
  const p = PRESETS.find(x => x.id === presetId)
  if (!p) return null
  const cfg: ProviderConfig = { id: over.id ?? p.id, name: p.name, format: p.format, baseUrl: p.baseUrl }
  if (over.apiKey !== undefined) cfg.apiKey = over.apiKey
  return cfg
}
