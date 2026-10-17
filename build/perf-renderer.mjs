// Evaluated inside the isolated renderer by perf-hidden.cjs. No screenshot or OS input.
  const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  let lastMutation = performance.now()
  new MutationObserver(() => { lastMutation = performance.now() }).observe(document.getElementById('root'),
    { subtree: true, childList: true, attributes: true, characterData: true })
  async function settle() {
    const deadline = performance.now() + 15_000
    let lastBusy = performance.now()
    while (performance.now() < deadline) {
      await frames()
      const trace = window.perfTraceState
      const activeAnimations = document.getAnimations().filter(a => a.playState === 'running'
        && a.effect?.getComputedTiming().iterations !== Infinity).length
      if (trace?.pending || activeAnimations) lastBusy = performance.now()
      const last = Math.max(lastMutation, trace?.lastActivity ?? 0, lastBusy)
      if (!trace?.pending && !activeAnimations && performance.now() - last >= 120) {
        await frames()
        return { stableAt: last + 1000 / 30, observedAt: performance.now() }
      }
    }
    throw new Error('UI did not settle within 15s')
  }
  const button = (label, selector = 'button') => {
    const found = [...document.querySelectorAll(selector)].find(e => e.getAttribute('aria-label') === label || e.textContent.trim() === label)
    if (!found) throw new Error(`Missing button: ${label}`)
    return found
  }
  function assert(value, message) { if (!value) throw new Error(message) }
  const click = el => { assert(el && !el.disabled, 'Missing/disabled click target'); el.click() }
  const nav = label => click(button(label, '.side-nav button'))
  const geometry = () => ({ viewport: { width: innerWidth, height: innerHeight }, app: document.querySelector('.app')?.className,
    layers: Object.fromEntries(['.work', '.maincol', '.mainwrap', '.sheet', '.listpane-rows', '.row-meta', '.detail-host'].map(selector => {
      const el = document.querySelector(selector), style = el && getComputedStyle(el)
      return [selector, el ? { width: el.getBoundingClientRect().width, computedWidth: style.width, maxWidth: style.maxWidth,
        paddingLeft: style.paddingLeft, paddingRight: style.paddingRight } : null]
    })) })
  async function measured(name, action, verify) {
    await settle()
    const t = window.perfTraceState
    assert(t, 'PERF_TRACE bridge is unavailable')
    const before = { counts: { ...t.counts }, durations: { ...t.durations }, totals: { ...t.totals } }
    const widthBefore = document.querySelector('.listpane-rows')?.getBoundingClientRect().width
    const geometryBefore = geometry()
    const start = performance.now()
    let firstMutationAt = null, firstChangePaintAt = null, sampling = true, sampleFrame = 0
    const animations = new Map()
    const captureAnimations = () => {
      const now = performance.now()
      for (const animation of document.getAnimations()) {
        if (animation.playState !== 'running') continue
        const timing = animation.effect?.getComputedTiming()
        if (!timing || !Number.isFinite(timing.endTime) || !animation.playbackRate) continue
        const current = typeof animation.currentTime === 'number' ? animation.currentTime : 0
        const rate = Math.abs(animation.playbackRate)
        const begin = now - current / rate, end = now + Math.max(0, timing.endTime - current) / rate
        let record = animations.get(animation)
        if (!record) {
          record = { name: animation.animationName || animation.id || animation.transitionProperty || 'unnamed-WAAPI',
            kind: animation.constructor.name, start: begin, end, canceled: false }
          animations.set(animation, record)
          animation.finished.then(() => { record.end = Math.min(record.end, performance.now()) },
            () => { record.end = Math.min(record.end, performance.now()); record.canceled = true })
        } else { record.start = begin; record.end = end }
      }
    }
    const observer = new MutationObserver(() => {
      if (firstMutationAt === null) {
        firstMutationAt = performance.now()
        requestAnimationFrame(() => { firstChangePaintAt = performance.now() })
      }
      captureAnimations()
    })
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
    const sample = () => { if (!sampling) return; captureAnimations(); sampleFrame = requestAnimationFrame(sample) }
    sample()
    document.addEventListener('animationstart', captureAnimations, true)
    document.addEventListener('transitionrun', captureAnimations, true)
    let stable
    try {
      await action()
      stable = await settle()
      verify?.()
    } finally {
      sampling = false; cancelAnimationFrame(sampleFrame); observer.disconnect()
      document.removeEventListener('animationstart', captureAnimations, true)
      document.removeEventListener('transitionrun', captureAnimations, true)
    }
    const widthAfter = document.querySelector('.listpane-rows')?.getBoundingClientRect().width
    const geometryAfter = geometry()
    const outerWidthBefore = geometryBefore.layers['.maincol']?.width, outerWidthAfter = geometryAfter.layers['.maincol']?.width
    if (name === 'detail.all.open') assert(document.querySelector('.detail-inline') && outerWidthAfter < outerWidthBefore,
      `Detail did not narrow .maincol: ${JSON.stringify({ geometryBefore, geometryAfter })}`)
    if (name === 'detail.all.close') assert(outerWidthAfter > outerWidthBefore, 'Detail did not restore .maincol width')
    if (name === 'detail.narrow.open') assert(document.querySelector('.detail-inline') && widthAfter < widthBefore,
      `1280 detail did not narrow the rows: ${JSON.stringify({ geometryBefore, geometryAfter })}`)
    if (name === 'detail.narrow.close') assert(widthAfter > widthBefore, '1280 detail did not restore row width')
    const requests = t.requests.filter(r => r.seq > before.totals.requests)
    const tasks = t.longtasks.filter(r => r.seq > before.totals.longtasks)
    assert(requests.length === t.totals.requests - before.totals.requests, 'Request detail buffer overflowed during a scene')
    assert(tasks.length === t.totals.longtasks - before.totals.longtasks, 'Long-task detail buffer overflowed during a scene')
    return { name, start, end: stable.observedAt, durationMs: Math.max(0, stable.stableAt - start), observedMs: stable.observedAt - start,
      firstMutationMs: firstMutationAt === null ? null : firstMutationAt - start,
      firstChangeMs: firstChangePaintAt === null ? null : firstChangePaintAt - start,
      ...summarizeAnimationWindows(start, stable.stableAt, [...animations.values()]),
      rowCount: document.querySelectorAll('[data-item-id]').length,
      layout: { widthBefore, widthAfter, outerSelector: '.maincol', outerWidthBefore, outerWidthAfter, geometryBefore, geometryAfter },
      counts: Object.fromEntries(Object.entries(t.counts).map(([k, v]) => [k, v - (before.counts[k] ?? 0)])),
      durations: Object.fromEntries(Object.entries(t.durations).map(([k, v]) => [k, v - (before.durations[k] ?? 0)])),
      requests, itemsList: requests.filter(r => r.method === 'items.list').length,
      longtasks: { count: tasks.length, totalMs: tasks.reduce((sum, x) => sum + x.duration, 0), entries: tasks } }
  }
  async function scenarios(repetitions, narrowDetail = false) {
    const results = []
    assert(innerWidth === (narrowDetail ? 1280 : 1440) && innerHeight === (narrowDetail ? 800 : 900), 'Unexpected benchmark viewport')
    for (let i = 0; i < repetitions; i++) {
      if (narrowDetail) {
        nav('全部事项'); await settle()
        const row = document.querySelector('.listpane-rows [data-item-id]')
        assert(row, 'No narrow-window all-items row')
        const opened = await measured('detail.narrow.open', () => click(row), () => assert(document.querySelector('.detailpane'), 'Narrow detail did not open'))
        results.push(opened)
        const closed = await measured('detail.narrow.close', () => click(button('收起详情')), () => assert(!document.querySelector('.detailpane'), 'Narrow detail did not close'))
        assert(Math.abs(closed.layout.widthAfter - opened.layout.widthBefore) < 0.5, '1280 row width did not return to its original value')
        results.push(closed)
        continue
      }
      nav('我的一天'); await settle(); click(button('列表')); await settle()
      results.push(await measured('tray-focus', () => {
        window.dispatchEvent(new Event('blur'))
        window.dispatchEvent(new Event('focus'))
        document.dispatchEvent(new Event('visibilitychange'))
      }))
      results.push(await measured('page.all', () => nav('全部事项'), () => assert(document.querySelector('.page-all'), 'All view not active')))
      results.push(await measured('page.quad', async () => { nav('我的一天'); await frames(); click(button('四象限')) },
        () => assert(document.querySelector('.view-quad'), 'Quad not active')))
      results.push(await measured('page.calendar', () => nav('日历'), () => assert(document.querySelector('.page-calendar'), 'Calendar not active')))
      results.push(await measured('page.myday', () => nav('我的一天'), () => assert(document.querySelector('.page-myday'), 'Myday not active')))
      click(button('列表')); await settle()
      let row = document.querySelector('.listpane-rows [data-item-id]')
      assert(row, 'No todo row')
      results.push(await measured('detail.myday.open', () => click(row), () => assert(document.querySelector('.detailpane'), 'Detail did not open')))
      results.push(await measured('detail.myday.close', () => click(button('收起详情')), () => assert(!document.querySelector('.detailpane'), 'Detail did not close')))
      nav('全部事项'); await settle()
      row = document.querySelector('.listpane-rows [data-item-id]')
      assert(row, 'No all-items row')
      const opened = await measured('detail.all.open', () => click(row), () => assert(document.querySelector('.detailpane'), 'All-items detail did not open'))
      results.push(opened)
      const closed = await measured('detail.all.close', () => click(button('收起详情')), () => assert(!document.querySelector('.detailpane'), 'All-items detail did not close'))
      assert(Math.abs(closed.layout.outerWidthAfter - opened.layout.outerWidthBefore) < 0.5, '.maincol did not return to its original width')
      results.push(closed)
      nav('我的一天'); await settle(); click(button('列表')); await settle()
      row = [...document.querySelectorAll('.listpane-rows [data-item-id]')].find(r => r.querySelector('button.row-box:not(.is-done)'))
      assert(row, 'No incomplete checkbox')
      const id = row.dataset.itemId
      results.push(await measured('write.complete', () => click(row.querySelector('button.row-box')),
        () => assert(window.perfTraceState.requests.some(r => r.method === 'items.toggleDone'), 'No write request')))
      const undo = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '撤销')
      if (undo) results.push(await measured('write.undo', () => click(undo)))
      else {
        // Some completion paths have no toast undo: use the original row's completion control.
        const original = document.querySelector(`[data-item-id="${CSS.escape(id)}"] button.row-box`)
        assert(original, 'Completed row/undo unavailable')
        results.push(await measured('write.undo', () => click(original)))
      }
    }
    return results
  }
  window.perfBenchHarness = { settle, scenarios }
  void 0 // executeJavaScript must not attempt to clone the functions above.
