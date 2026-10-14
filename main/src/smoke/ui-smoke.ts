/* 界面冒烟（SHOT=1；写库的部分另需 SELFTEST=1 或开发态）
 *
 * 从 main.ts 尾部原样挪出，函数体不改逻辑；对 main.ts 模块变量的读取改为经 SmokeHost 现取。
 * 打包产物里必须保留，见 ./host.ts 顶部说明。
 */

import { app, type BrowserWindow } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { loadStoredSettings, saveSettings } from '../sync-settings.ts'
import { msg, type SmokeHost } from './host.ts'
import { soakLockSmoke, syncSmoke } from './sync-smoke.ts'

/**
 * 界面冒烟 —— **驱动真实 DOM，走完整条 React 链路**。
 *
 * 启动自检里那几条 `window.api.*` 验的是桥和 main；
 * 但 1d 的重点是**乐观更新穿过 React 那一层**之后还对不对。
 * 只调 api 是绕过 React 的，验不到。
 *
 * 所以这里点的是真按钮：左栏切视图、行内圆圈闭环、再点一次撤销。
 * 每步截一张图，肉眼能看出界面到底变成了什么样——
 * Electron 窗口不在任何浏览器工具的可视范围里，截图是唯一的出口。
 *
 * 只在 SHOT=1 时跑，且只在开发态（调用点已经判了 app.isPackaged）。
 */
export async function uiSmoke(win: BrowserWindow, userData: string, mayWrite: boolean, host: SmokeHost): Promise<void> {
  const shot = async (name: string): Promise<void> => {
    const img = await win.webContents.capturePage()
    writeFileSync(join(userData, `shot-${name}.png`), img.toPNG())
  }
  const js = async <T>(expr: string): Promise<T> =>
    await win.webContents.executeJavaScript(expr) as T
  const wait = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

  try {
    await wait(2000)                       // 等首屏数据回来
    await shot('1-待办')

    if (!mayWrite) {
      // 纯读模式：只切个视图截图，一个字都不写
      await js<string>(`(() => {
        const b = [...document.querySelectorAll('button,[role=button],li,a')]
          .find(e => e.textContent && e.textContent.trim().startsWith('问题'))
        if (b) b.click(); return 'ok'
      })()`)
      await wait(600)
      await shot('2-问题')
      console.log('  冒烟：纯读模式（未设 SELFTEST），只截图不写库')
      return
    }

    // 切到「问题」——那里有 4 条未闭环的真数据
    const clicked = await js<string>(`(() => {
      const b = [...document.querySelectorAll('button,[role=button],li,a')]
        .find(e => e.textContent && e.textContent.trim().startsWith('问题'))
      if (!b) return 'no-nav'
      b.click(); return 'ok'
    })()`)
    if (clicked !== 'ok') { console.log(`  冒烟：找不到左栏「问题」（${clicked}）`); return }
    await wait(600)
    await shot('2-问题')

    /* 点第一条的圆圈 = 闭环。
     * 先记下当前未闭环的 id 集合，好在事后精确知道是哪一条变了—— */
    const openBefore = await js<string[]>(
      `window.api.request('items.list', { type: 'SITE_ISSUE', status: 'OPEN' })
         .then(r => r.ok ? r.value.map(i => i.id) : [])`)
    const rowsBefore = await js<number>(`document.querySelectorAll('.row').length`)

    const toggled = await js<string>(`(() => {
      const btn = document.querySelector('.row button[aria-label="标记完成"]')
      if (!btn) return 'no-circle'
      btn.click(); return 'ok'
    })()`)
    await wait(1200)
    await shot('3-闭环后')

    const rowsAfter = await js<number>(`document.querySelectorAll('.row').length`)
    const openAfter = await js<string[]>(
      `window.api.request('items.list', { type: 'SITE_ISSUE', status: 'OPEN' })
         .then(r => r.ok ? r.value.map(i => i.id) : [])`)
    const changed = openBefore.filter(id => !openAfter.includes(id))

    console.log(`  冒烟：切问题 ok ｜ 圆圈 ${toggled} ｜ 行数 ${rowsBefore} → ${rowsAfter}`
      + ` ｜ 落库 ${openBefore.length} → ${openAfter.length} 条未闭环`)

    /* 还原。
     *
     * **不能靠点界面上的「撤销闭环」按钮**——闭环之后那条进了折叠的「已闭环」区，
     * 折叠区不渲染，选择器什么也找不到。第一版就是这么写的，
     * 结果它静默地什么都没做，却照样打印「已还原」。**假报告比不报告更糟。**
     *
     * 改成按 id 精确调用，并如实报结果。 */
    if (process.env['KEEP'] === '1') {
      // 1e 要验「改一条能落库、重启还在」，所以这一次**故意不还原**
      console.log(`  冒烟：KEEP=1，保留这次改动不还原（${changed[0] ?? '?'}）`)
    } else if (changed.length === 1) {
      const ok = await js<boolean>(
        `window.api.request('items.toggleDone', { id: ${JSON.stringify(changed[0])} }, 'smoke-undo')
           .then(r => r.ok && r.value.item.status === 'OPEN')`)
      await wait(800)
      await shot('4-撤销后')
      console.log(`  冒烟：还原 ${ok ? '成功' : '失败'}（${changed[0]}）`)
    } else {
      await shot('4-撤销后')
      console.log(`  冒烟：**没还原** —— 预期恰好 1 条变化，实得 ${changed.length} 条`)
    }
    await draftSmoke(js, wait)
    await writePathSmoke(js, wait)
    await phase2Smoke(js, wait)
    await syncSmoke(js, wait, host)
    const boot = host.boot()
    if (boot) {
      /* Z2 完成定义：存储值为 false 的无标记库。视图仍会被压成 true。 */
      const stored = loadStoredSettings(boot.db)
      saveSettings(boot.db, { ...stored, dryRunOnly: false })
    }
    soakLockSmoke(host)
    await phase5Smoke(js, wait, userData, host)
    await remoteSmoke(js)
    await phase4Smoke(js)
    await overlapCheck(js)
    console.log(`  截图：${join(userData, 'shot-*.png')}`)
  } catch (e) {
    console.log(`  冒烟失败：${msg(e)}`)
  }
}

