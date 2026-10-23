/* RPC 边界 —— 这是安全边界，不是便利层
 *
 * 前提：**TS 类型在运行时已经没了。** renderer（以及阶段 4 的远程浏览器）
 * 能往 `request()` 里塞任何东西。下面每一条都是「塞了脏东西会怎样」。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, countRows } from './helpers.ts'
import { RpcError, METHODS } from '../src/rpc.ts'

const expectCode = (fn: () => unknown, code: string) => {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof RpcError, `应抛 RpcError，实际 ${e}`)
    assert.equal(e.code, code)
    return true
  })
}

describe('未知方法', () => {
  test('不在白名单里一律拒', () => {
    const h = makeHarness()
    for (const m of ['items.drop', 'eval', '', 'constructor', '__proto__', 'toString']) {
      expectCode(() => h.rpc.dispatch(m, {}), 'UNKNOWN_METHOD')
    }
  })

  test('非字符串的 method 也拒', () => {
    const h = makeHarness()
    for (const m of [null, undefined, 42, {}, ['items.list']]) {
      expectCode(() => h.rpc.dispatch(m, {}), 'UNKNOWN_METHOD')
    }
  })

  test('原型链上的属性不算已注册', () => {
    // 用 Object.hasOwn 而不是 `in`，否则 'toString' 会被当成存在的方法
    const h = makeHarness()
    expectCode(() => h.rpc.dispatch('hasOwnProperty', {}), 'UNKNOWN_METHOD')
  })
})

describe('参数校验', () => {
  test('缺必填字段', () => {
    const h = makeHarness()
    expectCode(() => h.rpc.dispatch('items.toggleDone', {}), 'BAD_PARAMS')
  })

  test('类型不对', () => {
    const h = makeHarness()
    for (const bad of [{ id: 42 }, { id: null }, { id: {} }, { id: ['x'] }, { id: '' }]) {
      expectCode(() => h.rpc.dispatch('items.toggleDone', bad), 'BAD_PARAMS')
    }
  })

  test('枚举外的值', () => {
    const h = makeHarness()
    const id = h.seed()
    for (const s of ['done', 'DELETED', '已闭环', 1, null]) {
      expectCode(() => h.rpc.dispatch('items.setStatus', { id, status: s }), 'BAD_PARAMS')
    }
  })

  test('多余字段被拒，不是被忽略', () => {
    /* 「忽略未知键」看着宽容，实际是坑：前端把 statusUpdatedAtMs 塞进来，
     * 被静默丢掉，然后没人知道为什么那个值没生效。 */
    const h = makeHarness()
    const id = h.seed()
    expectCode(() => h.rpc.dispatch('items.toggleDone', { id, statusUpdatedAtMs: 999 }), 'BAD_PARAMS')
    expectCode(() => h.rpc.dispatch('items.list', { type: 'WORK_TASK', limit: 10 }), 'BAD_PARAMS')
  })

  test('params 是数组或标量而非对象', () => {
    const h = makeHarness()
    for (const bad of [[], ['x'], 'id', 42, true]) {
      expectCode(() => h.rpc.dispatch('items.toggleDone', bad), 'BAD_PARAMS')
    }
  })

  test('超长字符串被拦', () => {
    const h = makeHarness()
    expectCode(() => h.rpc.dispatch('items.toggleDone', { id: 'x'.repeat(200) }), 'BAD_PARAMS')
    expectCode(() => h.rpc.dispatch('items.list', { search: '搜'.repeat(500) }), 'BAD_PARAMS')
  })

  test('省略 params 等同空对象（读方法可以不传）', () => {
    const h = makeHarness()
    assert.doesNotThrow(() => h.rpc.dispatch('items.list', undefined))
  })

  test('照片导出只接受 itemId + indices，不接受 renderer 路径', () => {
    const h = makeHarness()
    expectCode(() => h.rpc.dispatch('photos.export', {
      itemId: 'item-1', indices: [0], path: 'C:\\Windows\\secret.jpg',
    }), 'BAD_PARAMS')
    expectCode(() => h.rpc.dispatch('photos.export', { itemId: 'item-1', indices: [-1] }), 'BAD_PARAMS')
  })
})

