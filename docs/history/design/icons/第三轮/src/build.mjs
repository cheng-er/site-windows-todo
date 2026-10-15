// 生成全部 SVG → 隐藏窗口栅格化成 PNG → 拼自查页 / 对比页并分块截图。
// 用法：node build.mjs [sheet|page]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ICONS, PALETTES, SIZES, iconSvg } from './icons.mjs';
import { tweak } from './tweak.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const ELECTRON = 'D:/CCSwitch/claude/site-windows-todo/node_modules/electron/dist/electron.exe';
const mode = process.argv[2] ?? 'sheet';
const TRAY = { light: '#1A1A1A', dark: '#FFFFFF' };

const jobs = [];
const put = (rel, svg, size) => {
  const svgPath = path.join(ROOT, 'svg', rel + '.svg'), pngPath = path.join(ROOT, 'png', rel + '.png');
  fs.mkdirSync(path.dirname(svgPath), { recursive: true }); fs.mkdirSync(path.dirname(pngPath), { recursive: true });
  fs.writeFileSync(svgPath, svg);
  jobs.push({ type: 'svg', svg: svgPath, out: pngPath, size });
};
for (const ic of ICONS) {
  for (const pk of Object.keys(PALETTES)) for (const s of SIZES) put(`${ic.id}/${ic.id}-${pk}-${s}`, iconSvg(ic.id, s, pk, { tweak }), s);
  for (const [tk, col] of Object.entries(TRAY)) for (const s of [16, 20, 24, 32]) put(`${ic.id}/${ic.id}-tray-${tk}-${s}`, iconSvg(ic.id, s, 'blue', { mono: col, tweak }), s);
}
fs.writeFileSync(path.join(ROOT, 'jobs.json'), JSON.stringify(jobs));
execFileSync(ELECTRON, [path.join(import.meta.dirname, 'render.cjs'), path.join(ROOT, 'jobs.json')], { stdio: 'inherit' });

const png = (rel) => `../png/${rel}.png`;
const img = (rel, size, extra = '') => `<img src="${png(rel)}" width="${size}" height="${size}" ${extra}>`;

if (mode === 'sheet') {
  // 自查页：每个图标一行；小尺寸另放大 4 倍（像素化）看像素质量
  const rows = ICONS.map((ic) => `
  <div class="row"><div class="lab">${ic.id} ${ic.dir}·${ic.kind}<br>${ic.title}</div>
    <div class="cell light">${img(`${ic.id}/${ic.id}-blue-256`, 160)}</div>
    <div class="cell dark">${img(`${ic.id}/${ic.id}-blue-256`, 160)}</div>
    <div class="cell light">${img(`${ic.id}/${ic.id}-warm-256`, 96)}${img(`${ic.id}/${ic.id}-ink-256`, 96)}</div>
    <div class="cell light">${[16, 24, 32, 48].map((s) => img(`${ic.id}/${ic.id}-blue-${s}`, s)).join(' ')}</div>
    <div class="cell dark">${[16, 24, 32, 48].map((s) => img(`${ic.id}/${ic.id}-blue-${s}`, s)).join(' ')}</div>
    <div class="cell light">${[16, 24, 32].map((s) => img(`${ic.id}/${ic.id}-blue-${s}`, s * 4, 'class="px"')).join(' ')}</div>
    <div class="cell dark">${img(`${ic.id}/${ic.id}-tray-dark-16`, 64, 'class="px"')} ${img(`${ic.id}/${ic.id}-tray-dark-16`, 16)}</div>
    <div class="cell light">${img(`${ic.id}/${ic.id}-tray-light-16`, 64, 'class="px"')} ${img(`${ic.id}/${ic.id}-tray-light-16`, 16)}</div>
  </div>`).join('');
  const html = `<!doctype html><meta charset="utf-8"><style>
  body{margin:0;font:12px "Microsoft YaHei UI";background:#fff}
  .row{display:flex;align-items:center;border-bottom:1px solid #ddd}
  .lab{width:90px;padding:4px}
  .cell{padding:6px;display:flex;align-items:center;gap:6px}
  .light{background:#F3F3F3}.dark{background:#202020}
  .px{image-rendering:pixelated}
  </style>${rows}`;
  fs.mkdirSync(path.join(ROOT, 'review'), { recursive: true });
  const htmlPath = path.join(ROOT, 'review', 'sheet.html');
  fs.writeFileSync(htmlPath, html);
  fs.writeFileSync(path.join(ROOT, 'jobs-page.json'), JSON.stringify([{ type: 'page', html: htmlPath, outPrefix: path.join(ROOT, 'review', 'sheet'), width: 1900, tile: 1000 }]));
  execFileSync(ELECTRON, [path.join(import.meta.dirname, 'render.cjs'), path.join(ROOT, 'jobs-page.json')], { stdio: 'inherit' });
}
console.log('ok', jobs.length, 'pngs');