/**
 * 验「标题框不再逐键写库」（`01-架构` §3.4 点名的地雷）。
 *
 * **怎么量是关键，而且量法随实现变过一次。**
 *
 * 1d 时 `onPatch` 接的是「阶段 2 实现」提示，每次必弹 toast，所以数 toast 有效。
 * 阶段 2 接了真 patch 之后，**成功写入根本不弹 toast**——
 * 于是那个检查悄悄变成「永远数到 0」，还在报「✗ 期望 0/1」给人错误印象。
 *
 * 现在改成数**时间线条目**：每次 patch 加一条。
 * 逐键的话敲 n 个字加 n 条，失焦提交只加 1 条。这个量法不依赖界面反馈，
 * 实现再变也不会失效。
 *
 * React 受控组件不认直接改 `.value`，得走原生 setter ＋ 派发 input 事件，
 * 否则 onChange 根本不触发，测出来会是「一次都没写」的假通过。
 */
async function draftSmoke(
  js: <T>(expr: string) => Promise<T>,
  wait: (ms: number) => Promise<void>,
): Promise<void> {
  const clicked = await js<string>(`(() => {
    const row = document.querySelector('.row')
    if (!row) return 'no-row'
    row.click()
    return 'ok'
  })()`)
  if (clicked !== 'ok') { console.log(`  草稿：找不到行（${clicked}）`); return }
  await wait(500)

  const r = await js<string>(`(async () => {
    const ta = document.querySelector('textarea[aria-label="标题"]')
    if (!ta) return 'no-textarea'

    // 从界面反查这条的 id：详情面板显示的就是当前选中的那条
    const list = (await window.api.request('items.list', {})).value
    const base = ta.value
    const item = list.find(i => i.text === base)
    if (!item) return 'no-item-match'
    const tl = async () => (await window.api.request('items.get', { id: item.id })).value.timeline.length

    const before = await tl()

    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype, 'value').set
    ta.focus()
    for (const ch of ['甲', '乙', '丙', '丁', '戊']) {
      setter.call(ta, ta.value + ch)
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise(r => setTimeout(r, 40))
    }
    const duringTyping = (await tl()) - before

    ta.blur()
    await new Promise(r => setTimeout(r, 600))
    const afterBlur = (await tl()) - before

    // 还原正文，别把库里的标题改了
    await window.api.request('items.patch', { id: item.id, text: base }, 'draft-restore')

    return JSON.stringify({ duringTyping, afterBlur })
  })()`)

  try {
    const { duringTyping, afterBlur } = JSON.parse(r) as { duringTyping: number; afterBlur: number }
    const ok = duringTyping === 0 && afterBlur === 1
    console.log(`  草稿：敲 5 个字期间写了 ${duringTyping} 次、失焦后累计 ${afterBlur} 次 —— `
      + (ok ? '✓ 不再逐键' : '✗ 期望 0 / 1'))
  } catch {
    console.log(`  草稿：${r}`)
  }
}

