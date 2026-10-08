/* 导出 —— 出口判据是「文件可被 Excel／编辑器正常打开」
 *
 * 「能打开」在中文 Windows 上不是自动成立的。这组测试盯的就是那几条
 * **不写就一定会踩、写了也看不出来**的：BOM、CRLF、公式注入、RFC4180 转义。
 *
 * 它们的共同点是：**肉眼看导出结果全都是对的**，
 * 问题只在用 Excel 打开的那一刻才出现。所以必须用测试钉住。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { buildExport, toCsv, toMarkdown, toJson } from '../src/service/export-file.ts'
import type { Item } from '../src/types.ts'

const anItem = (o: Partial<Item> = {}): Item => ({
  id: 'pc-1', type: 'SITE_ISSUE', status: 'OPEN', text: '模板拼缝漏浆',
  businessDate: '2026-08-23', createdBy: 'pc',
  createdAtMs: 1_787_000_000_000, updatedAtMs: 1_787_000_000_000,
  statusUpdatedAtMs: 1_787_000_000_000,
  photos: [], tags: [], timeline: [], ...o,
})

describe('CSV：Excel 能不能正常打开', () => {
  test('**必须以 UTF-8 BOM 开头**', () => {
    /* 没有 BOM 时 Excel 按本地代码页解，中文全是乱码。
     * 这一条是整个导出功能的硬要求——其余都可以商量，这条不行。 */
    const csv = toCsv([anItem()])
    assert.equal(csv.charCodeAt(0), 0xFEFF, 'CSV 第一个字符必须是 BOM')
  })

  test('换行用 CRLF', () => {
    const csv = toCsv([anItem()])
    assert.ok(csv.includes('\r\n'), '要有 CRLF')
    assert.equal(/[^\r]\n/.test(csv), false, '不该出现裸 LF')
  })

  test('中文原样在里面（没被转义坏）', () => {
    assert.ok(toCsv([anItem()]).includes('模板拼缝漏浆'))
  })

  test('**严重度与优先级导中文**，不是 mid / normal', () => {
    /* 这是给人在 Excel 里看的台账。一列英文枚举等于让他每次自己翻译一遍。 */
    const csv = toCsv([anItem({ severity: 'mid', priority: 'high' })])
    assert.ok(csv.includes(',中,高,'), '严重度与优先级应导成中文')
    assert.equal(csv.includes('mid'), false)
    assert.equal(csv.includes('normal'), false)
  })

  test('JSON 保持英文枚举（那个格式是给机器的）', () => {
    assert.ok(toJson([anItem({ severity: 'mid' })]).includes('"mid"'))
  })
})

describe('CSV 公式注入 —— 事项文本有一部分是手机同步下来的', () => {
  test('以 = + - @ 开头的文本要被前置单引号挡住', () => {
    for (const evil of [
      '=1+1',
      '=cmd|\' /c calc\'!A1',
      '+1',
      '-1',
      '@SUM(A1)',
    ]) {
      const csv = toCsv([anItem({ text: evil })])
      const line = csv.split('\r\n')[1]!
      assert.ok(!line.includes(`,${evil},`),
        `${evil} 不该原样出现在单元格里（会被 Excel 当公式执行）`)
      assert.ok(csv.includes("'" + evil.slice(0, 2)) || csv.includes(`"'${evil.slice(0, 2)}`),
        `${evil} 应该被加了前置单引号`)
    }
  })

  test('制表符与回车开头的也挡（同样会触发公式解析）', () => {
    const csv = toCsv([anItem({ text: '\t=1+1' })])
    assert.ok(csv.includes("'\t") || csv.includes(`"'\t`), '制表符开头也要挡')
  })

  test('**正常文本不该被加引号**——挡过头会让每一格都多一撇', () => {
    const csv = toCsv([anItem({ text: '模板拼缝漏浆' })])
    assert.equal(csv.includes("'模板"), false)
  })
})

describe('CSV RFC4180 转义', () => {
  test('含逗号的要包起来', () => {
    assert.ok(toCsv([anItem({ text: '甲,乙' })]).includes('"甲,乙"'))
  })
  test('含引号的要包起来且引号翻倍', () => {
    assert.ok(toCsv([anItem({ text: '他说"好"' })]).includes('"他说""好"""'))
  })
  test('含换行的要包起来', () => {
    const csv = toCsv([anItem({ text: '第一行\n第二行' })])
    assert.ok(csv.includes('"第一行\n第二行"'))
  })
  test('表头列数与数据列数一致', () => {
    const csv = toCsv([anItem()])
    const lines = csv.replace('\uFEFF', '').split('\r\n')
    /* 简单数逗号会被引号里的逗号骗到，所以这里用不含特殊字符的样本。 */
    assert.equal(lines[0]!.split(',').length, lines[1]!.split(',').length)
  })
})

