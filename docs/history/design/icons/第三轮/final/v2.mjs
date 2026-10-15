// 1.4.8 之后的改法比较：几种底板 / 勾环配色，放进模拟桌面、任务栏，挨着本机真实软件图标看。用法：node v2.mjs
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { mark, plate, APP } from './final.mjs';

const HERE = import.meta.dirname, OUT = path.join(HERE, 'v2');
const ELECTRON = 'D:/CCSwitch/claude/site-windows-todo/node_modules/electron/dist/electron.exe';
const RENDER = path.resolve(HERE, '../src/render.cjs');
const DESK = path.resolve(HERE, '../参照/desk');
const SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];

// 加粗加大的勾环（底板版）：环直径约占底板 0.7，线宽约底板宽的 0.07
const BOLD = {
  256: { m: 12, Rout: 82, w: 16, gap: 10 }, 128: { m: 6, Rout: 41, w: 8, gap: 5 }, 96: { m: 4, Rout: 31, w: 6, gap: 4 },
  64: { m: 3, Rout: 21, w: 4, gap: 3 }, 48: { m: 2, Rout: 16, w: 3, gap: 2 }, 40: { m: 2, Rout: 13, w: 3, gap: 2 },
  32: { m: 1, Rout: 11, w: 2.5, gap: 1.5 }, 24: { m: 1, Rout: 9, w: 2, gap: 1.25 }, 20: { m: 0, Rout: 8, w: 2, gap: 1 },
  16: { m: 0, Rout: 6.5, w: 1.75, gap: 1, check: { scale: 1.06 } },
};
// 无底板：图形撑满画布
const BARE = Object.fromEntries(SIZES.map((s) => { const Rout = s / 2 - Math.max(0.5, s / 32); return [s, { Rout, w: Math.max(1.75, Rout * 0.15), gap: Math.max(1, Rout * 0.09) }]; }));

const markGrad = (s, id, a, b) => `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${s}" y2="${s}"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>`;
const svg = (s, inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}">${inner}</svg>`;

export const VARIANTS = [
  { key: 'now', title: '现在（1.4.8）：白底 · 细墨勾', file: (s) => path.join(HERE, 'out/png', `勾破环-${s}.png`) },
  { key: 'v1', title: 'V1 墨底 · 白勾', note: '保留你选的墨色，反过来做：深色底板、白色勾环。底板上浅下深一点点，边缘一道极淡的亮线，深色任务栏上也分得出轮廓。',
    svg: (s, p = BOLD[s]) => svg(s, plate(s, p.m, 0.12, { c0: '#3A3833', c1: '#1A1917', edge: '#FFFFFF' }, `p${s}`) + mark({ c: s / 2, Rout: p.Rout, w: p.w, gap: p.gap, color: '#FFFFFF', check: p.check })) },
  { key: 'v2', title: 'V2 蓝底 · 白勾', note: '最像成熟商业软件的常见做法（Foxit、Microsoft To Do 一类）：有色底板 + 白色图形，桌面上最醒目。风险：据我印象，滴答清单的图标也是蓝底白勾（本机没装，没核对），同类软件容易撞。',
    svg: (s, p = BOLD[s]) => svg(s, plate(s, p.m, 0.08, { c0: '#4C8DFF', c1: '#2157E6', edge: '#000' }, `p${s}`) + mark({ c: s / 2, Rout: p.Rout, w: p.w, gap: p.gap, color: '#FFFFFF', check: p.check })) },
  { key: 'v3', title: 'V3 白底 · 蓝勾（加体积）', note: '保留白底，但底板上浅下灰一点点、描边加重，勾环换成蓝色并加粗加大，白色面积少了，不再像空白卡片。',
    svg: (s, p = BOLD[s]) => svg(s, markGrad(s, `g${s}`, '#3C86FF', '#1F4FDB') + plate(s, p.m, 0.14, { c0: '#FFFFFF', c1: '#E9EDF3', edge: '#000' }, `p${s}`) + mark({ c: s / 2, Rout: p.Rout, w: p.w, gap: p.gap, color: `url(#g${s})`, check: p.check })) },
  { key: 'v4', title: 'V4 无底板 · 蓝色勾环', note: '像 Chrome、WPS 那样不要底板，图形本身就是轮廓。蓝色在浅色、深色背景上都看得清；墨色不行（深色背景上会消失）。',
    svg: (s, p = BARE[s]) => svg(s, markGrad(s, `g${s}`, '#3C86FF', '#1F4FDB') + mark({ c: s / 2, Rout: p.Rout, w: p.w, gap: p.gap, color: `url(#g${s})` })) },
];

