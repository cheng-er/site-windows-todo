import { join, resolve } from 'node:path'

export const APP_USER_MODEL_ID = 'com.chenghuanyu.gongchengjilu'

interface UserDataApp {
  isPackaged: boolean
  commandLine: { getSwitchValue: (name: string) => string }
  getPath: (name: 'appData' | 'userData') => string
  setPath: (name: 'appData' | 'userData', path: string) => void
}

export function configureUserData(app: UserDataApp, env: NodeJS.ProcessEnv): void {
  if (env['SHOT'] === '1') {
    const isolated = env['SHOT_APPDATA'] || env['APPDATA']
    if (isolated) app.setPath('appData', isolated)
  }
  // dev 保留原隔离规则；正式版显式参数优先，默认目录固定，不随展示名改变。
  const override = app.commandLine.getSwitchValue('user-data-dir')
  const userData = !app.isPackaged
    ? join(app.getPath('appData'), '工程记录-dev')
    : override ? resolve(override) : join(app.getPath('appData'), '工程记录')
  app.setPath('userData', userData)
}
