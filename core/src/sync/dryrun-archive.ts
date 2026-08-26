/* dry-run 存档 —— 阶段 6 逐日比对的原料
 *
 * 阶段 6 的出口判据是「连续 N 天零差异」，比的是
 * **新版「本该写什么」 vs 老 C# 版「实际写了什么」**。
 *
 * 引擎那边已经为此留好了口子（`engine.ts` 的 dry-run 分支特意保留组装结果），
 * 但**调度器原先把它扔了**——只把 `summarize()` 那一行摘要留在状态里。
 * 摘要比对不出差异：浸泡跑一个月，产出的是一堆「成功」的日志，
 * 而不是「零差异」这个结论。
 *
 * 所以这里把每一轮的两份 JSON 都落盘，比对交给 `build/compare-dryrun.mjs` 离线做。
 *
 * **它住在 core 而不是 main**：只用 node: 内置模块、目录由调用方传进来，
 * 没有一处碰 Electron。放这儿是为了能被 `node --test` 直接测——
 * 一个「存档」模块如果没测，坏了也不会有人发现，浸泡跑完才知道什么都没留下。
 *
 * ## 三条设计约束
 *
 * 1. **存档失败绝不能让同步失败。** 磁盘满、目录被占、权限不对都可能发生，
 *    而这只是取证，不是主线。全部吞掉，只打日志。
 * 2. **重复轮不写。** 默认 2 分钟一轮，30 天就是两万多个文件，
 *    其中绝大多数内容完全一样（没人改东西的时段）。按内容去重，
 *    只在「拟发或云上任一有变化」时留一份。
 * 3. **`actual` 为 null 要如实记下来。** 那表示这一轮没取到对照
 *    （云上还没有 `下行.json`、或者网络断了）。比对脚本必须能区分
 *    「比过了，一样」和「根本没得比」——把后者算成零差异是谎报。
 */

import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 存档保留天数。超过就删——这是取证材料，不是备份。 */
const KEEP_DAYS = 30

export interface ArchiveInput {
  dir: string
  nowMs: number
  /** 新版本该写上去的下行信封 */
  proposed: unknown
  /** 云上现有的那份（老版写的）。取不到就是 null，**如实记录**。 */
  actual: unknown
  /**
   * 这一轮摄取了什么。**存档只有「本该发什么」是不够的**——
   * 浸泡期真正会变的是「手机传上来的东西怎么被应用的」，
   * 而那半边原先一行都没留，出问题只能回头翻库。
   */
  ingest?: unknown
  /**
   * 手机传上来的那份**原文**。
   *
   * `ingest` 记的是「怎么被应用的」，这一项记的是「收到的是什么」。
   * 2026-08-26 查照片同步时吃过亏：跳过原因拿得到，
   * 却回答不了「上行里到底有没有 photos 键」——而那是唯一要紧的一句。
   */
  uplink?: unknown
}

export interface ArchiveRecord {
  at: string
  atMs: number
  proposed: unknown
  /** null = 这一轮没取到对照，不是「空的下行」 */
  actual: unknown
  ingest?: unknown
  uplink?: unknown
}

/**
 * 落一份存档。**永不抛**。
 *
 * @returns 写了就返回文件路径；因去重跳过或出错返回 null。
 */
export async function archiveDryRun(input: ArchiveInput): Promise<string | null> {
  try {
    const rec: ArchiveRecord = {
      at: localStamp(input.nowMs),
      atMs: input.nowMs,
      proposed: input.proposed,
      actual: input.actual,
      ingest: input.ingest,
      uplink: input.uplink,
    }
    const body = JSON.stringify(rec, null, 1)

    /* 去重的指纹只算内容，**不含任何时间戳**——否则每一轮都「变了」。
     *
     * 原来只想着排掉这条记录自己的 `at`，**漏了信封里的 `generated_at`**
     * ——那是 `isoOf(nowMs())`，每轮必变，于是去重从来没生效过：
     * 实测 3 小时写了 112 份，内容全都一样。按 2 分钟一轮算，
     * 30 天就是两万多个文件，而它们本该折叠成几十份。
     *
     * 教训是一般性的：**「排掉时间戳」得把嵌套结构里的也排掉**，
     * 只看最外层不够。 */
    const fp = createHash('sha256')
      .update(JSON.stringify({
        p: stripVolatile(input.proposed),
        a: stripVolatile(input.actual),
        i: input.ingest,
        /* **上行也必须 stripVolatile。** 它同样带每轮必变的 `generated_at`，
         * 直接进指纹的话去重立刻失效——就是上面注释里那个「3 小时 112 份」。 */
        u: stripVolatile(input.uplink),
      }))
      .digest('hex')

    mkdirSync(input.dir, { recursive: true })
    const fpFile = join(input.dir, '.last-fingerprint')
    try {
      if (readFileSync(fpFile, 'utf8') === fp) return null      // 与上一轮一模一样，不留
    } catch { /* 没有指纹文件 = 第一次，照写 */ }

    const day = rec.at.slice(0, 10)
    const dayDir = join(input.dir, day)
    mkdirSync(dayDir, { recursive: true })
    const file = join(dayDir, `${rec.at.slice(11).replace(/:/g, '')}.json`)
    writeFileSync(file, body, 'utf8')
    writeFileSync(fpFile, fp, 'utf8')

    prune(input.dir)
    return file
  } catch (e) {
    /* 取证坏了不能拖垮主线。但**要出声**——
     * 悄悄不存档的后果是浸泡跑完才发现什么都没留下。 */
    console.warn(`  dry-run 存档失败（不影响同步）：${e instanceof Error ? e.message : String(e)}`)
    return null
  }
}

/**
 * 去掉信封里每轮必变的字段，只留下「内容」。
 *
 * 目前只有 `generated_at` 一个。**单独拆成函数而不是内联**，
 * 是因为将来信封再加一个时间戳字段时，改这里一处就够——
 * 内联的话很容易只改了 proposed 那一半。
 */
function stripVolatile(env: unknown): unknown {
  if (env === null || typeof env !== 'object') return env
  const { generated_at: _ignored, ...rest } = env as Record<string, unknown>
  return rest
}

/** 本地时间的 `YYYY-MM-DD HH:MM:SS`。业务日是本地概念，这里不碰 UTC。 */
function localStamp(ms: number): string {
  const d = new Date(ms)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
    + `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** 只保留最近 KEEP_DAYS 个日期目录。**按名字排序**——`YYYY-MM-DD` 字典序即时序。 */
function prune(root: string): void {
  const days = readdirSync(root, { withFileTypes: true })
    .filter(e => e.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(e.name))
    .map(e => e.name)
    .sort()
  for (const d of days.slice(0, Math.max(0, days.length - KEEP_DAYS))) {
    rmSync(join(root, d), { recursive: true, force: true })
  }
}
