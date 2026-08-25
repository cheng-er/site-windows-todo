/* 生产构建时替换掉内存假后端（见 vite.config.ts 的 alias）。
 *
 * 理由和 DevPanel 的空壳一样：假数据后端**不该随正式包发出去**。
 * 实测过——不换的话 `必失败`（NET_LABEL）这类字符串会出现在生产 bundle 里，
 * 那说明整个 mock 模块和它依赖的 mock/data 都进包了。
 *
 * 生产代码里唯一可能走到这里的路径已经被 backend.ts 堵死：
 * 没有桥就报「无法连接到主进程」，**绝不退到假数据**。
 */

import type { Transport } from '@core/client.ts'

export type NetMode = 'instant' | 'slow' | 'fail'
export const NET_LABEL: Record<NetMode, string> = { instant: '', slow: '', fail: '' }

export function createMockTransport(): Transport {
  throw new Error('假数据后端不在正式版中')
}
