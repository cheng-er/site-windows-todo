/* 渲染稿 v2 · 启动脚本（五段都引用，放在 <head> 里同步执行）
 *
 *   字号档：?size=m|l|xl，没给就用上次选的，默认 l（大）
 *   主题：?theme=light|dark，没给就用上次选的，默认浅色
 *   窄屏：窗口窄于 1280 时整页等比缩小，保持桌面布局（例如手机远程查看）
 *   演示：#demoFab 点开 #demo；#demoStd 里自动放“字号 / 主题”两组开关
 *
 * 只挂一个全局 window.V2，不占用 $、fit 之类的名字——第 1、4 段自带脚本也在用。 */
(function () {
  var root = document.documentElement
  var qs = new URLSearchParams(location.search)
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v) } catch (e) { return null } }
  function applySize(v) { if (v === 'm') delete root.dataset.size; else root.dataset.size = v }
  function applyTheme(v) { if (v === 'dark') root.dataset.theme = 'dark'; else delete root.dataset.theme }
  var size = qs.get('size') || store('v2-size') || 'l'
  var theme = qs.get('theme') || store('v2-theme') || 'light'
  applySize(size); applyTheme(theme)

  var zoom = 1
  function fit() { zoom = Math.min(1, innerWidth / 1280); root.style.zoom = zoom === 1 ? '' : String(zoom) }
  fit()
  addEventListener('resize', fit)

  window.V2 = {
    zoom: function () { return zoom },
    size: function () { return root.dataset.size || 'm' },
    theme: function () { return root.dataset.theme === 'dark' ? 'dark' : 'light' },
    setSize: function (v) { applySize(v); store('v2-size', v); sync() },
    setTheme: function (v) { applyTheme(v); store('v2-theme', v); sync() },
    /* 弹层贴着锚点放：量出来的是屏幕坐标，整页缩小时要换回页面坐标 */
    place: function (pop, anchor, align) {
      var a = anchor.getBoundingClientRect(), p = pop.getBoundingClientRect(), k = zoom
      var w = p.width / k, h = p.height / k, vw = innerWidth / k, vh = innerHeight / k
      var left = align === 'left' ? a.left / k : a.right / k - w
      pop.style.left = Math.max(8, Math.min(left, vw - w - 8)) + 'px'
      pop.style.top = (a.bottom / k + 4 + h > vh - 8 ? a.top / k - h - 4 : a.bottom / k + 4) + 'px'
    },
  }

  function sync() {
    document.querySelectorAll('[data-v2="size"] button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.v === V2.size())) })
    document.querySelectorAll('[data-v2="theme"] button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.v === V2.theme())) })
  }

  document.addEventListener('DOMContentLoaded', function () {
    var std = document.getElementById('demoStd')
    if (std) {
      std.innerHTML = '<div class="grp">字号<div class="row2" data-v2="size"><button data-v="m">标准</button><button data-v="l">大</button><button data-v="xl">更大</button></div></div>'
        + '<div class="grp">主题<div class="row2" data-v2="theme"><button data-v="light">浅色</button><button data-v="dark">深色</button></div></div>'
      std.addEventListener('click', function (e) {
        var b = e.target.closest('button'); if (!b) return
        var g = b.closest('[data-v2]'); if (!g) return
        if (g.dataset.v2 === 'size') V2.setSize(b.dataset.v)
        else V2.setTheme(b.dataset.v)
        if (V2.onChange) V2.onChange()
      })
    }
    var fab = document.getElementById('demoFab'), panel = document.getElementById('demo')
    if (fab && panel) fab.addEventListener('click', function () { panel.hidden = !panel.hidden })
    sync()
  })
})()
