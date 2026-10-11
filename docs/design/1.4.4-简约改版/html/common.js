/* 图标 sprite、查询参数——方向稿共用（r1 起只有一套浅色主题，不再读 theme 参数） */
(function () {
  var q = new URLSearchParams(location.search)
  window.Q = q
  var P = {
    sun: '<circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1"/>',
    list: '<path d="M3 4.5h10M3 8h10M3 11.5h10"/>',
    cal: '<rect x="2.5" y="3.5" width="11" height="10" rx="2"/><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3"/>',
    chart: '<path d="M3 13V8M8 13V3M13 13V6"/>',
    search: '<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/>',
    gear: '<circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1"/>',
    side: '<rect x="2" y="3" width="12" height="10" rx="2"/><path d="M6 3v10"/>',
    more: '<circle cx="3.5" cy="8" r=".6"/><circle cx="8" cy="8" r=".6"/><circle cx="12.5" cy="8" r=".6"/>',
    x: '<path d="M4 4l8 8M12 4l-8 8"/>',
    plus: '<path d="M8 3v10M3 8h10"/>',
    chev: '<path d="M6 4l4 4-4 4"/>',
    chevd: '<path d="M4 6l4 4 4-4"/>',
    trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>',
    bell: '<path d="M4 11V7a4 4 0 0 1 8 0v4l1 1H3z"/><path d="M6.8 13.5a1.3 1.3 0 0 0 2.4 0"/>',
    pin: '<path d="M6 2.5h4l-.5 4 2 2H4.5l2-2z"/><path d="M8 8.5V14"/>',
    open: '<path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M12 9.5V13H3V4h3.5"/>',
    ask: '<path d="M8 2.5l1.3 3.2 3.2 1.3-3.2 1.3L8 11.5 6.7 8.3 3.5 7l3.2-1.3z"/>',
    pen: '<path d="M3 13l1-3.5L10.5 3 13 5.5 6.5 12z"/>',
    sync: '<path d="M13 6.5A5 5 0 0 0 3.6 5M3 9.5A5 5 0 0 0 12.4 11"/><path d="M3.5 2.5V5H6M12.5 13.5V11H10"/>',
    grip: '<circle cx="6" cy="4" r=".7"/><circle cx="10" cy="4" r=".7"/><circle cx="6" cy="8" r=".7"/><circle cx="10" cy="8" r=".7"/><circle cx="6" cy="12" r=".7"/><circle cx="10" cy="12" r=".7"/>',
    enter: '<path d="M13 3.5v4a2 2 0 0 1-2 2H3.5M6 7l-2.5 2.5L6 12"/>',
    minw: '<path d="M3 8h10"/>', maxw: '<rect x="3.5" y="3.5" width="9" height="9" rx="1"/>'
  }
  window.ic = function (n, cls) { return '<svg class="ic ' + (cls || '') + '" viewBox="0 0 16 16">' + P[n] + '</svg>' }
  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('[data-ic]').forEach(function (el) { el.insertAdjacentHTML('afterbegin', ic(el.getAttribute('data-ic'))) })
    var hit = function (spec) { return spec.split('|').some(function (w) { var kv = w.split('='); return q.get(kv[0]) === kv[1] }) }
    document.querySelectorAll('[data-show]').forEach(function (el) { if (!hit(el.getAttribute('data-show'))) el.remove() })
    document.querySelectorAll('[data-hide]').forEach(function (el) { if (hit(el.getAttribute('data-hide'))) el.remove() })
    document.body.setAttribute('data-ready', '1')
  })
})()