describe('错误不泄漏内部信息', () => {
  test('不存在的 id → NOT_FOUND，且不带 SQL / 路径', () => {
    const h = makeHarness()
    assert.throws(() => h.rpc.dispatch('items.get', { id: '不存在' }), (e: unknown) => {
      assert.ok(e instanceof RpcError)
      assert.equal(e.code, 'NOT_FOUND')
      assert.ok(!/SELECT|FROM|items|\.db|\\/.test(e.message), `不该带内部细节：${e.message}`)
      return true
    })
  })

  test('底层异常收敛成 INTERNAL，原文不外传', () => {
    const h = makeHarness()
    const id = h.seed()
    h.db.exec('DROP TABLE sync_outbox')     // 制造一个 SQLite 层的错误
    assert.throws(() => h.rpc.dispatch('items.toggleDone', { id }), (e: unknown) => {
      assert.ok(e instanceof RpcError)
      assert.equal(e.code, 'INTERNAL')
      assert.ok(!/sync_outbox|no such table/i.test(e.message),
        `SQLite 报错会带表名，不能原样外传：${e.message}`)
      return true
    })
  })

  test('未分类异常的原文写进日志，不只留一句内部错误（r1-I5）', () => {
    const h = makeHarness()
    const id = h.seed()
    h.db.exec('DROP TABLE sync_outbox')
    const logged: unknown[] = []
    const orig = console.error
    console.error = (...args: unknown[]) => { logged.push(args) }
    try {
      assert.throws(() => h.rpc.dispatch('items.toggleDone', { id }))
    } finally {
      console.error = orig
    }
    assert.ok(
      logged.some(args => args.some(a => a instanceof Error && /sync_outbox/i.test(a.message))),
      '原始异常必须出现在日志里，否则排查无从谈起',
    )
  })
})

describe('requestId 防重', () => {
  test('同一个 requestId 只真正执行一次', () => {
    const h = makeHarness()
    const id = h.seed()

    const a = h.rpc.dispatch('items.toggleDone', { id }, 'local', 'req-1') as { item: { status: string } }
    const b = h.rpc.dispatch('items.toggleDone', { id }, 'local', 'req-1') as { item: { status: string } }

    assert.equal(a.item.status, 'DONE')
    assert.equal(b.item.status, 'DONE', '重放应返回上次结果，而不是又切一次变回 OPEN')
    assert.equal(countRows(h.db, 'sync_outbox'), 1, '不能发两个同步事件')
    assert.equal(countRows(h.db, 'timeline'), 1)
  })

  test('不同 requestId 各算各的', () => {
    const h = makeHarness()
    const id = h.seed()
    h.rpc.dispatch('items.toggleDone', { id }, 'local', 'req-1')
    h.rpc.dispatch('items.toggleDone', { id }, 'local', 'req-2')
    assert.equal(
      h.db.get<{ s: string }>('SELECT canonical_status AS s FROM items WHERE id = ?', id)!.s,
      'OPEN', '两次不同请求 = 闭环再撤销',
    )
  })

  test('读方法不做防重（否则会读到旧值）', () => {
    const h = makeHarness()
    const id = h.seed({ text: '原文' })
    const first = h.rpc.dispatch('items.get', { id }, 'local', 'same') as { text: string }
    assert.equal(first.text, '原文')
    h.db.run("UPDATE items SET text = '改过了' WHERE id = ?", id)
    const second = h.rpc.dispatch('items.get', { id }, 'local', 'same') as { text: string }
    assert.equal(second.text, '改过了', '读方法必须每次都真读')
  })

  test('没传 requestId 时不去重', () => {
    const h = makeHarness()
    const id = h.seed()
    h.rpc.dispatch('items.toggleDone', { id })
    h.rpc.dispatch('items.toggleDone', { id })
    assert.equal(countRows(h.db, 'sync_outbox'), 2)
  })
})

