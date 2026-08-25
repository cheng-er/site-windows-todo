/* 照片引用规范 —— **双端对称校验**
 *
 * 契约 03「照片引用规范（P0-C，双端对称）」：
 * 共同相对路径 `{businessDate}/原图/{recordId}/{fileName}`。
 *
 * 「对称」是这条的要害：电脑写 outbox 前校验、手机解析时也校验，
 * **两边规则必须一模一样**。不一样的话会出现「电脑发得出去、手机收下来判非法」，
 * 而两边日志各说各话，很难对上。
 *
 * 所以下面每一条拒绝理由都照抄契约原文，不做「我觉得这样更合理」的改动。
 */

/** 拒绝理由。给人看的，也进日志。 */
export type PhotoReject =
  | '非字符串'
  | '空串'
  | '裸绝对路径'
  | '含协议头'
  | '含相对段'
  | '含空段'
  | '含反斜杠'
  | '尾部斜杠'
  | '段数不是4'
  | '第二段不是原图'
  | '日期段与业务日不符'
  | '记录目录与事件不符'

export interface PhotoCheck {
  ok: boolean
  /** 归一后的相对路径（`{date}/原图/{recordId}/{file}`） */
  path?: string
  reason?: PhotoReject
}

/**
 * 归一 ＋ 校验一条照片引用。
 *
 * 允许的投影（契约原文）：
 *   `/工地记录/{date}/原图/...` · `原图/...` · `original/...`（需有 businessDate）
 *
 * **`工地记录/...`（无前导斜杠）不是同一命名空间，拒绝。**
 * 这条看着像笔误，实际是有意的——带斜杠的是绝对命名空间，
 * 不带的是相对路径，两者含义不同，混着认会让路径解析出现歧义。
 *
 * @param recordId create 事件要求第 3 段等于事件的 item_id；
 *                 promote 按共享引用校验，不要求，传 undefined。
 */
export function checkPhoto(
  raw: unknown, businessDate: string, recordId?: string,
): PhotoCheck {
  if (typeof raw !== 'string') return { ok: false, reason: '非字符串' }
  if (raw === '') return { ok: false, reason: '空串' }
  if (raw.includes('://')) return { ok: false, reason: '含协议头' }

  /* **反斜杠一律拒。这一条超出契约的字面清单，是实测补的。**
   *
   * 契约按正斜杠切段来判「4 段」和「有没有一段是 ..」，
   * 而 Windows 的 `path` 模块把反斜杠也当分隔符。于是这样一条：
   *
   *     2026-08-13/原图/sj-1/..(反斜杠)..(反斜杠)..(反斜杠)evil.jpg
   *
   * **按正斜杠切正好 4 段、没有一段等于「..」，第一道全放行**；
   * 而 `join` + `resolve` 之后它会跑到别处去。实测确认过：
   * 一条穿到了 `C:\Windows\win.ini`（被第二道兜住），
   * 另一条穿到了照片根下的任意位置（两道都没拦住）。
   *
   * 加这条不违背契约：路径规范是 `{date}/原图/{id}/{file}`，
   * Windows 上文件名本来就不允许含反斜杠，Android 侧也不会产生。
   * 但**必须显式拒**——否则「按正斜杠切段」这个实现细节就成了安全洞。 */
  if (raw.includes(String.fromCharCode(92))) return { ok: false, reason: '含反斜杠' }
  if (raw.endsWith('/')) return { ok: false, reason: '尾部斜杠' }

  let p = raw

  /* 投影一：`/工地记录/{date}/原图/...` —— 绝对命名空间，剥掉前缀。
   * 注意判的是带前导斜杠的形态。`工地记录/...` 走不到这里，
   * 会在下面「裸绝对路径」之外被段数或第二段规则拒掉。 */
  if (p.startsWith('/工地记录/')) {
    p = p.slice('/工地记录/'.length)
  } else if (p.startsWith('/')) {
    // 契约：裸绝对路径（以 / 开头但不是 /工地记录/）一律拒
    return { ok: false, reason: '裸绝对路径' }
  } else if (p.startsWith('原图/') || p.startsWith('original/')) {
    /* 投影二 / 三：缺日期段，用 businessDate 补上。
     * 契约写明「需有 businessDate」——没有就补不出来，
     * 那时段数会不足，由下面的段数规则拒掉。 */
    if (p.startsWith('original/')) p = '原图/' + p.slice('original/'.length)
    if (businessDate) p = `${businessDate}/${p}`
  }

  const segs = p.split('/')
  if (segs.some(s => s === '')) return { ok: false, reason: '含空段' }
  if (segs.some(s => s === '.' || s === '..')) return { ok: false, reason: '含相对段' }
  if (segs.length !== 4) return { ok: false, reason: '段数不是4' }
  if (segs[1] !== '原图') return { ok: false, reason: '第二段不是原图' }
  if (businessDate && segs[0] !== businessDate) {
    return { ok: false, reason: '日期段与业务日不符' }
  }
  if (recordId !== undefined && segs[2] !== recordId) {
    return { ok: false, reason: '记录目录与事件不符' }
  }

  return { ok: true, path: p }
}

export interface PhotoListResult {
  /** 合法的，已归一 */
  ok: string[]
  /** 非法的，连理由 */
  rejected: { raw: unknown; reason: PhotoReject }[]
}

/**
 * 校验一组照片。
 *
 * **一条非法不拖垮整组**——契约对畸形下行的处置是
 * 「合法兄弟照常解析并应用」，这里对称处理。
 * 但 `rejected` 非空要让调用方知道，那会让本轮同步判为部分成功（FAILURE），
 * 不能悄悄咽下去。
 */
export function checkPhotos(
  raw: unknown, businessDate: string, recordId?: string,
): PhotoListResult {
  if (!Array.isArray(raw)) return { ok: [], rejected: [] }
  const out: PhotoListResult = { ok: [], rejected: [] }
  for (const el of raw) {
    const r = checkPhoto(el, businessDate, recordId)
    if (r.ok && r.path) out.ok.push(r.path)
    else out.rejected.push({ raw: el, reason: r.reason ?? '非字符串' })
  }
  return out
}
