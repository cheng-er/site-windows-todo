/* 选哪个后端
 *
 * 三种可能，都实现同一个 `Transport`（`docs/architecture/01-架构-进程分工与传输壳.md` §2.1）：
 *
 *   1. **Electron IPC** —— 正常运行。真库在 main 里。
 *   2. **内存假数据** —— DevPanel 切了「数据场景」时用。**仅开发模式**，
 *      而且**绝不往真库灌测试数据**（§5.4）。
 *   3. **HTTPS ＋ event-stream** —— 远程浏览器（阶段 4）。
 *
 * 组件对这三种一无所知，它们只拿到一个 `AppClient`。
 */

import { createClient, type AppClient } from '@core/client.ts'
import { createIpcTransport, hasBridge } from './ipc-transport'
import { createHttpTransport, isRemotePage } from './http-transport'
import { createMockTransport, type NetMode } from './mock-transport'
import type { Scenario } from '../mock/data'

export interface BackendChoice {
  scenario: Scenario
  net: NetMode
  today: () => string
}

export interface Backend {
  client: AppClient | null
  /** 当前跑的是哪个，界面上要能看出来——不然会对着假数据调真问题 */
  kind: 'ipc' | 'mock' | 'http' | 'unavailable'
  reason: string
}

export function createBackend(choice: BackendChoice): Backend {
  const bridge = hasBridge()

  /* ── 远程浏览器 ───────────────────────────────────────────────
   *
   * 判据是「没有 contextBridge ＋ 页面是 https」。**这个判据要放在
   * 假数据分支之前**：开发模式下用浏览器打开远程地址时，
   * 落到假数据分支就等于对着假数据调真问题。
   *
   * 登录不在这里做——`App` 会先问 `checkSession()`，
   * 没登录就渲染登录页，登录成功后再用这个 client。 */
  if (!bridge && isRemotePage()) {
    return { client: createClient(createHttpTransport()), kind: 'http', reason: '远程浏览器（HTTPS）' }
  }

  /* ── 生产：只认真库，**绝不退到假数据** ──────────────────────
   *
   * 这条是踩出来的判断。原来的写法是「没有桥就用假数据」，
   * 在开发时很方便（浏览器直接打开原型也能看），
   * 但**打包之后那就成了一个静默的灾难分支**：
   * preload 万一加载失败，用户看到的是一屏假数据，
   * 而且看起来完全正常——他会往里记东西，然后发现全没了。
   *
   * 宁可白屏报错，也不能给假数据。 */
  if (!import.meta.env.DEV) {
    return bridge
      ? { client: createClient(createIpcTransport()), kind: 'ipc', reason: '真库（main 进程）' }
      : { client: null, kind: 'unavailable', reason: '无法连接到主进程（preload 未加载）' }
  }

  // ── 以下只在开发模式编进产物（mock 模块被 vite alias 换成空壳）──
  if (!bridge) {
    return {
      client: createClient(createMockTransport(choice)),
      kind: 'mock',
      reason: '不在 Electron 里（浏览器直接打开原型）',
    }
  }

  /* 「正常」场景 ＋ 即时网络 = 走真库；
   * DevPanel 一旦切了别的场景或网络档，就换成假数据。 */
  if (choice.scenario !== 'normal' || choice.net !== 'instant') {
    return {
      client: createClient(createMockTransport(choice)),
      kind: 'mock',
      reason: `DevPanel 选了 ${choice.scenario} / ${choice.net}`,
    }
  }

  return {
    client: createClient(createIpcTransport()),
    kind: 'ipc',
    reason: '真库（main 进程）',
  }
}
