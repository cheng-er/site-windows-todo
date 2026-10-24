import { createContext, useContext, useEffect, useState } from 'react'
import type { AppClient } from '@core/client.ts'

export const NoteSplitContext = createContext<AppClient | null>(null)
/** 只用宿主给的客户端；没有上下文也没有 override 时不另建后端，组件按 null 不渲染。 */
export function useSplitClient(override?: AppClient): AppClient | null {
  const inherited = useContext(NoteSplitContext)
  return override ?? inherited ?? null
}
export function useLive<T>(client: AppClient | null, method: string, params: unknown) {
  const key = JSON.stringify(params)
  const [version, setVersion] = useState(0)
  const [state, setState] = useState<{ key: string; client: AppClient | null; data?: T; error?: Error; loading: boolean }>({ key, client, loading: true })
  useEffect(() => {
    if (!client) return
    let alive = true, seq = 0
    const load = () => {
      const current = ++seq
      void client.request<T>(method, JSON.parse(key)).then(data => {
        if (alive && current === seq) setState({ key, client, data, loading: false })
      }, error => {
        if (alive && current === seq) setState(s => ({ key, client, data: s.key === key && s.client === client ? s.data : undefined, error: error instanceof Error ? error : new Error(String(error)), loading: false }))
      })
    }
    const off = client.subscribe(load)
    return () => { alive = false; off() }
  }, [client, method, key, version])
  return { data: state.key === key && state.client === client ? state.data : undefined, error: state.key === key && state.client === client ? state.error : undefined,
    loading: !!client && (state.key !== key || state.client !== client || state.loading), retry: () => setVersion(n => n + 1) }
}
