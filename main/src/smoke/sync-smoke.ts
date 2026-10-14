/* 同步相关的冒烟与诊断：同步冒烟（SHOT）、写闸钉死（SHOT）、同步诊断（SYNCCHECK=1）
 *
 * 从 main.ts 尾部原样挪出，函数体不改逻辑；对 main.ts 模块变量的读取改为经 SmokeHost 现取。
 * 打包产物里必须保留，见 ./host.ts 顶部说明。
 */

import { safeStorage } from 'electron'
import { summarize } from '@core/sync/engine.ts'
import { META_CUTOVER_IMPORT_AT_MS, META_SOAK_IMPORT_AT_MS } from '@core/sync/write-gate.ts'
import { isConfigured, loadSettings, loadStoredSettings, saveSettings } from '../sync-settings.ts'
import { msg, type SmokeBoot, type SmokeHost } from './host.ts'

/**
 * 阶段 3d 冒烟：同步配置 ＋ 试跑。
 *
 * **不连真云盘**——起一个本机假 WebDAV，把配置指过去。
 * 验的是三件单测碰不到的事：
 *   · 凭据经 safeStorage 加密后能存能取（那是 Electron API，core 里测不到）
 *   · `sync.configure` / `sync.runNow` 的 local-only 权限真的挂上了
 *   · 试跑（dry-run）走完全程且**一个 PUT 都不发**
 */
export async function syncSmoke(
  js: <T>(expr: string) => Promise<T>,
  wait: (ms: number) => Promise<void>,
  host: SmokeHost,
): Promise<void> {
  const http = await import('node:http')
  const files = new Map<string, string>()
  const puts: string[] = []

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      const p = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
      if (req.method === 'PUT') { puts.push(p); files.set(p, Buffer.concat(chunks).toString('utf8')); res.writeHead(201); res.end(''); return }
      const v = files.get(p)
      if (v === undefined) { res.writeHead(404); res.end(''); return }
      res.writeHead(200); res.end(v)
    })
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port

  // 放一份上行进去
  files.set('/smoke/上行.json', JSON.stringify({
    schema_version: '1.0', protocol_version: '1.1',
    capabilities: {
      canonical_three_types: true, canonical_three_statuses: true,
      field_presence: true, tombstones: true, downlink_ack_v1: true,
    },
    generated_at: 'x',
    items: [{
      id: 'sj-smoke-可删', canonical_type: 'WORK_TASK', canonical_status: 'OPEN',
      text: '同步冒烟-可删', business_date: '2026-08-23',
      created_at_ms: 1, updated_at_ms: 1, status_updated_at_ms: 1, created_by: 'sj',
    }],
    recent_closed: [],
  }))

  try {
    const r = await js<string>(`(async () => {
      const req = (m, p, rid) => window.api.request(m, p, rid)

      // 存配置（含密码 —— 走 safeStorage 加密）
      const cfg = await req('sync.configure', {
        enabled: true, baseUrl: 'http://127.0.0.1:${port}', dir: '/smoke',
        user: 'u', password: 'p', intervalMinutes: 0,
      }, 'smoke-cfg')
      if (!cfg.ok) return 'configure 失败: ' + cfg.code

      // 读回来：**密码只该回一个「有没有」，不回明文**
      const got = await req('sync.settings', {}, undefined)
      const leaked = JSON.stringify(got.value).includes('"p"')
      const hasPw = got.value.hasPassword === true

      // 试跑：dry-run
      const dry = await req('sync.runNow', { dryRun: true }, 'smoke-dry')

      /* **写闸的真机回归。** 闸开着的时候，「真跑」也必须一个字节都不写——
       * 这条守的是那个实际存在过的洞：定时 tick 传的就是 dryRun:false。 */
      await req('sync.configure', { dryRunOnly: true }, 'smoke-gate-on')
      const gated = await req('sync.runNow', { dryRun: false }, 'smoke-gated')

      /* 顺带验「不传就是不改」：这次 configure 完全没提 dryRunOnly，
       * 它必须还是 true —— 被顺手重置成 false 就等于闸没了。 */
      const keep = await req('sync.configure', { intervalMinutes: 0 }, 'smoke-keep')

      return JSON.stringify({
        hasPw, leaked,
        dryOk: dry.ok, dryMsg: dry.ok ? dry.value.lastSummary : dry.code,
        gatedOk: gated.ok, gatedMsg: gated.ok ? gated.value.lastSummary : gated.code,
        keptGate: keep.ok ? keep.value.dryRunOnly : 'configure 失败',
      })
    })()`)
    await wait(500)

    try {
      const v = JSON.parse(r) as Record<string, unknown>
      const putsWhileGated = puts.length
      console.log(`  同步：密码已存=${v['hasPw']} 明文泄漏=${v['leaked']}`)
      console.log(`        试跑 → ${String(v['dryMsg']).slice(0, 60)}`)
      console.log(`        闸开着的「真跑」 → ${String(v['gatedMsg']).slice(0, 60)}`)
      console.log(`        写闸：PUT ${putsWhileGated} 次 —— ${putsWhileGated === 0 ? '✓ 一个字节都没写' : '✗ 闸漏了！'}`)
      console.log(`        不传就是不改：dryRunOnly 仍为 ${String(v['keptGate'])} —— ${v['keptGate'] === true ? '✓' : '✗ 被重置了'}`)

      /* 对照组：闸关掉，同一条路径必须真的写上去。
       * **没有这一条，上面那个 0 可能只是「本来就没东西发」。**
       * S2 之后没 `cutover_import_at_ms` 的库关不掉闸，所以这里临时打上标记，
       * finally 里按进函数前的值还原——别当成闸自己开了。 */
      const db = host.boot()?.db
      const hadCutover = db?.get<{ v: string }>(
        'SELECT v FROM meta WHERE k = ?', META_CUTOVER_IMPORT_AT_MS)
      try {
        if (db) {
          db.run('INSERT INTO meta (k,v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
            META_CUTOVER_IMPORT_AT_MS, '1')
        }
        console.log('        对照组：临时写入 cutover_import_at_ms（否则未导入的库关不掉闸）')
        await js<unknown>(`window.api.request('sync.configure', { dryRunOnly: false }, 'smoke-gate-off')`)
        await js<unknown>(`window.api.request('sync.runNow', { dryRun: false }, 'smoke-open')`)
        await wait(600)
        const opened = puts.length - putsWhileGated
        console.log(`        对照组（闸关掉）：PUT ${opened} 次 —— ${opened > 0 ? '✓ 闸是唯一的差别' : '✗ 关了闸也没写，这个检查没意义'}`)
      } finally {
        if (db) {
          db.run('DELETE FROM meta WHERE k = ?', META_CUTOVER_IMPORT_AT_MS)
          if (hadCutover) {
            db.run('INSERT INTO meta (k,v) VALUES (?, ?)', META_CUTOVER_IMPORT_AT_MS, hadCutover.v)
          }
        }
      }
    } catch {
      console.log(`  同步：${r}`)
    }

    /* 清场。**dryRunOnly 一定要恢复成 true**——
     * 冒烟把闸关掉了，留着不恢复的话下次启动就是可写状态。 */
    await js<unknown>(`window.api.request('sync.configure', { enabled: false, user: '', password: '', dryRunOnly: true }, 'smoke-cfg2')`)
    await js<unknown>(`window.api.request('items.delete', { id: 'sj-smoke-可删' }, 'smoke-del')`)
  } catch (e) {
    console.log(`  同步冒烟失败：${msg(e)}`)
  } finally {
    server.close()
  }
}

