/* main.ts 只从这里取冒烟入口。静态 import，随 main.cjs 一起打包（不做懒加载）。 */

export type { SmokeBoot, SmokeHost } from './host.ts'
export { uiSmoke } from './ui-smoke.ts'
export { syncCheck } from './sync-smoke.ts'
export { uiTour } from './tour.ts'
