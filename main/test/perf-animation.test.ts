// @vitest-environment node
import { expect, test } from 'vitest'
// @ts-expect-error Disposable Node benchmark script has no declaration file.
import { summarizeAnimationWindows } from '../../build/perf-animation.mjs'

test('overlapping CSS/WAAPI windows count once and retain the animation labels', () => {
  const result = summarizeAnimationWindows(100, 400, [
    { name: 'detail-in', start: 110, end: 290 }, { name: 'row-layout', start: 130, end: 370 },
  ])
  expect(result.animationMs).toBe(260)
  expect(result.animationEndMs).toBe(270)
  expect(result.workMs).toBe(40)
  expect(result.animations.map((a: { name: string }) => a.name)).toEqual(['detail-in', 'row-layout'])
})

test('animation windows clip to the measurement and leave idle/no-animation scenes intact', () => {
  const result = summarizeAnimationWindows(100, 400, [{ name: 'canceled', start: 80, end: 120 }, { name: 'tail', start: 380, end: 500 }])
  expect(result.animationMs).toBe(40)
  expect(result.workMs).toBe(260)
  expect(summarizeAnimationWindows(100, 125, []).workMs).toBe(25)
})
