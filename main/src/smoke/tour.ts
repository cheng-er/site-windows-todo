/* 界面巡览（TOUR=1）：走一遍主要界面并截图，只截图不写库。
 *
 * 从 main.ts 尾部原样挪出，函数体不改逻辑。
 */

import type { BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { msg } from './host.ts'

/**
 * 界面巡览 —— 阶段 2f 的目验取证。
 *
 * 「目验对标稿」这条验收标准没法自动化：**像不像对标稿只有人眼能判**。
 * 但「把界面走一遍、每屏留一张图」可以自动化，而且比手工点更可靠——
 * 手工点会漏屏、会忘了截、会在不同时间截出不同状态。
 *
 * 跑法：`TOUR=1 npm run dev`，图落在 <userData>	our-*.png。
 * **只截图，不写库。**
 */
export async function uiTour(win: BrowserWindow, userData: string): Promise<void> {
  const shot = async (name: string): Promise<void> => {
    const img = await win.webContents.capturePage()
    writeFileSync(join(userData, `tour-${name}.png`), img.toPNG())
    console.log(`  巡览 · ${name}`)
  }
  const js = async <T>(expr: string): Promise<T> =>
    await win.webContents.executeJavaScript(expr) as T
  const wait = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

  /** 按可见文字点一个元素 */
  const clickText = async (text: string, sel = 'button,[role=button],li,a'): Promise<boolean> =>
    await js<boolean>(`(() => {
      const e = [...document.querySelectorAll(${JSON.stringify(sel)})]
        .find(x => x.textContent && x.textContent.trim().startsWith(${JSON.stringify(text)}))
      if (!e) return false
      e.click(); return true
    })()`)

  try {
    await wait(2200)
    await shot('01-待办')

    for (const [nav, name] of [['问题', '02-问题'], ['记录', '03-记录'], ['全部', '04-全部']] as const) {
      if (await clickText(nav, '.nav-item, .nav-item *')) { await wait(500); await shot(name) }
    }

    // 详情：问题（分类 / 严重度槽位）
    await clickText('问题', '.nav-item, .nav-item *')
    await wait(400)
    await js<boolean>(`(() => { const r = document.querySelector('.row'); if (r) { r.click(); return true } return false })()`)
    await wait(600)
    await shot('05-详情-问题')

    // 详情：待办（步骤 / 重复 / 提醒槽位）
    await clickText('待办', '.nav-item, .nav-item *')
    await wait(400)
    await js<boolean>(`(() => {
      const d = [...document.querySelectorAll('.group-head, .section-head, summary')]
        .find(x => x.textContent && x.textContent.includes('已闭环'))
      if (d) d.click()
      return true
    })()`)
    await wait(400)
    await js<boolean>(`(() => { const r = document.querySelector('.row'); if (r) { r.click(); return true } return false })()`)
    await wait(600)
    await shot('06-详情-待办')

    // 批量模式
    await clickText('问题', '.nav-item, .nav-item *')
    await wait(400)
    if (await clickText('多选')) {
      await wait(300)
      /* 多选模式下**点整行就是勾选**（ItemRow 的 click 在 selecting 时走 onCheck），
       * 没有独立的 checkbox 元素。第一版找 input[type=checkbox] 什么也没勾上，
       * 截出来的图里批量操作条根本没出现——而那正是这一屏要看的东西。 */
      await js<boolean>(`(() => {
        const rows = [...document.querySelectorAll('.row')]
        rows.slice(0, 2).forEach(r => r.click())
        return true
      })()`)
      await wait(400)
      await shot('07-批量')
      await clickText('退出多选')
      await wait(300)
    }

    // 筛选弹层
    if (await clickText('筛选')) { await wait(400); await shot('08-筛选') 
      await js<boolean>(`(() => { document.body.click(); return true })()`); await wait(300) }

    for (const [nav, name] of [['日历', '09-日历'], ['统计', '10-统计'], ['设置', '11-设置']] as const) {
      if (await clickText(nav, '.sidebar-foot button, .sidebar-foot *')) {
        await wait(700); await shot(name)
      }
    }

    console.log(`  巡览完成：${join(userData, 'tour-*.png')}`)
  } catch (e) {
    console.log(`  巡览失败：${msg(e)}`)
  }
}