if (process.argv[1] === import.meta.filename) {
  fs.rmSync(OUT, { recursive: true, force: true });
  const jobs = [];
  for (const v of VARIANTS.filter((x) => x.svg)) {
    fs.mkdirSync(path.join(OUT, v.key), { recursive: true });
    v.file = (s) => path.join(OUT, v.key, `${s}.png`);
    for (const s of SIZES) { const sp = path.join(OUT, v.key, `${s}.svg`); fs.writeFileSync(sp, v.svg(s)); jobs.push({ type: 'svg', svg: sp, out: v.file(s), size: s }); }
  }
  fs.writeFileSync(path.join(OUT, 'jobs.json'), JSON.stringify(jobs));
  execFileSync(ELECTRON, [RENDER, path.join(OUT, 'jobs.json')], { stdio: 'inherit', timeout: 120000 });

  const b64 = (f) => 'data:image/png;base64,' + fs.readFileSync(f).toString('base64');
  const img = (f, s) => `<img src="${b64(f)}" width="${s}" height="${s}" alt="">`;
  const nb = (k, s) => path.join(DESK, `${k}-${s}.png`);
  const cell = (f, label) => `<div class="dk">${img(f, 48)}<div>${label}</div></div>`;
  // 照你截图的排法：Chrome、闪记、Foxit / AutoCAD、微信、CONNECT
  const desk = (v, bg) => `<div class="desk" style="background:${bg}">${cell(nb('chrome', 48), 'Chrome')}${cell(v.file(48), '闪记')}${cell(nb('foxit', 48), 'Foxit PDF Editor')}${cell(nb('autocad', 48), 'AutoCAD')}${cell(nb('weixin', 48), '微信')}${cell(nb('connect', 48), 'CONNECT Client')}</div>`;
  const NB = ['chrome', 'weixin', 'qq', 'obsidian', 'clash', 'kimi', 'shiguangxu', 'foxit'];
  const bar = (v, cls) => `<div class="tb ${cls}">${NB.slice(0, 4).map((k) => `<span>${img(nb(k, 24), 24)}</span>`).join('')}<span class="me">${img(v.file(24), 24)}</span>${NB.slice(4).map((k) => `<span>${img(nb(k, 24), 24)}</span>`).join('')}</div>`;
  const block = (v) => `<section><h3>${v.title}</h3>${v.note ? `<p>${v.note}</p>` : ''}
    <div class="row">${desk(v, '#C04A4C')}${desk(v, '#DCE3EC')}${desk(v, '#1F2633')}</div>
    <div class="row"><div>${bar(v, 'light')}${bar(v, 'dark')}</div><div class="big light">${img(v.file(256), 128)}</div><div class="big dark">${img(v.file(256), 128)}</div></div></section>`;
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>闪记图标 · 底板改法比较</title><style>
  body{margin:0;padding:20px 28px 48px;font:14px/1.6 "Microsoft YaHei UI",sans-serif;color:#1d1d1f}
  h1{font-size:20px;margin:0 0 4px}h3{font-size:15px;margin:0 0 2px}section{border-top:1px solid #e5e5ea;padding:14px 0}p{margin:0 0 8px;color:#444;max-width:1100px}
  .row{display:flex;gap:12px;align-items:flex-start;margin-bottom:10px}
  .desk{display:grid;grid-template-columns:repeat(3,78px);row-gap:10px;padding:12px 8px;border-radius:6px}
  .dk{text-align:center;color:#fff;font-size:12px;line-height:1.3;text-shadow:0 1px 2px rgba(0,0,0,.7)}.dk div{margin-top:3px}
  .tb{display:flex;align-items:center;height:48px;padding:0 6px;width:max-content}.tb span{width:44px;display:flex;justify-content:center;height:40px;align-items:center}
  .tb.light{background:#EEF1F6}.tb.dark{background:#1C1C1C}.tb .me{background:rgba(127,127,127,.18);border-radius:4px}
  .light{background:#F3F3F3}.dark{background:#202020}.big{padding:10px;border-radius:6px}
  </style><body><h1>闪记图标 · 底板改法比较</h1><p>每种改法都放在三种桌面（红色是照你截图的颜色、浅色、深色）和浅色 / 深色任务栏上，左右是本机真实软件的图标。任务栏里带灰底的那格是闪记。</p>
  ${VARIANTS.map(block).join('')}</body></html>`;
  const out = path.resolve(HERE, '..', '底板改法比较.html');
  fs.writeFileSync(out, html);
  fs.writeFileSync(path.join(OUT, 'jobs-page.json'), JSON.stringify([{ type: 'page', html: out, outPrefix: path.join(OUT, 'shot'), width: 1500, tile: 1000 }]));
  execFileSync(ELECTRON, [RENDER, path.join(OUT, 'jobs-page.json')], { stdio: 'inherit', timeout: 120000 });
  console.log(fs.readdirSync(OUT).filter((f) => f.startsWith('shot')).join(' '));
}
