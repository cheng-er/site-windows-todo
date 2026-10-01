/* 渲染稿 v2 · 主窗口共用（第 2、3、5 段）：工具函数、图标、左栏、提示条。
 * 第 1、4 段是桌面上的小窗，不用这个文件（它们的脚本自带同名工具函数）。 */
'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DAY = 864e5, WK = '日一二三四五六';
const today0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const T = today0(), D = n => new Date(T.getTime() + n * DAY);
const diff = d => Math.round((d - T) / DAY);
const same = (a, b) => !!a && !!b && +a === +b;
const md = d => `${d.getMonth() + 1}/${d.getDate()}`;
const pad = n => String(n).padStart(2, '0');
const dayWord = d => ({ 0: '今天', 1: '明天', 2: '后天', '-1': '昨天' })[diff(d)] ?? md(d);
const nextMon = () => D(((8 - T.getDay()) % 7) || 7);
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromIso = s => { const [y, m, dd] = s.split('-').map(Number); return new Date(y, m - 1, dd); };
/* 带星期的完整写法：今天 9/28、明天 9/29、10/4 周六（不会出现“10/4 10/4”） */
const dayFull = d => { const w = dayWord(d); return w === md(d) ? `${md(d)} 周${WK[d.getDay()]}` : `${w} ${md(d)}`; };
const cj = (...parts) => parts.filter(p => p !== '' && p != null).map(String).reduce((a, p) =>
  a + ((/[0-9A-Za-z:)]$/.test(a) && /^[\u4e00-\u9fff]/.test(p)) || (/[\u4e00-\u9fff]$/.test(a) && /^[0-9A-Za-z(]/.test(p)) ? ' ' : '') + p);
const todayLine = () => `${T.getMonth() + 1}月${T.getDate()}日 星期${WK[T.getDay()]}`;

/* 图标：左栏几个直接取自现有软件 app/src/components/icons.tsx（24 格、1.6 描边、圆头、选中切实心）；
 * 其余按同一网格与描边补画。描边粗细按显示尺寸分档（见 base.css 的 svg.i / .s / .xs），
 * 让 14px 的小图标和 20px 的左栏图标看起来一样重。 */
