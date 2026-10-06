/* AI 调用通道门面（P2 线 A）——只定义接口，**不实现**。
 *
 * 给后面 C、D 两条线（随手记识别、问 AI、四象限体检……）用的统一入口：
 * 功能代码只对着这个接口说话，不管 key 怎么存、请求怎么发。
 *
 * 实现只能放主进程（`main/src/ai-settings.ts`）：key 由 safeStorage 加密，
 * 组装 AiConfig、解密都在 main 里做完即弃，明文凭据不出主进程。
 * core 碰不到 Electron，所以这里只有形状。
 *
 * 与 `core/src/ai/` 的关系：那一层是「发一次请求」的原语，
 * 这个门面是「这个用途现在能不能用、允许带哪些字段出去」的业务判断。
 * 约定：
 *   · `available(p)` 为 false 时 `complete` 必须直接回 `not-configured`、
 *     一个请求都不发（接口层本来就保证，这里把它钉成契约）；
 *   · `complete` **不抛异常**，失败走 `result.ok === false`，调用方退回规则版；
 *   · 成功的结果自带 `provider`（服务商显示名）与 `model`，
 *     界面在回答卡片底部写明来源。
 */

import type {
  ApiFormat, Capability, CompleteRequest, CompleteResult, ModelRef, Purpose,
} from '@core/ai/types.ts'

/**
 * 允许随提示词外发的字段。
 *
 * **照片一律不发**：它不在这个结构里出现，就是「没有开关」的落法——
 * 一个字段都不存在，比 `photos: false` 更难被以后哪行代码改松。
 */
export interface AiContentScope {
  title: boolean
  steps: boolean
  note: boolean
  timeline: boolean
}

/** 传给门面的请求：purpose 由调用方按用途给，其余与接口层一致。 */
export type AiGatewayRequest = Omit<CompleteRequest, 'purpose'>

export interface AiGateway {
  /** 这个用途现在能不能用：总开关开、选了模型、那家有 key 或是本机地址。 */
  available(purpose: Purpose): boolean
  /** 发一次补全。配置不齐回 `not-configured`（不发请求）；其余失败是 `ok:false`。 */
  complete(purpose: Purpose, req: AiGatewayRequest): Promise<CompleteResult>
  /** 当前允许外发的字段集合。 */
  contentScope(): AiContentScope
}

/* ── 设置视图与 patch 的形状 ─────────────────────────────
 * renderer 和 main 都要这份形状——放这里（只依赖 ai/types），
 * 不放 rpc-ai-settings.ts：那边 import rpc.ts，类型链会把
 * db.ts 拖进 app 的类型检查（app 没有 node types）。 */

export interface AiProviderView {
  id: string
  /** 由哪个预设建出来的；纯自定义是 null。 */
  presetId: string | null
  name: string
  format: ApiFormat
  baseUrl: string
  models: string[]
  hasKey: boolean
  /** key 末 4 位，给界面辨认「是不是那把 key」。长度不够的 key 不回尾。 */
  keyTail: string | null
  /**
   * 库里存着密文但解不开。
   * 和「没填过」表现一样（hasKey: false）但原因不同——
   * 换 Windows 用户、重装、拷库都会到这状态，界面提示重填。
   */
  keyUndecryptable: boolean
  /** models 里每个模型上次探测的结论；键一定 ⊆ models。 */
  capabilities: Record<string, Capability>
}

export interface AiSettingsView {
  enabled: boolean
  /** safeStorage 此刻可不可用。false 时 key 存不进去，界面要写明。 */
  encryptionAvailable: boolean
  providers: AiProviderView[]
  routes: Record<Purpose, ModelRef | null>
  content: AiContentScope
}

export interface AiProviderInput {
  name?: string
  format?: ApiFormat
  baseUrl?: string
  models?: string[]
}

export interface AiConfigurePatch {
  enabled?: boolean
  /** 新接一家。presetId 给了就按预设填默认值（仍能覆盖）；key 随家一起存。 */
  addProvider?: AiProviderInput & { presetId?: string | null; key?: string }
  updateProvider?: AiProviderInput & { id: string }
  /** 服务商 id。连同它的加密 key、探测记录、指向它的用途路由一起删。 */
  removeProvider?: string
  /** 填 / 换 / 清某家的 key。空串 = 清掉。 */
  setKey?: { id: string; value: string }
  /** 三个用途各用哪个模型；null = 清空这个用途。 */
  routes?: Partial<Record<Purpose, ModelRef | null>>
  content?: Partial<AiContentScope>
}

export interface AiProbeParams {
  providerId: string
  model: string
}

/**
 * AI 门面：调用通道（C/D 线用）+ 设置三条 RPC 的实现面。
 * **由 main 注入**，没接时相关方法报 INTERNAL。
 */
export interface AiFacade extends AiGateway {
  settings(): AiSettingsView
  configure(patch: AiConfigurePatch): AiSettingsView
  /** 对指定服务商的指定模型跑探测，把结果记进设置，返回能力与耗时。 */
  probe(params: AiProbeParams): Promise<Capability>
}