describe('权限元数据（阶段 4 的远程会用到）', () => {
  test('每个方法都标了权限和读写', () => {
    for (const [name, def] of Object.entries(METHODS)) {
      assert.ok(['local-only', 'remote-allowed'].includes(def.permission), `${name} 权限没标对`)
      assert.ok(['read', 'write'].includes(def.kind), `${name} 读写没标对`)
    }
  })

  /* **集合快照：`remote-allowed` 必须等于这张显式清单。**
   *
   * 上面那条只验「值合法」。类型系统能保证 `permission` **忘不掉写**
   * （`MethodDef.permission` 是必填字段，漏了编译不过），
   * 但保证不了**写得对**——顺手给一个危险方法标 `remote-allowed`，照样编译通过、
   * 照样跑通全部测试，然后就那么上线了。
   *
   * 把集合钉死，新方法要对远程开放就**必须同时改这里**。
   * 这不是为了拦住谁，是为了让「我决定把它开给远程」这件事
   * 在 diff 里看得见，而不是默默滑过去。
   *
   * 清单变了怎么办：**先想清楚再改，改了要在 `01-架构` §10.5 留一行。**
   * 不要因为测试红了就把方法名加进来。 */
  test('remote-allowed 集合等于显式清单', () => {
    const REMOTE_ALLOWED = [
      /* `export.build` 只产字符串，远程拿到自己下载。
       * 对应的 `export.save` 要写磁盘，在下面那张 local-only 清单里。 */
      'export.build',
      'items.batch', 'items.counts', 'items.create', 'items.delete',
      'items.get', 'items.list', 'items.patch', 'items.setStatus',
      'items.toggleDone', 'items.toggleMyDay',
      'sync.status',
      /* 模板是应用数据，不是凭据、也不碰磁盘路径，所以对远程开放。 */
    ]
    const actual = Object.entries(METHODS)
      .filter(([, d]) => d.permission === 'remote-allowed')
      .map(([n]) => n).sort()
    assert.deepEqual(actual, REMOTE_ALLOWED)
  })

  /* 反向也钉一遍。只钉 remote-allowed 的话，**新增一个 local-only 方法
   * 不会让任何测试变红**——它进了 registry 却没人看见，
   * 而将来把它翻成 remote-allowed 只是改一个词。
   * 两张清单都钉，registry 的进和出就都落在 diff 里。 */
  test('local-only 集合等于显式清单', () => {
    const LOCAL_ONLY = [
      'agentAccess.configure', 'agentAccess.connectionConfig',
      'agentAccess.memoryDeactivate', 'agentAccess.memoryOpenFolder', 'agentAccess.memoryRecent', 'agentAccess.memoryUndo',
      'agentAccess.status',
      /* AI（P2 线 A）整套 local-only：key 是本机凭据，远程连「有没有 key」
       * 都不该看见；probe 会拿 key 真发请求，更不能由远程发起。
       * 撤回与操作列表（P2 线 B）同样只给本机。 */
      'ai.ops', 'ai.undo',
      'app.autostart.get', 'app.autostart.set',
      /* 页边 AI 助手（P2 线 D1）：payload 里有本机安排日/归属字段，
       * 返回的建议也只落本机 ui-prefs 缓存——不给远程。 */
      /* 「写到指定路径」一律不给远程（`01-架构` §10.5.6）。C 批加的核实与
       * 最近好备份查询同样要读备份目录——远程连「有没有备份」都不该看见。 */
      'backup.latestChecked', 'backup.openDirectory', 'backup.recheck', 'backup.run', 'backup.status',
      /* 数据完整性（1.4.3 C 批）：检查读真库、数据包写磁盘。 */
      'data.check',
      'export.dataPackage',
      'export.save',
      'items.createDrafts',
      /* 安排日（my_day_date）与归属（domain）都是电脑本地概念：
       * 手机没有这两样，同步协议里也没有它们。
       * 不进 patch、单开 local-only 方法，就是为了让远程根本够不着（P1 批次 4）。
       * 延期记录同理：手机只看到新截止日，记录本身是本地审计（阶段 B）。 */
      'items.delay', 'items.delays',
      /* `items.search` 搜时间线——时间线是本地审计数据，不对远程开放（批次 5）。 */
      'items.search', 'items.setDomain', 'items.setPlanDate', 'items.setProject',
      'items.undoDone',
      /* 笔记与模板均只在本机，逐项列出，禁止被误开放到远程。 */
      'noteTemplates.duplicate', 'noteTemplates.get', 'noteTemplates.list', 'noteTemplates.openFolder',
      'noteTemplates.restoreBuiltin', 'noteTemplates.save',
      'notes.create', 'notes.get', 'notes.history', 'notes.links.add', 'notes.links.forItem', 'notes.links.forNote', 'notes.links.remove',
      'notes.list', 'notes.restore', 'notes.search', 'notes.split.commit', 'notes.split.preview', 'notes.switchTemplate',
      'notes.today', 'notes.trash', 'notes.trashList', 'notes.update',
      'photos.export',
      /* 工程（1.7）：本机概念，不进同步、不给远程。 */
      'projects.archive', 'projects.bindings', 'projects.create', 'projects.list',
      'projects.remove', 'projects.rename', 'projects.unarchive',
      /* 提醒（P1 批次 6）整套 local-only：设置是本机的、卡片动作是本机的、
       * 「没回应」标记也是本机的——手机上没有这套东西，同步协议里也没有。 */
      'reminders.act', 'reminders.clearUnanswered', 'reminders.configure',
      'reminders.settings', 'reminders.state', 'reminders.unanswered',
      /* 远程开关与口令。比 sync 三件套更硬：
       * 让远程能调它，等于让拿到一个会话的人把端口永久打开。 */
      'remote.configure', 'remote.status',
      /* `abandonPendingDelivery` 的后果是「手机可能重复收到一批事件」。
       * 那种代价要按的人正看着这台机器，不给远程。 */
      'sync.abandonPendingDelivery',
      /* 本机把拒收/冲突标成已处理。远程不该替这台电脑把提示清掉。 */
      'sync.acknowledge',
      'sync.configure', 'sync.runNow', 'sync.settings',
      /* 桌面组件（P4）整套 local-only：偏好/快捷键存在本机 meta，
       * 连同步协议里都没有它们——手机上没有组件这回事。 */
      'undo.preview', 'undo.run',
      'widget.configure', 'widget.hover', 'widget.record', 'widget.settings',
    ]
    const actual = Object.entries(METHODS)
      .filter(([, d]) => d.permission === 'local-only')
      .map(([n]) => n).sort()
    assert.deepEqual(actual, LOCAL_ONLY)
  })

  /* 云盘凭据那三个**必须**是 local-only：
   * `settings` 能读出配置、`configure` 能改掉它、`runNow` 会真的写云盘。
   * 上面两条清单测试已经覆盖，这条单独写出来是为了**说明理由** ——
   * 将来有人想把 `sync.status` 之外的 sync 方法开给远程时，先读到这段。 */
  test('云盘凭据相关方法不对远程开放', () => {
    for (const m of ['sync.settings', 'sync.configure', 'sync.runNow']) {
      assert.equal(METHODS[m]?.permission, 'local-only', `${m} 必须是 local-only`)
    }
  })

  test('远程调 local-only 被拒', () => {
    // 现在还没有 local-only 的方法（托盘/自启/文件选择器是阶段 4 才加的），
    // 所以这里临时塞一个，验的是分派逻辑本身而不是某个具体方法。
    const h = makeHarness()
    METHODS['__test.localOnly'] = {
      permission: 'local-only', kind: 'read',
      parse: (r) => r ?? {}, run: () => 'ok',
    }
    try {
      assert.equal(h.rpc.dispatch('__test.localOnly', {}, 'local'), 'ok')
      expectCode(() => h.rpc.dispatch('__test.localOnly', {}, 'remote'), 'FORBIDDEN')
    } finally {
      delete METHODS['__test.localOnly']
    }
  })
})