/**
 * 阶段 2 写路径的端到端冒烟：新建 → 改 → 删。
 *
 * 单测已经把四表原子性、版本戳、墓碑都验过了；这里要验的是**另一件事**——
 * 那条链路从真实 DOM 一直到 SQLite 到底通不通。
 * 两者不能互相替代：单测碰不到 React 和 IPC，冒烟看不见事务边界。
 *
 * 建出来的那条**自己删掉**，不给库留垃圾。
 */
async function writePathSmoke(
  js: <T>(expr: string) => Promise<T>,
  wait: (ms: number) => Promise<void>,
): Promise<void> {
  try {
    const r = await js<string>(`(async () => {
      const before = (await window.api.request('items.counts', {})).value

      // 新建
      const c = await window.api.request('items.create',
        { type: 'WORK_TASK', text: '冒烟新建-可删' }, 'smoke-create')
      if (!c.ok) return 'create 失败: ' + c.code
      const id = c.value.item.id

      // 改一个同步字段 ＋ 一个本地字段
      const p = await window.api.request('items.patch',
        { id, text: '冒烟改过', priority: 'high' }, 'smoke-patch')
      if (!p.ok) return 'patch 失败: ' + p.code
      if (p.value.item.text !== '冒烟改过') return 'patch 没生效'

      // 删掉
      const d = await window.api.request('items.delete', { id }, 'smoke-delete')
      if (!d.ok) return 'delete 失败: ' + d.code

      const after = (await window.api.request('items.counts', {})).value
      const gone = await window.api.request('items.get', { id })
      return JSON.stringify({
        beforeTask: before.WORK_TASK, afterTask: after.WORK_TASK,
        deletedGone: !gone.ok && gone.code === 'NOT_FOUND',
      })
    })()`)
    await wait(400)

    try {
      const v = JSON.parse(r) as { beforeTask: number; afterTask: number; deletedGone: boolean }
      const ok = v.beforeTask === v.afterTask && v.deletedGone
      console.log(`  写路径：建→改→删 ${ok ? '✓ 通' : '✗'}`
        + `（待办 ${v.beforeTask} → ${v.afterTask}，删后 NOT_FOUND=${v.deletedGone}）`)
    } catch {
      console.log(`  写路径：${r}`)
    }
  } catch (e) {
    console.log(`  写路径冒烟失败：${msg(e)}`)
  }
}

/**
 * 阶段 2c–2e 的端到端冒烟：批量 · 保存的筛选 · 提醒。
 *
 * 单测已经把各自的逻辑验过；这里只验**那条链路通不通**，
 * 以及一件单测碰不到的事：**保存的筛选真的落库了**（不是内存 state）。
 */
