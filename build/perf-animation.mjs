/** Union of finite animation intervals; residual wall time is not a CPU-time measurement. */
export function summarizeAnimationWindows(start, stableAt, records) {
  const animations = records.map(record => ({ ...record,
    startMs: Math.max(0, record.start - start), endMs: Math.max(0, Math.min(stableAt, record.end) - start) }))
    .filter(record => Number.isFinite(record.startMs) && Number.isFinite(record.endMs) && record.endMs > record.startMs)
    .map(({ start: _start, end: _end, ...record }) => record)
  const intervals = animations.map(a => [a.startMs, a.endMs]).toSorted((a, b) => a[0] - b[0])
  let animationMs = 0, left = 0, right = 0
  for (const [a, b] of intervals) {
    if (a > right) { animationMs += right - left; left = a; right = b }
    else right = Math.max(right, b)
  }
  animationMs += right - left
  const durationMs = Math.max(0, stableAt - start)
  return { animations, animationMs, animationEndMs: Math.max(0, ...animations.map(a => a.endMs)),
    workMs: Math.max(0, durationMs - animationMs) }
}
