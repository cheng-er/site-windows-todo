import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { GeneralSection } from '../src/components/SettingsSystem'
import type { AppClient } from '@core/client.ts'
test('常规默认北京，切换跟随本机通过现有本机偏好写入', async () => {
  const request = vi.fn(async (method: string, patch?: unknown) => {
    if (method === 'app.getUiState') return { prefs: {} }
    if (method === 'app.setUiState') return patch
    return { supported: false }
  })
  render(<GeneralSection client={{ request, mutate: vi.fn() } as unknown as AppClient} />)
  const beijing = screen.getByRole('button', { name: '北京时间（UTC+8）' })
  const local = screen.getByRole('button', { name: '跟随本机' })
  await waitFor(() => expect(beijing).toHaveAttribute('aria-pressed', 'true'))
  fireEvent.click(local)
  await waitFor(() => expect(local).toHaveAttribute('aria-pressed', 'true'))
  expect(request).toHaveBeenCalledWith('app.setUiState', { dateTimezone: 'local' })
})