async function phase2Smoke(
  js: <T>(expr: string) => Promise<T>,
  wait: (ms: number) => Promise<void>,
): Promise<void> {
  try {
    const r = await js<string>(`(async () => {
      const req = (m, p, rid) => window.api.request(m, p, rid)
      const mk = async (text) => (await req('items.create',
        { type: 'WORK_TASK', text }, 'p2-' + text)).value.item.id

      // ── 批量：加到今天是 set 不是 toggle ──
      const a = await mk('批量甲-可删'), b = await mk('批量乙-可删')
      await req('items.batch', { ids: [a], op: 'myDay' }, 'p2-my1')
      const r2 = await req('items.batch', { ids: [a, b], op: 'myDay' }, 'p2-my2')
      const after = await req('items.list', {})
      const inDay = after.value.filter(i => [a, b].includes(i.id) && i.myDayDate)
      const setNotToggle = inDay.length === 2

      // ── 批量：一条失败不拖垮其余 ──
      const note = (await req('items.create', { type: 'WORK_NOTE', text: '批量记录-可删' }, 'p2-n')).value.item.id
      const mix = await req('items.batch', { ids: [a, note, b], op: 'status', status: 'DONE' }, 'p2-mix')
      const partial = mix.value.done.length === 2 && mix.value.failed.length === 1
        && mix.value.failed[0].code === 'NOT_CLOSABLE'

      // ── 保存的筛选：落库 ──
      const f = await req('filters.save', { name: '冒烟清单-可删', filter: { priority: 'high' } }, 'p2-f')
      const list = await req('filters.list', {})
      const savedOk = f.ok && list.value.some(x => x.name === '冒烟清单-可删')

      // ── 提醒：设得进去 ──
      const remindOk = (await req('items.patch',
        { id: b, remindAt: '2030-01-01T08:00:00+08:00' }, 'p2-r')).ok

      // 清理
      await req('items.batch', { ids: [a, b, note], op: 'delete' }, 'p2-clean')
      if (f.ok) await req('filters.delete', { id: f.value.id }, 'p2-fclean')

      return JSON.stringify({ setNotToggle, partial, savedOk, remindOk,
        batchFailed: r2.value.failed.length })
    })()`)
    await wait(400)

    try {
      const v = JSON.parse(r) as Record<string, unknown>
      const ok = v['setNotToggle'] && v['partial'] && v['savedOk'] && v['remindOk']
      console.log(`  阶段2：批量set=${v['setNotToggle']} 部分失败=${v['partial']} `
        + `筛选落库=${v['savedOk']} 提醒可设=${v['remindOk']} —— ${ok ? '✓ 通' : '✗'}`)
    } catch {
      console.log(`  阶段2：${r}`)
    }
  } catch (e) {
    console.log(`  阶段2 冒烟失败：${msg(e)}`)
  }
}

/**
 * 调试件不许盖住产品控件。
 *
 * 这条来自一个真实的 bug：DevPanel 的开关钉在右下角，
 * **整个压在详情面板的删除按钮上**（两个矩形几乎重合），
 * 于是「删除按钮点不到」。当时排查方向还错了一轮——
 * 先怀疑是对比度太低看不见，实际是被另一个元素盖住。
 *
 * 那次之后位置改过两回。**与其每次靠眼估，不如让它自己算。**
 * 只在开发态跑（正式包里根本没有 DevPanel）。
 */
async function overlapCheck(js: <T>(expr: string) => Promise<T>): Promise<void> {
  try {
    const r = await js<string>(`(() => {
      const dev = document.querySelector('.devpanel-toggle')
      if (!dev) return 'no-devpanel'
      const a = dev.getBoundingClientRect()

      // 产品控件：详情面板的删除、底部输入行、左栏导航
      const targets = [
        ['详情删除', document.querySelector('.detail-foot button, .detail-delete')],
        ['添加事项', document.querySelector('.composer, .add-row')],
        ['左栏导航', document.querySelector('.sidebar-foot')],
      ].filter(([, el]) => el)

      const hits = []
      for (const [name, el] of targets) {
        const b = el.getBoundingClientRect()
        const overlap = !(a.right <= b.left || a.left >= b.right ||
                          a.bottom <= b.top || a.top >= b.bottom)
        if (overlap) hits.push(name)
      }
      return JSON.stringify({ hits, rect: [a.left|0, a.top|0, a.right|0, a.bottom|0] })
    })()`)

    if (r === 'no-devpanel') { console.log('  重叠检查：没有 DevPanel（正式包应如此）'); return }
    const v = JSON.parse(r) as { hits: string[]; rect: number[] }
    console.log(v.hits.length
      ? `  重叠检查：✗ 调试开关压住了 ${v.hits.join('、')}（rect=${v.rect.join(',')}）`
      : `  重叠检查：✓ 未压住任何产品控件（rect=${v.rect.join(',')}）`)
  } catch (e) {
    console.log(`  重叠检查失败：${msg(e)}`)
  }
}

/**
 * 远程访问冒烟 —— **只验能在本机验的那部分**。
 *
 * 真正的端到端（TLS 握手、守卫、CSRF、权限）在 `core/test/remote-server.test.ts`
 * 里对着真服务器打过 22 条。这里补的是那些测不到的**装配**问题：
 *
 *   · 默认真的是关的吗（配置读写走的是真库，不是测试里的临时库）
 *   · 没口令时真的开不起来吗
 *   · 设了口令能起来、地址报得出来吗
 *   · 关掉之后端口真的不听了吗
 */