/**
 * 诊断：跑一轮试跑并把明细打出来。
 *
 * **两条硬约束**：
 *
 * 1. **闸关着就拒跑。** 这是个可以被脚本、被定时任务调起来的东西——
 *    无人值守的时候写云盘，是这个项目里后果最重的一类错。
 *    宁可什么都不做，也不能在没人看着的时候写。
 * 2. **只打统计，不打内容。** 事项正文里有工地上的真实信息，
 *    诊断输出会被贴进聊天、贴进工单。id 也只打前缀。
 */
export async function syncCheck(boot: SmokeBoot): Promise<void> {
  const s = loadSettings(boot.db)
  console.log('\n══ 同步诊断（只读） ══')
  console.log(`  云盘   ${s.baseUrl}${s.dir}`)
  console.log(`  配置齐 ${isConfigured(s)} · 写闸 dryRunOnly=${s.dryRunOnly}`)

  if (!s.dryRunOnly) {
    /* 见上面第 1 条。**不是提醒，是拒绝执行。** */
    console.log('  ✗ 写闸是关的 —— 拒绝在无人值守时跑。先把 dryRunOnly 打开。')
    return
  }
  if (!isConfigured(s)) {
    /* **说清是哪一项缺**。「配置不齐」三个字看不出是没开开关、
     * 还是账号空着、还是密码解不开——而这三种的处置完全不同。
     * 密码那一项尤其要分辨：**存着密文但解不开**（换了 Windows 用户、
     * 拷过库、safeStorage 不可用）和「压根没存过」表现一样。 */
    const enc = safeStorage.isEncryptionAvailable()
    const hasCipher = !!boot.db.get<{ v: string }>(
      "SELECT v FROM meta WHERE k = 'sync_password_enc'")?.v
    console.log('  ✗ 配置不齐：'
      + [
        s.enabled ? null : '同步开关没开',
        s.baseUrl ? null : '云盘地址空',
        s.user ? null : '账号空',
        s.password ? null : (hasCipher
          ? `密码密文在库里但解不开（safeStorage 可用=${enc}）—— 多半是换了 Windows 用户或拷过库，需要重新输一次`
          : '没存过密码'),
      ].filter(Boolean).join(' · '))
    return
  }

  const r = await boot.sync.runNow({ dryRun: true })
  if (!r) { console.log('  ✗ 没跑起来'); return }

  console.log(`\n  结果   ${summarize(r)}`)
  const i = r.ingest
  if (i) {
    console.log(`  摄取   新增 ${i.inserted} · 更新 ${i.updated} · 跳过 ${i.skipped}`
      + ` · 墓碑 ${i.tombstoned} · 对端关系 ${i.counterparts}`)
    const reasons = Object.entries(i.skipReasons)
    if (reasons.length) {
      console.log('  跳过原因：')
      for (const [why, n] of reasons.sort((a, b) => b[1] - a[1])) console.log(`     ${n} 条  ${why}`)
    }
    if (i.photoRejects) console.log(`  ⚠ 照片被拒 ${i.photoRejects} 条`)
    if (i.malformed.length) {
      console.log(`  ⚠ 畸形 ${i.malformed.length} 条，前 5 条理由：`)
      for (const m of i.malformed.slice(0, 5)) console.log(`     ${m.id.slice(0, 12)}… ${m.reason}`)
    }
  }
  if (r.downlink) {
    const kinds: Record<string, number> = {}
    for (const e of r.downlink.envelope.events) kinds[e.event] = (kinds[e.event] ?? 0) + 1
    console.log(`  本该发 ${r.downlink.envelope.events.length} 条 ${JSON.stringify(kinds)}`
      + (r.downlink.gated.length ? ` · 被能力门控挡下 ${r.downlink.gated.length} 条` : ''))
  }
  for (const e of r.errors) console.log(`  · ${e}`)
  console.log('══ 完 ══\n')
}