describe('Markdown', () => {
  test('按类型分组，已闭环的打勾', () => {
    const md = toMarkdown([
      anItem({ id: 'a', type: 'SITE_ISSUE', status: 'DONE', text: '问题一' }),
      anItem({ id: 'b', type: 'WORK_TASK', status: 'OPEN', text: '待办一' }),
    ], '2026-08-23')
    assert.ok(md.includes('## 问题（1）'))
    assert.ok(md.includes('## 待办（1）'))
    assert.ok(md.includes('- [x] 问题一'))
    assert.ok(md.includes('- [ ] 待办一'))
  })

  test('空的类型分组不出现（不留一堆「（0）」的空标题）', () => {
    const md = toMarkdown([anItem({ type: 'WORK_NOTE' })], '2026-08-23')
    assert.equal(md.includes('## 待办'), false)
  })

  test('文本里的换行与列表符号不破坏结构', () => {
    const md = toMarkdown([anItem({ text: '- 看着像个列表项\n第二行' })], '2026-08-23')
    const bullets = md.split('\n').filter(l => l.startsWith('- ['))
    assert.equal(bullets.length, 1, '一条事项只该产生一个列表项')
  })

  test('正文以 - * # > 开头必须转义成 \\- / \\* / \\# / \\>', () => {
    /* 旧实现把替换串写成了 '\$1'，JS 字面量里那是 '$1'，
     * String.replace 又把 $1 当成捕获组——等于什么都没转义。
     * 这是用户可见的导出内容变更：这四个开头字符现在会带反斜杠。 */
    for (const ch of ['-', '*', '#', '>'] as const) {
      const md = toMarkdown([anItem({ id: `esc-${ch}`, text: `${ch} 开头的事项` })], '2026-08-23')
      const line = md.split('\n').find(l => l.startsWith('- ['))
      assert.ok(line, `${ch} 应产出一个列表项`)
      assert.ok(line!.includes(`\\${ch} 开头的事项`), `${ch} 必须被转义，实际：${line}`)
      assert.equal(line!.includes(`] ${ch} `), false, `${ch} 不得原样出现在列表内容开头`)
    }
  })

  test('不以 - * # > 开头的正文保持原样', () => {
    const md = toMarkdown([anItem({ text: '普通正文不以列表符开头' })], '2026-08-23')
    const line = md.split('\n').find(l => l.startsWith('- ['))
    assert.ok(line?.includes('普通正文不以列表符开头'))
    assert.equal(line?.includes('\\普通'), false)
    assert.equal(/\\[-*#>]/.test(line ?? ''), false)
  })
})

describe('JSON', () => {
  test('原样吐出，不裁字段', () => {
    const it = anItem({ note: '备注', dueAt: '2026-08-30', photos: ['2026-08-23/原图/pc-1/a.jpg'] })
    const back = JSON.parse(toJson([it])) as Item[]
    assert.deepEqual(back[0], { ...it, domain: 'work', myDayDate: null })
  })
})

describe('文件名', () => {
  test('三种格式各自的扩展名与文件名', () => {
    for (const [f, ext] of [['csv', 'csv'], ['markdown', 'md'], ['json', 'json']] as const) {
      const r = buildExport([anItem()], f, '2026-08-23')
      assert.equal(r.ext, ext)
      assert.ok(r.filename.endsWith('.' + ext), r.filename)
      assert.ok(r.filename.includes('2026-08-23'))
      assert.equal(r.filename, `闪记-2026-08-23.${ext}`)
      if (f === 'markdown') assert.ok(r.content.startsWith('# 闪记导出 2026-08-23\n'))
    }
  })
})

describe('v4 polish 13：归属和哪天做', () => {
  test('CSV 保留归属和哪天做位置，尾部增加时间原值列', () => {
    const lines = toCsv([anItem({ domain: 'daily', myDayDate: '2026-10-03', note: '原备注' })]).slice(1).split('\r\n')
    assert.deepEqual(lines[0]!.split(','), ['编号','类型','状态','内容','业务日','截止','提醒（北京时间）','分类','严重度','优先级','标签','照片数','闭环结果','闭环时间（北京时间）','备注','归属','哪天做','闭环时间原始毫秒','提醒原始值'])
    assert.deepEqual(lines[1]!.split(',').slice(14, 17), ['原备注', '日常', '2026-10-03'])
    assert.equal(lines[1]!.split(',')[4], '2026-08-23')
  })
  test('无归属按工程、未安排为空；不把业务日当哪天做', () => {
    assert.deepEqual(toCsv([anItem()]).split('\r\n')[1]!.split(',').slice(15, 17), ['工程', ''])
    const md = toMarkdown([anItem()], '2026-10-02')
    assert.ok(md.includes('归属 工程'))
    assert.ok(md.includes('哪天做 未安排'))
    assert.equal(md.includes('哪天做 2026-08-23'), false)
    const json = JSON.parse(toJson([anItem()]))[0]
    assert.equal(json.domain, 'work'); assert.equal(json.myDayDate, null)
  })
  test('Markdown 与 JSON 保留已安排日期和日常归属', () => {
    const row = anItem({ domain: 'daily', myDayDate: '2026-10-03' })
    const md = toMarkdown([row], '2026-10-02')
    assert.ok(md.includes('归属 日常')); assert.ok(md.includes('哪天做 2026-10-03'))
    assert.deepEqual(JSON.parse(toJson([row])), [row])
  })
})