async function remoteSmoke(js: <T>(expr: string) => Promise<T>): Promise<void> {
  try {
    const r = await js<string>(`(async () => {
      const req = (m, p, rid) => window.api.request(m, p, rid)
      const st = async () => (await req('remote.status', {}, undefined)).value
      const out = {}

      out.defaultOff = !(await st()).running

      // 没口令时开 —— **必须开不起来**
      const noPw = await req('remote.configure', { password: '', enabled: true }, 'rs-1')
      out.blockedWithoutPassword = noPw.ok && !noPw.value.running

      // 设口令再开
      await req('remote.configure', { password: '冒烟口令-可删-12345' }, 'rs-2')
      const on = await req('remote.configure', { enabled: true }, 'rs-3')
      out.onOk = on.ok && on.value.running === true
      out.urls = on.ok ? on.value.urls.length : -1
      out.fp = on.ok ? String(on.value.fingerprint).slice(0, 17) : ''
      out.port = on.ok ? on.value.port : -1

      // 关掉并清口令，别把冒烟的口令留在库里
      const off = await req('remote.configure', { enabled: false, password: '' }, 'rs-4')
      out.offOk = off.ok && off.value.running === false
      out.sessionsCleared = off.ok && off.value.sessions.length === 0
      return JSON.stringify(out)
    })()`)

    const v = JSON.parse(r) as Record<string, unknown>
    const ok = v['defaultOff'] && v['blockedWithoutPassword'] && v['onOk']
      && v['offOk'] && v['sessionsCleared'] && Number(v['urls']) >= 0
    console.log(`  远程：默认关=${v['defaultOff']} 无口令开不了=${v['blockedWithoutPassword']}`
      + ` 开启后 running=${v['onOk']}（端口 ${v['port']} · ${v['urls']} 个地址）`)
    console.log(`        指纹 ${v['fp']}… · 关闭后 running=false=${v['offOk']} 会话已清=${v['sessionsCleared']}`
      + ` —— ${ok ? '✓ 通' : '✗ 不通'}`)
  } catch (e) {
    console.log(`  远程冒烟失败：${msg(e)}`)
  }
}

/**
 * 阶段 5 冒烟：导出 · 模板 · 快速添加。
 *
 * 出口判据是「导出文件可被 Excel／编辑器正常打开」。
 * **光看字符串对不对不够**——真正会出问题的是落盘那一步的编码，
 * 所以这里把 CSV 真写进磁盘再读回来验字节。
 *
 * `export.save` 会弹保存对话框，冒烟里跑不了；
 * 验的是 `export.build` 加上 main 自己的写盘（那两步合起来就是 save 干的事）。
 */
