/* 浸泡存档目录解析 —— compare-dryrun 与 soak-check 共用这一份
 *
 * 正式版和 dev 各存各的。写死一边的后果实测过：手册让人在正式版上浸泡，
 * 检查命令却默默读 dev，给人一个「✓ 逐条一致」。
 * **静默回退比报错更糟**——那会让人拿着 dev 的报告以为验的是正式版。
 *
 * 本文件只负责找出目录。找不到时 dir 为 null，退出码由调用方决定。
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * @param {string} [appData]
 * @returns {{ dir: string, note: string, source: 'release' | 'dev' }[]}
 */
export function archiveSearchRoots(appData = process.env['APPDATA'] ?? '') {
  return [
    { dir: join(appData, '工程记录', 'dry-run存档'), note: '正式版', source: 'release' },
    { dir: join(appData, '工程记录-dev', 'dry-run存档'), note: 'dev 版', source: 'dev' },
  ]
}

/**
 * @param {{ explicit?: string, appData?: string }} [opts]
 * @returns {{
 *   dir: string | null,
 *   note: string | null,
 *   source: 'explicit' | 'release' | 'dev' | null,
 *   fellBackToDev: boolean,
 *   otherDir: string | null,
 * }}
 */
export function findArchiveDir({ explicit, appData } = {}) {
  if (explicit) {
    return {
      dir: explicit,
      note: '（命令行指定）',
      source: 'explicit',
      fellBackToDev: false,
      otherDir: null,
    }
  }

  const roots = archiveSearchRoots(appData)
  const found = roots.filter(r => existsSync(r.dir))
  if (found.length === 0) {
    return { dir: null, note: null, source: null, fellBackToDev: false, otherDir: null }
  }

  const chosen = found[0]
  const other = found.find(r => r.source !== chosen.source)
  return {
    dir: chosen.dir,
    note: chosen.note,
    source: chosen.source,
    fellBackToDev: chosen.source === 'dev',
    otherDir: other?.dir ?? null,
  }
}

/** 找不到时由调用方打印，再自己 process.exit(1)。文案沿用 compare-dryrun 原样。 */
export function printArchiveMissing(appData = process.env['APPDATA'] ?? '') {
  console.error('两个位置都没有存档：')
  for (const r of archiveSearchRoots(appData)) console.error(`  ${r.note}  ${r.dir}`)
  console.error('  —— 浸泡还没开始。开着应用、配好同步，它每隔几分钟自己攒一轮。')
}

export const FELL_BACK_TO_DEV_WARN =
  '⚠ 正式版没有存档，用的是 dev 版；切换日的判据应当来自正式版'
