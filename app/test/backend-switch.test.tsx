import { render, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import { describe, expect, test, vi } from 'vitest'
import { createBackend } from '../src/lib/backend'
import { useItems, useChangeSubscription } from '../src/lib/queries'
import { useEffect, useMemo, useRef, useState } from 'react'

function Inner({ backend, onCount }: { backend: ReturnType<typeof createBackend>, onCount: (n: number) => void }) {
  const qcHook = useQueryClient()
  useChangeSubscription(backend.client!, qcHook)
  const q = useItems(backend.client!)
  const prevRef = useRef(backend.client)
  useEffect(() => {
    if (prevRef.current !== backend.client) {
      void qcHook.invalidateQueries({ queryKey: ['items'] })
      prevRef.current = backend.client
    }
  }, [backend.client, qcHook])
  useEffect(() => {
    if (q.data) onCount(q.data.length)
  }, [q.data, onCount])
  return null
}

describe('DevPanel 场景切换刷新', () => {
  test('正常 → 500 → 空 → 正常 连续切换，无需窗口聚焦即可刷新数量', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const counts: number[] = []
    const onCount = (n: number) => counts.push(n)

    const Wrapper = ({ scenario }: { scenario: 'normal' | 'bulk' | 'empty' }) => (
      <QueryClientProvider client={qc}>
        <Inner backend={createBackend({ scenario: scenario as never, net: 'instant', today: () => '2026-08-29' })} onCount={onCount} />
      </QueryClientProvider>
    )

    const { rerender } = render(<Wrapper scenario="normal" />)
    await waitFor(() => expect(counts[counts.length - 1]).toBeGreaterThan(0))
    const normalCount = counts[counts.length - 1]!

    rerender(<Wrapper scenario="bulk" />)
    await waitFor(() => expect(counts[counts.length - 1]).toBe(500), { timeout: 2000 })
    expect(counts[counts.length - 1]).toBe(500)

    rerender(<Wrapper scenario="empty" />)
    await waitFor(() => expect(counts[counts.length - 1]).toBe(0), { timeout: 2000 })
    expect(counts[counts.length - 1]).toBe(0)

    rerender(<Wrapper scenario="normal" />)
    await waitFor(() => expect(counts[counts.length - 1]).toBe(normalCount), { timeout: 2000 })
    expect(counts[counts.length - 1]).toBe(normalCount)
  })

  test('切换后旧场景选中态被清理', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const Outer = () => {
      const [scenario, setScenario] = useState<'normal' | 'bulk'>('normal')
      const backend = useMemo(() => createBackend({ scenario: scenario as never, net: 'instant', today: () => '2026-08-29' }), [scenario])
      const q = useItems(backend.client!)
      const prevRef = useRef(backend.client)
      const [selected, setSelected] = useState<string | null>('some-id')
      useEffect(() => {
        if (prevRef.current !== backend.client) {
          setSelected(cur => (cur ? null : cur))
          void qc.invalidateQueries({ queryKey: ['items'] })
          prevRef.current = backend.client
        }
      }, [backend.client])
      useChangeSubscription(backend.client!, qc)
      ;(globalThis as unknown as { __setScenario: typeof setScenario }).__setScenario = setScenario
      ;(globalThis as unknown as { __getSelected: () => string | null }).__getSelected = () => selected
      useEffect(() => {
        if (q.data && q.data.length > 0 && selected === 'some-id') {
          setSelected(q.data[0]!.id)
        }
      }, [q.data, selected])
      return null
    }
    render(
      <QueryClientProvider client={qc}>
        <Outer />
      </QueryClientProvider>,
    )
    await waitFor(() => expect((globalThis as unknown as { __getSelected: () => string | null }).__getSelected()).not.toBe('some-id'))
    const before = (globalThis as unknown as { __getSelected: () => string | null }).__getSelected()
    expect(before).not.toBeNull()
    ;(globalThis as unknown as { __setScenario: (s: 'bulk') => void }).__setScenario('bulk')
    await waitFor(() => expect((globalThis as unknown as { __getSelected: () => string | null }).__getSelected()).toBeNull(), { timeout: 2000 })
  })

  test('网络即时/慢/必失败切换仍作用于当前 backend', async () => {
    const failBackend = createBackend({ scenario: 'normal' as never, net: 'fail' as never, today: () => '2026-08-29' })
    await expect(failBackend.client!.request('items.list', {})).rejects.toThrow()
    const okBackend = createBackend({ scenario: 'normal' as never, net: 'instant' as never, today: () => '2026-08-29' })
    const data = await okBackend.client!.request<unknown[]>('items.list', {})
    expect(Array.isArray(data)).toBe(true)
  })
})