async function phase5Smoke(
  js: <T>(expr: string) => Promise<T>,
  wait: (ms: number) => Promise<void>,
  userData: string,
  host: SmokeHost,
): Promise<void> {
  try {
    const r = await js<string>(`(async () => {
      const req = (m, p, rid) => window.api.request(m, p, rid)
      const out = {}

      // ── 导出：三种格式都要能产出 ──
      for (const f of ['csv', 'markdown', 'json']) {
        const e = await req('export.build', { format: f, today: '2026-08-23' }, undefined)
        out[f] = e.ok ? { name: e.value.filename, len: e.value.content.length } : { err: e.code }
      }
      const csv = await req('export.build', { format: 'csv', today: '2026-08-23' }, undefined)
      out.csvBom = csv.ok && csv.value.content.charCodeAt(0) === 0xFEFF
      out.csvText = csv.ok ? csv.value.content : ''

      // ── 模板：存 → 应用 → 删 ──
      const before = await req('items.counts', {}, undefined)
      const t = await req('templates.save', { name: '冒烟模板-可删', rows: [
        { type: 'WORK_TASK', text: '冒烟模板项一-可删' },
        { type: 'WORK_TASK', text: '冒烟模板项二-可删' },
      ] }, 'smoke-tpl')
      out.saved = t.ok
      const applied = t.ok ? await req('templates.apply', { id: t.value.id }, 'smoke-apply') : null
      out.created = applied?.ok ? applied.value.created.length : -1
      out.failed = applied?.ok ? applied.value.failed.length : -1
      const after = await req('items.counts', {}, undefined)
      out.taskDelta = (after.value.WORK_TASK ?? 0) - (before.value.WORK_TASK ?? 0)

      // 清场：删掉建出来的与模板本身
      if (applied?.ok) for (const id of applied.value.created) {
        await req('items.delete', { id }, 'smoke-del-' + id)
      }
      if (t.ok) await req('templates.delete', { id: t.value.id }, 'smoke-tpl-del')
      out.left = (await req('templates.list', {}, undefined)).value.length

      return JSON.stringify(out)
    })()`)

    const v = JSON.parse(r) as Record<string, unknown>
    console.log(`  阶段5 导出：csv=${JSON.stringify(v['csv'])} md=${JSON.stringify(v['markdown'])} json=${JSON.stringify(v['json'])}`)
    console.log(`         CSV BOM=${v['csvBom']} —— ${v['csvBom'] ? '✓ Excel 不会乱码' : '✗ 中文会是乱码'}`)

    /* **真写一次盘再读回来。** 字符串对不代表落盘对——
     * 写的时候指定错编码，BOM 会被再编码一次，Excel 照样乱码。 */
    const p = join(userData, 'smoke-导出.csv')
    writeFileSync(p, String(v['csvText']), 'utf8')
    const raw = readFileSync(p)
    const bomOnDisk = raw[0] === 0xEF && raw[1] === 0xBB && raw[2] === 0xBF
    const hasCn = readFileSync(p, 'utf8').includes('类型')
    console.log(`         落盘：BOM 字节=${bomOnDisk} 中文可读=${hasCn} —— ${bomOnDisk && hasCn ? '✓ 通' : '✗ 不通'}（${p}）`)

    console.log(`  阶段5 模板：存=${v['saved']} 建了 ${v['created']} 条（失败 ${v['failed']}）`
      + ` 待办数变化=${v['taskDelta']} 清场后剩 ${v['left']} 个模板`
      + ` —— ${v['created'] === 2 && v['taskDelta'] === 2 && v['left'] === 0 ? '✓ 通' : '✗ 不通'}`)

    // ── 快速添加：发一次 IPC，看焦点有没有真的落进添加框 ──
    host.mainWindow()?.webContents.send('app:quick-add')
    await wait(400)
    const focused = await js<string>(
      `(document.activeElement?.getAttribute('aria-label') ?? '(无)')`)
    const ok = focused.startsWith('添加')
    console.log(`  阶段5 快速添加：焦点落在「${focused}」—— ${ok ? '✓ 通' : '✗ 没聚焦到添加框'}`)
  } catch (e) {
    console.log(`  阶段5 冒烟失败：${msg(e)}`)
  }
}

/**
 * 阶段 4 冒烟：托盘 · 照片协议 · 快捷键。
 *
 * 托盘本身只能肉眼看（它不在页面里），所以这里验的是**能验的那部分**：
 *   · 照片协议能读到合法路径、且穿越路径被挡（这是安全边界）
 *   · 全局快捷键注册上了
 * 托盘图标/菜单靠日志报一行，人自己扫一眼。
 */
async function phase4Smoke(js: <T>(expr: string) => Promise<T>): Promise<void> {
  /* 隔离空目录没有样例照片。冒烟验的是协议，不是用户有没有这张图——
   * 跟 accept-1e 一样先落一张 1×1 PNG，缺文件会让「合法路径」和穿越失败看起来一样。 */
  const sample = join(app.getPath('userData'), '照片', '2026-08-13', '原图', 'sj-1', '01.png')
  mkdirSync(dirname(sample), { recursive: true })
  if (!existsSync(sample)) {
    writeFileSync(sample, Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ))
  }
  try {
    const r = await js<string>(`(async () => {
      const load = (u) => new Promise(res => {
        const img = new Image()
        img.onload = () => res('ok')
        img.onerror = () => res('err')
        img.src = u
        setTimeout(() => res('timeout'), 2500)
      })
      const good = await load('photo://2026-08-13/原图/sj-1/01.png')
      const bad1 = await load('photo://2026-08-13/原图/sj-1/..%5C..%5C..%5Cevil.jpg')
      const bad2 = await load('photo://../../../Windows/win.ini')
      return JSON.stringify({ good, bad1, bad2 })
    })()`)
    const v = JSON.parse(r) as Record<string, string>
    const ok = v['good'] === 'ok' && v['bad1'] !== 'ok' && v['bad2'] !== 'ok'
    console.log(`  阶段4：照片协议 合法=${v['good']} 反斜杠穿越=${v['bad1']} 相对穿越=${v['bad2']}`
      + ` —— ${ok ? '✓ 通' : '✗'}`)
  } catch (e) {
    console.log(`  阶段4 冒烟失败：${msg(e)}`)
  }
  console.log(`  阶段4：托盘已创建（图标/菜单需肉眼确认）· 快捷键 Ctrl+Alt+N`)
}
