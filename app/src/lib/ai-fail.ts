/* AI 设置页的文案助手（P2 线 A 返工 r1）
 *
 * 两处都是从组件里挪出来的纯函数，方便直接测：
 *   · humanizeProbeError —— 探测失败写人话，原始信息只进日志
 *   · splitModels —— 模型名输入的解析，空格、中英文逗号、顿号、换行都认
 */

/** 失败文案：先分类出人话，raw 原文只进日志，不返回界面。 */
export function humanizeProbeError(raw: string | undefined): { text: string; raw: string | null } {
  const s = (raw ?? '').trim()
  if (s) console.warn('AI 测试原始诊断：', s)
  if (!s) return { text: '测试失败', raw: null }

  /* m-3：先认格式错——接口层会带「HTTP 200：响应格式认不出」这种前缀，
   * 走 HTTP 分支就会错标成服务报错。格式问题一律「回复格式不对」。 */
  if (/响应格式认不出|流式事件格式不对|回复格式不对/.test(s)) {
    return { text: '回复格式不对', raw: null }
  }
  const http = /HTTP (\d{3})/.exec(s)
  if (http) {
    const code = Number(http[1])
    /* 只有 4xx/5xx 才算服务报错；HTTP 200 之类不该落到这 */
    if (code >= 400) {
      if (code === 401 || code === 403) return { text: '密钥无效或没有权限', raw: null }
      if (code === 404) return { text: '地址或模型名不对', raw: null }
      if (code === 429) return { text: '请求太频繁或额度用完', raw: null }
      return { text: `服务报错（HTTP ${code}）`, raw: null }
    }
  }
  if (/超时|timeout/i.test(s)) {
    const ms = /（\s*(\d+)\s*ms\s*）|\(\s*(\d+)\s*ms\s*\)/.exec(s)
    const n = ms ? Math.round(Number(ms[1] ?? ms[2]) / 1000) : 0
    return { text: n > 0 ? `超时：等了 ${n} 秒没回应` : '超时：没等到回应', raw: null }
  }
  if (/网络错误|ECONN|ENOTFOUND|ETIMEDOUT|EHOSTUNREACH|fetch failed|socket hang|connection/i.test(s)) {
    return { text: '连不上：地址不对或网络没通', raw: null }
  }
  if (/格式|JSON|schema|不合格|结构/i.test(s)) return { text: '回复格式不对', raw: null }
  /* 「X 没有填 key / 没有填地址 / 找不到服务商」这类配置错误只返回固定提示 */
  if (/没有填|找不到|不认识/.test(s)) return { text: 'AI 服务配置不完整，请检查设置。', raw: null }
  return { text: '测试失败', raw: null }
}

/** 模型名列表 ↔ 输入框：空格、中英文逗号、顿号、换行都算分隔 */
export const splitModels = (s: string): string[] => s.split(/[\s,，、]+/).filter(Boolean)
