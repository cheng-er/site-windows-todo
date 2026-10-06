/* AI 设置与探测的 RPC 方法（P2 线 A）
 *
 * **三条全是 local-only**，理由比 sync 的三件套更硬：
 * key 是本机凭据，远程会话连「有没有 key」都不该看见；
 * `ai.probe` 会拿 key 真发请求，更不能由远程发起。
 *
 * 这里**不开**「随便发一段提示词」的通用方法。
 * C、D 线的具体功能（随手记识别、问 AI）各自加窄口径方法，
 * 它们共用 `svc.ai` 这个门面（`service/ai-gateway.ts` 的 AiGateway），
 * 由 main 注入——只有 main 碰得到 safeStorage、组得起 AiConfig。
 *
 * 视图（settings 的返回）里**永远不含明文 key**：
 * 只有 hasKey / 末 4 位 / 「解不开」标记。
 */

import type { AiConfigurePatch, AiFacade, AiProbeParams } from './service/ai-gateway.ts'
import { RpcError } from './errors.ts'
import { arrayOf, bool, nullable, object, oneOf, optional, str } from './validate.ts'
import type { MethodDef, Services } from './rpc.ts'

/* 视图与 patch 的公共形状定义在 service/ai-gateway.ts（只依赖 ai/types）。
 * 这里 re-export 只是为了 main/测试侧继续从本文件一处拿齐；
 * renderer 侧必须直接从 ai-gateway 引，否则本文件 import rpc.ts
 * 会把 db.ts 拖进 app 的类型检查（app 没有 node types）。 */
export type {
  AiConfigurePatch, AiFacade, AiProbeParams, AiProviderInput,
  AiProviderView, AiSettingsView,
} from './service/ai-gateway.ts'

/* ── 参数校验：白名单，未知字段一律拒 ── */

const apiFormat = oneOf(['openai', 'anthropic'] as const)

const modelRef = object({
  providerId: str({ min: 1, max: 64 }),
  model: str({ min: 1, max: 120 }),
})

const providerFields = {
  name: optional(str({ max: 60 })),
  format: optional(apiFormat),
  baseUrl: optional(str({ max: 500 })),
  models: optional(arrayOf(str({ min: 1, max: 120 }), { max: 20 })),
}

const configurePatch = object({
  enabled: optional(bool()),
  addProvider: optional(object({
    presetId: optional(nullable(str({ min: 1, max: 64 }))),
    ...providerFields,
    key: optional(str({ max: 500 })),
  })),
  updateProvider: optional(object({
    id: str({ min: 1, max: 64 }),
    ...providerFields,
  })),
  removeProvider: optional(str({ min: 1, max: 64 })),
  setKey: optional(object({
    id: str({ min: 1, max: 64 }),
    /** 空串 = 清掉已存的 key；不给 = 不改 */
    value: str({ max: 500 }),
  })),
  routes: optional(object({
    fast: optional(nullable(modelRef)),
    deep: optional(nullable(modelRef)),
    vision: optional(nullable(modelRef)),
  })),
  content: optional(object({
    title: optional(bool()),
    steps: optional(bool()),
    note: optional(bool()),
    timeline: optional(bool()),
  })),
})

const facade = (svc: Services): AiFacade => {
  if (!svc.ai) throw new RpcError('INTERNAL', 'AI 未接入')
  return svc.ai
}

export const AI_METHODS: Record<string, MethodDef> = {
  'ai.settings': {
    permission: 'local-only',
    kind: 'read',
    parse: object({}),
    run: (svc) => facade(svc).settings(),
  },

  'ai.configure': {
    permission: 'local-only',
    kind: 'write',
    parse: configurePatch,
    run: (svc, p: AiConfigurePatch) => facade(svc).configure(p),
  },

  /* kind=write：探测结果要记进设置（capabilities）。 */
  'ai.probe': {
    permission: 'local-only',
    kind: 'write',
    parse: object({
      providerId: str({ min: 1, max: 64 }),
      model: str({ min: 1, max: 120 }),
    }),
    run: (svc, p: AiProbeParams) => facade(svc).probe(p),
  },
}