/**
 * 写闸钉死 —— **这一条只能在 main 里验**（renderer 没有裸 SQL，塞不进标记）。
 *
 * S2 之后的真实性质：soak 标记强制只试跑；拔掉 soak 但没有
 * `cutover_import_at_ms` 仍然强制；补上切换标记之后才按配置走。
 *
 * 验的是组合，不是断言里那一行：存 false 也照样被压成 true。
 */
export function soakLockSmoke(host: SmokeHost): void {
  const boot = host.boot()
  if (!boot) return
  const db = boot.db
  const hadSoak = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_SOAK_IMPORT_AT_MS)
  const hadCutover = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_CUTOVER_IMPORT_AT_MS)
  const before = loadStoredSettings(db)
  try {
    db.run('INSERT INTO meta (k,v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
      META_SOAK_IMPORT_AT_MS, '1')
    saveSettings(db, { ...before, dryRunOnly: false })
    const withSoak = loadSettings(db).dryRunOnly

    db.run('DELETE FROM meta WHERE k = ?', META_SOAK_IMPORT_AT_MS)
    db.run('DELETE FROM meta WHERE k = ?', META_CUTOVER_IMPORT_AT_MS)
    const soakGoneNoCutover = loadSettings(db).dryRunOnly

    db.run('INSERT INTO meta (k,v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
      META_CUTOVER_IMPORT_AT_MS, '1')
    const withCutover = loadSettings(db).dryRunOnly

    console.log(`  写闸：soak 标记在、存 false → dryRunOnly=${withSoak} —— ${withSoak ? '✓ 钉死了' : '✗ 没钉住'}`)
    console.log(`        拔掉 soak、无 cutover → ${soakGoneNoCutover} —— ${soakGoneNoCutover ? '✓ 仍钉死（浸泡态）' : '✗ 不该放行'}`)
    console.log(`        补上 cutover → ${withCutover} —— ${withCutover === false ? '✓ 按配置解开' : '✗ 仍锁着'}`)
  } catch (e) {
    console.log(`  写闸冒烟失败：${msg(e)}`)
  } finally {
    db.run('DELETE FROM meta WHERE k = ?', META_SOAK_IMPORT_AT_MS)
    db.run('DELETE FROM meta WHERE k = ?', META_CUTOVER_IMPORT_AT_MS)
    if (hadSoak) {
      db.run('INSERT INTO meta (k,v) VALUES (?, ?)', META_SOAK_IMPORT_AT_MS, hadSoak.v)
    }
    if (hadCutover) {
      db.run('INSERT INTO meta (k,v) VALUES (?, ?)', META_CUTOVER_IMPORT_AT_MS, hadCutover.v)
    }
    saveSettings(db, before)
    const soakNow = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_SOAK_IMPORT_AT_MS)
    const cutoverNow = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_CUTOVER_IMPORT_AT_MS)
    const restored = (soakNow?.v ?? null) === (hadSoak?.v ?? null)
      && (cutoverNow?.v ?? null) === (hadCutover?.v ?? null)
    const storedNow = loadStoredSettings(db).dryRunOnly
    console.log(`        还原后两个标记复原 —— ${restored ? '✓' : '✗ 留了痕迹'}`)
    console.log(`        存储 dryRunOnly=${storedNow} —— ${storedNow === before.dryRunOnly ? '✓ 与进函数前相同' : '✗ 被改写了'}`)
  }
}
