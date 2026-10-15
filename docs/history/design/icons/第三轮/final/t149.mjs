// 1.4.9 小尺寸取舍：同一尺寸两三组参数，实际像素 + 放大 8 倍并排。用法：node t149.mjs
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { mark, plate } from './final.mjs';

const HERE = import.meta.dirname, OUT = path.join(HERE, 't149');
const ELECTRON = 'D:/CCSwitch/claude/site-windows-todo/node_modules/electron/dist/electron.exe';
const RENDER = path.resolve(HERE, '../src/render.cjs');
const BLUE = { c0: '#4C8DFF', c1: '#2157E6', edge: '#000' };
const CANDS = {
  16: [{ m: 0, Rout: 7, w: 1.5, gap: 1 }, { m: 0, Rout: 7, w: 2, gap: 1 }, { m: 0, Rout: 6.5, w: 1.75, gap: 1 }],
  20: [{ m: 0, Rout: 8, w: 2, gap: 1 }, { m: 0, Rout: 8.5, w: 2, gap: 1 }, { m: 0, Rout: 9, w: 2, gap: 1.25 }],
  24: [{ m: 1, Rout: 9, w: 2, gap: 1.25 }, { m: 1, Rout: 9.5, w: 2, gap: 1.25 }, { m: 1, Rout: 10, w: 2, gap: 1.25 }],
  32: [{ m: 1, Rout: 13, w: 2.5, gap: 1.5 }, { m: 1, Rout: 13, w: 3, gap: 1.75 }, { m: 1, Rout: 12, w: 2.5, gap: 1.5 }],
  48: [{ m: 2, Rout: 19, w: 3.5, gap: 2 }, { m: 2, Rout: 19, w: 4, gap: 2.25 }, { m: 2, Rout: 19, w: 3, gap: 2 }],
};
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const jobs = [];
for (const [s, list] of Object.entries(CANDS)) list.forEach((p, i) => {
  const f = path.join(OUT, `${s}-${i}`);
  fs.writeFileSync(f + '.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}">${plate(+s, p.m, 0.1, BLUE, `p${s}`)}${mark({ c: s / 2, Rout: p.Rout, w: p.w, gap: p.gap, color: '#FFFFFF' })}</svg>`);
  jobs.push({ type: 'svg', svg: f + '.svg', out: f + '.png', size: +s });
});
fs.writeFileSync(path.join(OUT, 'jobs.json'), JSON.stringify(jobs));
execFileSync(ELECTRON, [RENDER, path.join(OUT, 'jobs.json')], { stdio: 'inherit', timeout: 120000 });
const rows = Object.entries(CANDS).map(([s, list]) => `<tr><th>${s}</th>${list.map((p, i) => `<td><img src="${s}-${i}.png"> <img class="px" src="${s}-${i}.png" width="${Math.min(8, Math.floor(200 / s)) * s}"><br><small>${i}：Rout ${p.Rout} · w ${p.w} · 占 ${Math.round((p.Rout * 2 / (s - 2 * p.m)) * 100)}%</small></td>`).join('')}</tr>`).join('');
fs.writeFileSync(path.join(OUT, 'x.html'), `<!doctype html><meta charset="utf-8"><style>body{margin:0;font:12px "Microsoft YaHei UI";background:#EEF1F6}td{padding:8px 14px;vertical-align:bottom}.px{image-rendering:pixelated}th{padding:8px}</style><table>${rows}</table>`);
fs.writeFileSync(path.join(OUT, 'jobs-page.json'), JSON.stringify([{ type: 'page', html: path.join(OUT, 'x.html'), outPrefix: path.join(OUT, 'shot'), width: 1100, tile: 1000 }]));
execFileSync(ELECTRON, [RENDER, path.join(OUT, 'jobs-page.json')], { stdio: 'inherit', timeout: 120000 });
console.log('ok');
