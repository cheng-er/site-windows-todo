// 勾环占底板的比例对比：68%（1.4.8）/ 78% / 86%，× 白底墨勾 / 墨底白勾 / 蓝底白勾。用法：node v3.mjs
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { mark, plate } from './final.mjs';

const HERE = import.meta.dirname, OUT = path.join(HERE, 'v3');
const ELECTRON = 'D:/CCSwitch/claude/site-windows-todo/node_modules/electron/dist/electron.exe';
const RENDER = path.resolve(HERE, '../src/render.cjs');
const DESK = path.resolve(HERE, '../参照/desk');
const PM = { 24: 1, 48: 2, 256: 12 };
const snap = (v) => Math.round(v * 2) / 2;

// ratio：环外径 / 底板宽；线宽约为环外径的 0.09（1.4.8 的 68% 档沿用原参数）
function geo(s, ratio) {
  const pw = s - 2 * PM[s];
  if (ratio === 0.68) return { 24: { Rout: 9, w: 2, gap: 1.25 }, 48: { Rout: 15, w: 3, gap: 2 }, 256: { Rout: 74, w: 12, gap: 9 } }[s];
  const Rout = snap((pw * ratio) / 2);
  return { Rout, w: s >= 256 ? Math.round(Rout * 2 * 0.09) : Math.max(2, snap(Rout * 2 * 0.09)), gap: Math.max(1.25, Rout * 0.11) };
}
const PLATES = {
  white: { name: '白底 · 墨勾', st: { c0: '#FFFFFF', c1: '#FFFFFF', edge: '#000' }, ba: 0.12, ink: '#1F1E1B' },
  ink: { name: '墨底 · 白勾', st: { c0: '#3A3833', c1: '#1A1917', edge: '#FFFFFF' }, ba: 0.12, ink: '#FFFFFF' },
  blue: { name: '蓝底 · 白勾', st: { c0: '#4C8DFF', c1: '#2157E6', edge: '#000' }, ba: 0.08, ink: '#FFFFFF' },
};
const RATIOS = [0.68, 0.78, 0.86];

fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const jobs = [], file = (pk, r, s) => path.join(OUT, `${pk}-${Math.round(r * 100)}-${s}.png`);
for (const [pk, p] of Object.entries(PLATES)) for (const r of RATIOS) for (const s of [24, 48, 256]) {
  const g = geo(s, r), sp = file(pk, r, s).replace(/\.png$/, '.svg');
  fs.writeFileSync(sp, `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}">${plate(s, PM[s], p.ba, p.st, `p${s}`)}${mark({ c: s / 2, Rout: g.Rout, w: g.w, gap: g.gap, color: p.ink })}</svg>`);
  jobs.push({ type: 'svg', svg: sp, out: file(pk, r, s), size: s });
}
fs.writeFileSync(path.join(OUT, 'jobs.json'), JSON.stringify(jobs));
execFileSync(ELECTRON, [RENDER, path.join(OUT, 'jobs.json')], { stdio: 'inherit', timeout: 120000 });

const b64 = (f) => 'data:image/png;base64,' + fs.readFileSync(f).toString('base64');
const img = (f, s) => `<img src="${b64(f)}" width="${s}" height="${s}" alt="">`;
const nb = (k, s) => path.join(DESK, `${k}-${s}.png`);
const desk = (f) => `<div class="desk">${[['chrome', 'Chrome'], [null, '闪记'], ['foxit', 'Foxit'], ['autocad', 'AutoCAD'], ['connect', 'CONNECT']].map(([k, l]) => `<div class="dk">${img(k ? nb(k, 48) : f, 48)}<div>${l}</div></div>`).join('')}</div>`;
const bar = (f, cls) => `<div class="tb ${cls}">${['chrome', 'weixin', 'obsidian'].map((k) => `<span>${img(nb(k, 24), 24)}</span>`).join('')}<span class="me">${img(f, 24)}</span>${['clash', 'foxit'].map((k) => `<span>${img(nb(k, 24), 24)}</span>`).join('')}</div>`;
const cell = (pk, r) => `<td><div class="cap">${Math.round(r * 100)}%${r === 0.68 ? '（1.4.8）' : ''}</div>${desk(file(pk, r, 48))}${bar(file(pk, r, 24), 'light')}${bar(file(pk, r, 24), 'dark')}<div class="big">${img(file(pk, r, 256), 128)}</div></td>`;
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>闪记图标 · 勾环比例对比</title><style>
body{margin:0;padding:20px 24px 40px;font:14px/1.6 "Microsoft YaHei UI",sans-serif;color:#1d1d1f}h1{font-size:20px;margin:0 0 4px}p{margin:0 0 12px;color:#444}
table{border-collapse:collapse}th{text-align:left;padding:8px 6px;font-size:14px;vertical-align:top;width:70px}td{padding:8px 6px;vertical-align:top}
.cap{font-weight:600;margin-bottom:4px}.desk{display:flex;gap:2px;padding:10px 6px;background:#C04A4C;border-radius:6px;width:max-content}
.dk{width:62px;text-align:center;color:#fff;font-size:11px;text-shadow:0 1px 2px rgba(0,0,0,.7)}
.tb{display:flex;align-items:center;height:44px;padding:0 4px;width:max-content;margin-top:6px}.tb span{width:40px;display:flex;justify-content:center;align-items:center;height:36px}
.tb.light{background:#EEF1F6}.tb.dark{background:#1C1C1C;margin-top:0}.tb .me{background:rgba(127,127,127,.2);border-radius:4px}
.big{margin-top:6px;padding:8px;background:#F3F3F3;border-radius:6px;width:max-content}
</style><body><h1>闪记图标 · 勾环占底板的比例</h1><p>每格：红色桌面（48px，左右是本机真实图标）、浅色 / 深色任务栏（24px，灰底那格是闪记）、放大图。线宽随勾环同比加粗。</p>
<table>${Object.entries(PLATES).map(([pk, p]) => `<tr><th>${p.name}</th>${RATIOS.map((r) => cell(pk, r)).join('')}</tr>`).join('')}</table></body></html>`;
const out = path.resolve(HERE, '..', '勾环比例对比.html');
fs.writeFileSync(out, html);
fs.writeFileSync(path.join(OUT, 'jobs-page.json'), JSON.stringify([{ type: 'page', html: out, outPrefix: path.join(OUT, 'shot'), width: 1260, tile: 1000 }]));
execFileSync(ELECTRON, [RENDER, path.join(OUT, 'jobs-page.json')], { stdio: 'inherit', timeout: 120000 });
console.log(fs.readdirSync(OUT).filter((f) => f.startsWith('shot')).join(' '));
