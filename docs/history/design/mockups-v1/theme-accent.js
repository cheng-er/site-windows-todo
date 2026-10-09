/* 渲染稿配色切换：?accent=blue|blue-ai|teal|mono，没给就用上次选的（本机浏览器记住）。
 * 放在 <head> 里同步执行，页面第一帧就是选中的配色，不闪。 */
(function () {
  var KEY = 'design-accent'
  var q = new URLSearchParams(location.search).get('accent')
  var v = q
  try { if (!v) v = localStorage.getItem(KEY) } catch (e) { /* file:// 下个别浏览器禁用存储，忽略 */ }
  if (v && v !== 'mono') document.documentElement.dataset.accent = v
  try { if (q) localStorage.setItem(KEY, q) } catch (e) { /* 同上 */ }
})()