const svgI = (body, cls = 'i') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const FILL = 'fill="currentColor" stroke="none"';
const IC = {
  sun: svgI('<circle cx="12" cy="12" r="4.2"/><path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2M5.4 5.4l1.6 1.6M17 17l1.6 1.6M18.6 5.4L17 7M7 17l-1.6 1.6"/>'),
  grid: svgI('<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>'),
  cal: svgI(`<rect x="3.2" y="4.8" width="17.6" height="16" rx="2.4"/><path d="M3.2 9.4h17.6M7.8 2.8v3.4M16.2 2.8v3.4"/><g ${FILL}><rect x="6.6" y="12" width="3" height="2.4" rx=".8"/><rect x="11.4" y="12" width="3" height="2.4" rx=".8"/><rect x="6.6" y="16" width="3" height="2.4" rx=".8"/><rect x="11.4" y="16" width="3" height="2.4" rx=".8"/></g>`),
  all: svgI('<path d="M4 6.5h16M4 12h16M4 17.5h10"/>'),
  flag: svgI('<path d="M6 3.4v17.2M6 4.4h11.8l-2.6 4 2.6 4H6z"/>'),
  task: svgI('<circle cx="12" cy="12" r="8.2"/>'),
  note: svgI(`<rect x="3.2" y="5" width="17.6" height="14" rx="2.4"/><path d="M3.6 16l4.6-4.2 3.4 3 3-2.6 5.8 5"/><circle cx="9" cy="9.6" r="1.5" ${FILL}/>`),
  stats: svgI('<rect x="3.5" y="12" width="4.4" height="8.5" rx="1.4"/><rect x="9.8" y="7.5" width="4.4" height="13" rx="1.4"/><rect x="16.1" y="3.5" width="4.4" height="17" rx="1.4"/>'),
  gear: svgI('<circle cx="12" cy="12" r="8.2"/><circle cx="12" cy="12" r="3.1"/>'),
  search: svgI('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/>', 'i s'),
  check: svgI('<path d="M6 12l4.2 3.6L18 8.4"/>', 'i xs ck'),
  calS: svgI('<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 9.5h17M8 3v3.5M16 3v3.5"/>', 'i xs'),
  calM: svgI('<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 9.5h17M8 3v3.5M16 3v3.5"/>', 'i s'),
  bell: svgI('<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.6 2.2H4.4zM10 21.2h4"/>', 'i xs'),
  bellM: svgI('<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.6 2.2H4.4zM10 21.2h4"/>', 'i s'),
  due: svgI('<path d="M7 3.5h10M7 20.5h10M8 3.5c0 4.2 4 5.2 4 8.5 0-3.3 4-4.3 4-8.5M8 20.5c0-4.2 4-5.2 4-8.5 0 3.3 4 4.3 4 8.5"/>', 'i s'),
  more: svgI(`<circle cx="6" cy="12" r="1.6" ${FILL}/><circle cx="12" cy="12" r="1.6" ${FILL}/><circle cx="18" cy="12" r="1.6" ${FILL}/>`, 'i s'),
  x: svgI('<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>', 'i s'),
  plus: svgI('<path d="M12 5v14M5 12h14"/>', 'i s'),
  plusL: svgI('<path d="M12 5v14M5 12h14"/>'),
  spark: svgI('<path d="M12 3.5l1.8 5.2 5.2 1.8-5.2 1.8L12 17.5l-1.8-5.2L5 10.5l5.2-1.8zM18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>', 'i xs'),
  sparkM: svgI('<path d="M12 3.5l1.8 5.2 5.2 1.8-5.2 1.8L12 17.5l-1.8-5.2L5 10.5l5.2-1.8zM18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>', 'i s'),
  bulb: svgI('<path d="M12 3a6 6 0 0 0-3.7 10.7c.7.6 1.1 1.4 1.1 2.3v.5h5.2V16c0-.9.4-1.7 1.1-2.3A6 6 0 0 0 12 3zM9.6 19h4.8M10.6 21.5h2.8"/>', 'i s'),
  hist: svgI('<path d="M4.4 12a7.6 7.6 0 1 0 2.2-5.4M4.2 4.2v3.9h3.9M12 8v4.3l2.9 1.8"/>', 'i s'),
  pulse: svgI('<path d="M3 12h3.6l2.4-6 4.2 12 2.4-6H21"/>', 'i s'),
  chev: svgI('<path d="M9.5 6l6 6-6 6"/>', 'i xs'),
  arrow: svgI('<path d="M5 12h13M13 7l5 5-5 5"/>', 'i s'),
  up: svgI('<path d="M12 19V5M6 11l6-6 6 6"/>', 'i s'),
  down: svgI('<path d="M12 5v14M6 13l6 6 6-6"/>', 'i s'),
  flagS: svgI('<path d="M6 3.4v17.2M6 4.4h11.8l-2.6 4 2.6 4H6z"/>', 'i s'),
  repeat: svgI('<path d="M5 9a6 6 0 0 1 10.6-3.5L18 8M18 4v4h-4M19 15a6 6 0 0 1-10.6 3.5L6 16M6 20v-4h4"/>', 'i s'),
  open: svgI('<path d="M10 5H6.5A1.5 1.5 0 0 0 5 6.5v11A1.5 1.5 0 0 0 6.5 19h11a1.5 1.5 0 0 0 1.5-1.5V14M14 5h5v5M19 5l-8 8"/>', 'i s'),
};
/* 选中态（实心）——同 icons.tsx 的做法：同一份形状，靠填充切换 */
const BG = 'var(--sel-bg)';
const ICF = {
  sun: svgI(`<circle cx="12" cy="12" r="4.2" ${FILL}/><path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2M5.4 5.4l1.6 1.6M17 17l1.6 1.6M18.6 5.4L17 7M7 17l-1.6 1.6"/>`),
  grid: svgI(`<g ${FILL}><rect x="3" y="3" width="8" height="8" rx="2.2"/><rect x="13" y="3" width="8" height="8" rx="2.2"/><rect x="3" y="13" width="8" height="8" rx="2.2"/><rect x="13" y="13" width="8" height="8" rx="2.2"/></g>`),
  cal: svgI(`<rect x="3.2" y="4.8" width="17.6" height="16" rx="2.4" ${FILL}/><path d="M3.2 9.4h17.6" stroke="${BG}"/><path d="M7.8 2.8v3.4M16.2 2.8v3.4"/><g fill="${BG}" stroke="none"><rect x="6.6" y="12" width="3" height="2.4" rx=".8"/><rect x="11.4" y="12" width="3" height="2.4" rx=".8"/><rect x="6.6" y="16" width="3" height="2.4" rx=".8"/><rect x="11.4" y="16" width="3" height="2.4" rx=".8"/></g>`),
  all: svgI(`<g ${FILL}><rect x="3" y="5" width="18" height="3" rx="1.5"/><rect x="3" y="10.5" width="18" height="3" rx="1.5"/><rect x="3" y="16" width="12" height="3" rx="1.5"/></g>`),
  flag: svgI(`<path d="M6 3.4v17.2"/><path d="M6 4.4h11.8l-2.6 4 2.6 4H6z" ${FILL}/>`),
  task: svgI(`<circle cx="12" cy="12" r="8.6" ${FILL}/><path d="M8.4 12.3l2.6 2.6 4.8-5.2" stroke="${BG}" stroke-width="1.8"/>`),
  note: svgI(`<rect x="3.2" y="5" width="17.6" height="14" rx="2.4" ${FILL}/><path d="M3.6 16l4.6-4.2 3.4 3 3-2.6 5.8 5" stroke="${BG}"/><circle cx="9" cy="9.6" r="1.5" fill="${BG}" stroke="none"/>`),
  stats: svgI(`<g ${FILL}><rect x="3.5" y="12" width="4.4" height="8.5" rx="1.4"/><rect x="9.8" y="7.5" width="4.4" height="13" rx="1.4"/><rect x="16.1" y="3.5" width="4.4" height="17" rx="1.4"/></g>`),
  gear: svgI(`<circle cx="12" cy="12" r="8.6" ${FILL}/><circle cx="12" cy="12" r="3.1" fill="${BG}" stroke="none"/>`),
};

