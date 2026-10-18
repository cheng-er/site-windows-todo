import { expect, test } from 'vitest'
import { fitCount } from '../src/lib/quad'
test('行尾按段宽折叠，保留无徽标参数边界', () => {
    expect(fitCount([80, 80, 80], 300)).toBe(3)    /* 80×3+6×2=252 ≤ 300 全放 */
    expect(fitCount([80, 80, 80], 200)).toBe(1)    /* 全放超了 → 预留徽标后只够 1 个 */
    expect(fitCount([80, 80], 80)).toBe(0)
    expect(fitCount([40, 40, 40], 140)).toBe(3)
    expect(fitCount([], 100)).toBe(0)
    /* 1.4.4 B3 行尾的调用：分隔符画在段里（gap=0），没有「+N」（moreW=0） */
    expect(fitCount([80, 80, 80], 240, 0, 0)).toBe(3)
    expect(fitCount([80, 80, 80], 200, 0, 0)).toBe(2)
    expect(fitCount([80, 80], 79, 0, 0)).toBe(0)

})
