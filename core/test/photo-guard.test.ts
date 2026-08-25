/* 照片协议的路径守卫
 *
 * `main/src/photo-protocol.ts` 是**安全边界**：
 * 页面里一个 `<img src="photo://...">` 就是一次读文件请求。
 * 不校验的话，`photo://../../../Windows/System32/config/SAM`
 * 能把任意文件读进页面，再由页面发到任何地方。
 *
 * 守卫是两道：契约的路径规则（`core/src/sync/photos.ts`）＋ 解析后的前缀比对。
 * 第一道在 core 里，可以直接测；第二道是 path 运算，这里照抄同样的逻辑验一遍——
 * **它不能只靠「我读了一遍代码觉得对」**。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve, sep } from 'node:path'
import { checkPhoto } from '../src/sync/photos.ts'

const ROOT = resolve('C:/照片根')

/** 与 photo-protocol.ts 第二道守卫同样的判断 */
const insideRoot = (rel: string): boolean => {
  const abs = resolve(join(ROOT, rel))
  return abs === ROOT || abs.startsWith(ROOT + sep)
}

/** 完整走两道 */
const allowed = (rel: string, date = rel.split('/')[0] ?? ''): boolean => {
  const c = checkPhoto(rel, /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '')
  return c.ok && !!c.path && insideRoot(c.path)
}

describe('放行的', () => {
  test('规范形态', () => {
    assert.ok(allowed('2026-08-13/原图/sj-1/01.jpg'))
    assert.ok(allowed('2026-08-13/原图/pc-abc/照片 1.png'))
  })
})

describe('挡下的：路径穿越', () => {
  test('相对段', () => {
    for (const p of [
      '../../../Windows/System32/config/SAM',
      '2026-08-13/../../../etc/passwd',
      '2026-08-13/原图/../../secret.txt',
      './2026-08-13/原图/sj-1/a.jpg',
      '2026-08-13/原图/./sj-1/a.jpg',
    ]) {
      assert.equal(allowed(p), false, `${p} 必须被挡`)
    }
  })

  test('绝对路径与盘符', () => {
    for (const p of [
      '/etc/passwd',
      '/工地记录/../../../etc/passwd',
      'C:/Windows/win.ini',
      '//server/share/x.jpg',
    ]) {
      assert.equal(allowed(p), false, `${p} 必须被挡`)
    }
  })

  test('协议头', () => {
    for (const p of [
      'https://evil.example/x.jpg',
      'file:///C:/Windows/win.ini',
      'data:image/png;base64,AAAA',
    ]) {
      assert.equal(allowed(p), false, `${p} 必须被挡`)
    }
  })

  test('形态不对的', () => {
    for (const p of [
      '2026-08-13/原图/sj-1',              // 段数不足
      '2026-08-13/原图/sj-1/a/b.jpg',      // 段数超
      '2026-08-13/rectify/sj-1/a.jpg',     // 第二段不是原图
      '2026-08-13//原图/sj-1/a.jpg',       // 空段
      '2026-08-13/原图/sj-1/',             // 尾部斜杠
      '',
    ]) {
      assert.equal(allowed(p), false, `${p} 必须被挡`)
    }
  })
})

describe('第二道守卫单独验：解析后必须仍在 root 下', () => {
  test('第一道漏了的话，第二道要兜住', () => {
    /* 第一道是字符串层面的。**符号链接、盘符前缀、Windows 8.3 短名
     * 都可能绕过字符串检查**，所以第二道用 resolve 之后比前缀。
     * 这里直接喂给第二道，模拟「第一道被绕过」的情形。 */
    assert.equal(insideRoot('../外面.jpg'), false)
    assert.equal(insideRoot('../../外面.jpg'), false)
    assert.equal(insideRoot('a/../../外面.jpg'), false)
    /* 注意**没有**测 'C:/Windows/win.ini'：
     * join(root, 'C:/…') 在 Windows 上拼出 'C:\照片根\C:\Windows\…'，
     * 它作为字符串确实在 root 之下 —— 第二道是**前缀守卫，不是完整校验器**，
     * 盘符那种由第一道（段数不是 4）负责。
     * 把它写进第二道的期望里，是要求一道守卫承担另一道的职责。 */
  })

  test('正常路径通过', () => {
    assert.ok(insideRoot('2026-08-13/原图/sj-1/a.jpg'))
    assert.ok(insideRoot('a/b/c/d.jpg'))
  })

  test('**前缀比对要带分隔符**', () => {
    /* `startsWith(root)` 不带分隔符的话，
     * `C:\照片根旁边\x.jpg` 会因为前缀匹配而被放行——
     * 那是个真实存在的错法，专门测一条。 */
    const sibling = resolve('C:/照片根旁边/x.jpg')
    assert.ok(sibling.startsWith(ROOT), '它确实以 root 为字符串前缀')
    assert.equal(sibling === ROOT || sibling.startsWith(ROOT + sep), false,
      '但带上分隔符之后必须被判为「不在 root 下」')
  })
})

describe('反斜杠穿越（实测发现的真洞，已修）', () => {
  const BS = String.fromCharCode(92)

  test('反斜杠藏在段里，按正斜杠切段的规则看不见它', () => {
    /* 这是真发生过的：
     *   2026-08-13/原图/sj-1/..(反斜杠)..(反斜杠)..(反斜杠)evil.jpg
     * 按正斜杠切正好 4 段、没有一段等于「..」，**第一道全放行**；
     * 而 join + resolve 之后 Windows 把反斜杠当分隔符，路径跑到别处。
     *
     * 实测两条：一条穿到 C:{BS}Windows{BS}win.ini（被第二道兜住），
     * 另一条穿到照片根下的任意位置（**两道都没拦住**）。
     *
     * 修法是在第一道显式拒反斜杠。这条超出契约的字面清单，
     * 但不违背契约——路径规范里文件名本来就不允许含反斜杠。 */
    for (const p of [
      `2026-08-13/原图/sj-1/..${BS}..${BS}..${BS}evil.jpg`,
      `2026-08-13/原图/..${BS}..${BS}..${BS}Windows/win.ini`,
      `2026-08-13/原图/sj-1/a${BS}b.jpg`,
      `2026-08-13\\原图/sj-1/a.jpg`,
    ]) {
      const c = checkPhoto(p, '2026-08-13')
      assert.equal(c.ok, false, `${JSON.stringify(p)} 必须在第一道就被挡`)
      assert.equal(c.reason, '含反斜杠')
    }
  })

  test('端到端：两道合起来挡住', () => {
    for (const p of [
      `2026-08-13/原图/sj-1/..${BS}..${BS}..${BS}evil.jpg`,
      `2026-08-13/原图/..${BS}..${BS}..${BS}Windows/win.ini`,
    ]) {
      assert.equal(allowed(p, '2026-08-13'), false)
    }
  })
})
