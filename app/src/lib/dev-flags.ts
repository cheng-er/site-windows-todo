/** 开发时显式设置 VITE_SHOW_DANGER_SETTINGS=1；正式构建始终隐藏。 */
export const showDangerSettings = (): boolean => import.meta.env.DEV
  && import.meta.env.VITE_SHOW_DANGER_SETTINGS === '1'
