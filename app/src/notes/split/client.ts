import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import type { AppClient } from '@core/client.ts'
import { createBackend } from '../../lib/backend'
import { isRemotePage } from '../../lib/http-transport'
import { today } from '../../lib/date'

export const NoteSplitContext = createContext<AppClient | null>(null)
export function useSplitClient(override?: AppClient): AppClient | null {
  const inherited = useContext(NoteSplitContext)
  return useMemo(() => {
    if (isRemotePage()) return null
    if (override ?? inherited) return override ?? inherited
    return createBackend({ scenario: 'normal', net: 'instant', today }).client
  }, [override, inherited])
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
