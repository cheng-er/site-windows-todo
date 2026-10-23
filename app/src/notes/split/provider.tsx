import type { ReactNode } from 'react'
import type { AppClient } from '@core/client.ts'
import { NoteSplitContext } from './client'

/** 宿主可提供同一个客户端，使后端切换与浏览器 mock 状态保持一致。 */
export function NoteSplitProvider({ client, children }: { client: AppClient; children: ReactNode }) {
  return <NoteSplitContext.Provider value={client}>{children}</NoteSplitContext.Provider>
}