/* 左栏：三页共用。我的一天 / 四象限 / 搜索可以直接跳到对应的页面 */
const PAGES = { myday: '02-我的一天.html', quad: '03-四象限.html', search: '05-找回与问答.html' };
function renderSidebar(el, o) {
  const n = o.counts || {};
  const nav = (key, ico, name, cnt) => `<button class="nav" data-nav="${key}" aria-current="${o.current === key}">${o.current === key && ICF[ico] ? ICF[ico] : IC[ico]}<span class="lbl">${name}</span>${cnt ? `<span class="n num">${cnt}</span>` : ''}</button>`;
  el.innerHTML = `<div class="brand">工程记录</div>
    <div class="seg3" role="group" aria-label="看哪一边">${['日常', '工程', '全部'].map(s => `<button data-side="${s}" aria-pressed="${o.side === s}">${s}</button>`).join('')}</div>
    <label class="search">${IC.search}<input id="sideSearch" placeholder="搜索" value="${esc(o.query || '')}" autocomplete="off">${o.query ? `<button class="clr" data-act="clearSearch" title="清空">${IC.x}</button>` : '<span class="kb">Ctrl+F</span>'}</label>
    ${nav('myday', 'sun', '我的一天', n.myday)}
    ${nav('quad', 'grid', '四象限', n.quad)}
    ${nav('plan', 'cal', '计划内', n.plan)}
    ${nav('all', 'all', '全部', n.all)}
    <div class="gap"></div>
    ${o.side !== '日常' ? nav('issue', 'flag', '问题', n.issue) : ''}
    ${nav('task', 'task', '待办', n.task)}
    ${nav('note', 'note', '记录', n.note)}
    <div class="foot">${nav('stats', 'stats', '统计')}${nav('set', 'gear', '设置')}</div>`;
}
/* 左栏的通用行为：切换一边、跳页、搜索回车去第 5 段 */
function wireSidebar(el, o) {
  el.addEventListener('click', e => {
    const s = e.target.closest('[data-side]');
    if (s) return o.onSide(s.dataset.side);
    const c = e.target.closest('[data-act="clearSearch"]');
    if (c && o.onSearch) return o.onSearch('');
    const n = e.target.closest('[data-nav]');
    if (!n || n.dataset.nav === o.current) return;
    const page = PAGES[n.dataset.nav];
    if (page) location.href = page + keepQuery();
    else toast('这一页不在本套渲染稿里', '渲染稿只画了“我的一天”“四象限”和搜索', null);
  });
  el.addEventListener('keydown', e => {
    if (e.target.id !== 'sideSearch' || e.key !== 'Enter' || e.isComposing) return;
    const q = e.target.value.trim();
    if (o.onSearch) return o.onSearch(q);
    if (q) location.href = PAGES.search + keepQuery({ q, side: o.side });
  });
  if (o.onSearch) el.addEventListener('input', e => { if (e.target.id === 'sideSearch') o.onSearch(e.target.value, true); });
}
/* 跳页时带上当前的字号、主题（以及额外参数） */
function keepQuery(extra) {
  const p = new URLSearchParams();
  p.set('size', V2.size()); p.set('theme', V2.theme());
  if (extra) for (const k in extra) if (extra[k]) p.set(k, extra[k]);
  return '?' + p.toString();
}

/* 提示条：可带“撤销” */
let toastTimer = null, toastUndo = null;
function toast(msg, sub, onUndo) {
  let el = document.getElementById('toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
  toastUndo = onUndo || null;
  el.innerHTML = `<div class="toast"><div>${esc(msg)}${sub ? `<small>${esc(sub)}</small>` : ''}</div>${onUndo ? '<button data-toast-undo>撤销</button>' : ''}</div>`;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.innerHTML = ''; toastUndo = null; }, 5000);
}
document.addEventListener('click', e => {
  if (!e.target.closest('[data-toast-undo]') || !toastUndo) return;
  const f = toastUndo; toastUndo = null; document.getElementById('toast').innerHTML = ''; f();
});
