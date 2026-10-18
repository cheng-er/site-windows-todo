import type { AppClient } from '@core/client.ts'
import type { AutostartView, WidgetPrefsPatch, WidgetSettingsView } from '@core/types.ts'
import type { UiPrefs } from './ui-prefs'

/** B5b 直接调用的有类型接口；不依赖设置页布局。 */
export function systemSettings(client: AppClient) {
  return {
    getAutostart: () => client.request<AutostartView>('app.autostart.get'),
    setAutostart: (on: boolean) => client.mutate<AutostartView>('app.autostart.set', { on }),
    getWidget: () => client.request<WidgetSettingsView>('widget.settings'),
    configureWidget: (patch: WidgetPrefsPatch) => client.mutate<WidgetSettingsView>('widget.configure', patch),
    getUiState: () => client.request<{ prefs: UiPrefs; warning: string | null }>('app.getUiState'),
    setDateTimezone: (dateTimezone: NonNullable<UiPrefs['dateTimezone']>) => client.request<UiPrefs>('app.setUiState', { dateTimezone }),
    setCloseAction: async (closeAction: NonNullable<UiPrefs['closeAction']>) => {
      // UI 偏好是同步磁盘写；用 request 保持现有 IPC 特判契约。
      const value = await client.request<UiPrefs>('app.setUiState', { closeAction })
      return value
    },
    hoverWidget: (inside: boolean) => client.request<{ ok: true }>('widget.hover', { inside }),
  }
}
