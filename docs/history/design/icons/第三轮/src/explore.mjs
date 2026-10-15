// 参数试验：同一图标多组参数并排（256 / 48 / 24 / 16，16 另放大 4 倍），出一张截图
// 用法：node explore.mjs <名字>，变体写在 variants.mjs 的同名导出里
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { iconSvg } from './icons.mjs';
import * as V from './variants.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const ELECTRON = 'D:/CCSwitch/claude/site-windows-todo/node_modules/electron/dist/electron.exe';
const name = process.argv[2];
const list = V[name];
const dir = path.join(ROOT, 'explore', name);
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
const jobs = [];
list.forEach((v, i) => {
  for (const s of [16, 24, 48, 256]) {
    const svg = iconSvg(v.id, s, v.pal ?? 'blue', { tweak: { [v.id]: v.t }, mono: v.mono });
    const p = path.join(dir, `${i}-${s}`);
    fs.writeFileSync(p + '.svg', svg);
    jobs.push({ type: 'svg', svg: p + '.svg', out: p + '.png', size: s });
  }
});
const cells = list.map((v, i) => `<div class="c"><div class="t">${i} ${v.label ?? JSON.stringify(v.t)}</div>
  <div class="r light"><img src="${i}-256.png" width="200"></div>
  <div class="r light"><img src="${i}-48.png"> <img src="${i}-24.png"> <img src="${i}-16.png"> <img class="px" src="${i}-16.png" width="64"> <img class="px" src="${i}-24.png" width="96"></div>
  <div class="r dark"><img src="${i}-48.png"> <img src="${i}-24.png"> <img src="${i}-16.png"></div></div>`).join('');
fs.writeFileSync(path.join(dir, 'x.html'), `<!doctype html><meta charset="utf-8"><style>body{margin:0;font:12px "Microsoft YaHei UI";display:flex;flex-wrap:wrap}
.c{width:300px;border:1px solid #ddd}.t{padding:4px;height:30px;overflow:hidden}.r{padding:6px;display:flex;align-items:center;gap:6px;justify-content:center}
.light{background:#F3F3F3}.dark{background:#202020}.px{image-rendering:pixelated}</style>${cells}`);
// 栅格化和截图分两次启动（同一进程里先销毁窗口再开新窗口加载本地页会失败）
const run = (j, n) => { fs.writeFileSync(path.join(dir, n), JSON.stringify(j)); execFileSync(ELECTRON, [path.join(import.meta.dirname, 'render.cjs'), path.join(dir, n)], { stdio: 'inherit', timeout: 90000 }); };
run(jobs, 'jobs.json');
run([{ type: 'page', html: path.join(dir, 'x.html'), outPrefix: path.join(dir, 'shot'), width: 1820, tile: 1000 }], 'jobs-page.json');
console.log(fs.readdirSync(dir).filter((f) => f.startsWith('shot')).map((f) => path.join(dir, f)).join('\n'));