describe('变更广播', () => {
  test('写方法广播，读方法不广播', () => {
    const h = makeHarness()
    const id = h.seed()
    h.rpc.dispatch('items.list', {})
    h.rpc.dispatch('items.get', { id })
    assert.deepEqual(h.broadcasts, [], '读不该触发广播')

    h.rpc.dispatch('items.toggleDone', { id })
    h.rpc.dispatch('items.toggleMyDay', { id })
    assert.deepEqual(h.broadcasts, [1, 2], 'revision 应单调递增')
  })

  test('失败的写不广播', () => {
    const h = makeHarness()
    h.seed({ type: 'WORK_NOTE', id: 'note-1' })
    assert.throws(() => h.rpc.dispatch('items.toggleDone', { id: 'note-1' }))
    assert.deepEqual(h.broadcasts, [], '没落库就不该发失效通知')
  })
})

describe('异步方法', () => {
  test('返回 Promise 的方法，拒绝也要收成稳定错误码', async () => {
    /* 这个洞是接同步引擎时才暴露的：**在此之前所有方法都是同步的**。
     * 现场是「An object could not be cloned」——
     * Electron 结构化克隆一个 Promise 直接炸。
     * 修在分派层：允许 run 返回 Promise，但拒绝要过 toRpcError，
     * 否则 SQLite 报错、栈、数据库路径会原样漏到 renderer。 */
    const h = makeHarness()
    METHODS['__test.asyncBoom'] = {
      permission: 'local-only', kind: 'read',
      parse: (r) => r ?? {},
      run: () => Promise.reject(new Error('no such table: 内部表名')),
    }
    try {
      const p = h.rpc.dispatch('__test.asyncBoom', {}) as Promise<unknown>
      await assert.rejects(p, (e: unknown) => {
        assert.ok(e instanceof RpcError, `应转成 RpcError，实得 ${e}`)
        assert.equal(e.code, 'INTERNAL')
        assert.ok(!/no such table|内部表名/.test(e.message), `不该漏内部细节：${e.message}`)
        return true
      })
    } finally {
      delete METHODS['__test.asyncBoom']
    }
  })

  test('返回 Promise 的方法，成功值原样传出', async () => {
    const h = makeHarness()
    METHODS['__test.asyncOk'] = {
      permission: 'local-only', kind: 'read',
      parse: (r) => r ?? {},
      run: () => Promise.resolve({ v: 42 }),
    }
    try {
      const v = await (h.rpc.dispatch('__test.asyncOk', {}) as Promise<{ v: number }>)
      assert.equal(v.v, 42)
    } finally {
      delete METHODS['__test.asyncOk']
    }
  })
})
