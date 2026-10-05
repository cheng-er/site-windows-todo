import { humanizeProbeError } from '../lib/ai-fail'
/** 随手记识别与截图共用人话原因，未知失败不沿用设置页的“测试失败”。 */
export function captureFailureReason(raw?:string):string {
  const human=humanizeProbeError(raw).text
  return human==='测试失败'?'出错了':human
}
