import { UiStateStore } from '../../src/ui-state.ts'
// 独立 Node 进程从临时 userData 重新读取，排除模块内存或前端偏好缓存。
console.log(JSON.stringify(new UiStateStore(process.argv[2]!).view()))
