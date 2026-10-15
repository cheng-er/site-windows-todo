// 定稿「勾破环」：应用图标为蓝色渐变底板 + 白色勾环（1.4.9 起；1.4.8 为白底墨勾），托盘和软件内标志为墨色 / 单色。每个尺寸单独给环半径、线宽、缝宽（小尺寸对齐像素网格），
// 另出托盘两套 × 三态、软件内标志（无底板）、ico。用法：node final.mjs
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const OUT = path.resolve(import.meta.dirname, 'out');
const ELECTRON = 'D:/CCSwitch/claude/site-windows-todo/node_modules/electron/dist/electron.exe';
const RENDER = path.resolve(import.meta.dirname, '../src/render.cjs');
const NAME = '勾破环';
const INK = '#1F1E1B'; // 与界面 --ink 一致

const f = (n) => { const v = Math.round(n * 1000) / 1000; return Object.is(v, -0) ? '0' : String(v); };
const fp = (p) => `${f(p[0])} ${f(p[1])}`;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]], add = (a, b) => [a[0] + b[0], a[1] + b[1]], mul = (a, k) => [a[0] * k, a[1] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1], len = (a) => Math.hypot(a[0], a[1]);

// 勾的形状以环中心线半径 R 为单位（第三轮对比稿 B1 的参数换算而来）
const BASE = { S: [-0.435, 0.065], V: [-0.109, 0.391], armDeg: 56 };

/** 画勾破环（像素坐标）。c 中心，Rout 外沿半径，w 线宽，gap 环端与勾之间的缝；check 可覆盖勾的形状 */
export function mark({ c, Rout, w, gap, color, check = {} }) {
  const R = Rout - w / 2, k = check.scale ?? 1;
  const S = add([c, c], mul(check.S ?? BASE.S, R * k)), V = add([c, c], mul(check.V ?? BASE.V, R * k));
  const ang = ((check.armDeg ?? BASE.armDeg) * Math.PI) / 180, d = [Math.cos(ang), -Math.sin(ang)];
  // 勾的长臂延伸到环的中心线
  const Vc = sub(V, [c, c]), b = dot(Vc, d), cc = dot(Vc, Vc) - R * R, E = add(V, mul(d, -b + Math.sqrt(b * b - cc)));
  const thE = Math.atan2(E[1] - c, E[0] - c);
  const distSeg = (p) => { const t = Math.max(0, Math.min(1, dot(sub(p, V), sub(E, V)) / dot(sub(E, V), sub(E, V)))); return len(sub(p, add(V, mul(sub(E, V), t)))); };
  const on = (a) => [c + R * Math.cos(a), c + R * Math.sin(a)];
  let d1 = 0; while (distSeg(on(thE + d1)) < w + gap) d1 += 0.001;
  let d2 = 0; while (distSeg(on(thE - d2)) < w + gap) d2 += 0.001;
  const a0 = thE + d1, a1 = thE - d2 + 2 * Math.PI;
  const st = `fill="none" stroke="${color}" stroke-width="${f(w)}" stroke-linecap="round" stroke-linejoin="round"`;
  return `<path d="M${fp(on(a0))}A${f(R)} ${f(R)} 0 1 1 ${fp(on(a1))}" ${st}/><path d="M${fp(S)}L${fp(V)}L${fp(E)}" ${st}/>`;
}

// 底板：超椭圆（n=5），边缘内侧一道淡描边，浅色任务栏上才分得出底板。st 可给上下渐变和描边色
export function plate(s, m, borderAlpha, st = { c0: '#FFFFFF', c1: '#FFFFFF', edge: '#000' }, id = 'pl') {
  const h = s / 2 - m, c = s / 2, pts = [];
  for (let i = 0; i < 720; i++) { const t = (2 * Math.PI * i) / 720, co = Math.cos(t), si = Math.sin(t); pts.push([c + h * Math.sign(co) * Math.abs(co) ** 0.4, c + h * Math.sign(si) * Math.abs(si) ** 0.4]); }
  const d = (k) => 'M' + pts.map(([x, y]) => fp([c + (x - c) * k, c + (y - c) * k])).join('L') + 'Z';
  const flat = st.c0 === st.c1, grad = flat ? '' : `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${st.c0}"/><stop offset="1" stop-color="${st.c1}"/></linearGradient></defs>`;
  return `${grad}<path d="${d(1)}" fill="${flat ? st.c0 : `url(#${id})`}"/><path d="${d((h - 0.5) / h)}" fill="none" stroke="${st.edge}" stroke-opacity="${borderAlpha}" stroke-width="1"/>`;
}

// 应用图标（1.4.9 起）：蓝色渐变底板 + 白色勾环，勾环外径约占底板宽 86%。
// 各尺寸：底板边距 m、外沿半径 Rout、线宽 w、缝 gap（全是像素）。小尺寸让边缘落在整像素上，线宽比大图略粗
// （1.4.8 的白底墨勾、68% 参数见 git 历史）
const APP_PLATE = { c0: '#4C8DFF', c1: '#2157E6', edge: '#000' };
export const APP = {
  256: { m: 12, Rout: 100, w: 18, gap: 11, ba: 0.08 },
  128: { m: 6, Rout: 50, w: 9, gap: 5.5, ba: 0.08 },
  96: { m: 4, Rout: 38, w: 7, gap: 4.5, ba: 0.08 },
  64: { m: 3, Rout: 25, w: 5, gap: 3, ba: 0.1 },
  48: { m: 2, Rout: 19, w: 4, gap: 2.25, ba: 0.1 },
  40: { m: 2, Rout: 16, w: 3.5, gap: 2, ba: 0.1 },
  32: { m: 1, Rout: 13, w: 3, gap: 1.75, ba: 0.1 },
  24: { m: 1, Rout: 10, w: 2, gap: 1.25, ba: 0.1 },
  20: { m: 0, Rout: 9, w: 2, gap: 1.25, ba: 0.1 },
  16: { m: 0, Rout: 7, w: 2, gap: 1, ba: 0.1 },
};
const appSvg = (s, p = APP[s]) => `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}">${plate(s, p.m, p.ba, APP_PLATE, `pl${s}`)}${mark({ c: s / 2, Rout: p.Rout, w: p.w, gap: p.gap, color: '#FFFFFF', check: p.check })}</svg>`;

// 托盘：无底板单色；同步中 / 同步失败在右下角加一个圆点角标，角标周围让出一圈缝
export const TRAY = {
  16: { Rout: 7, w: 1.75, gap: 1, badge: { cx: 13, cy: 13, r: 3, knock: 1 } },
  32: { Rout: 14, w: 3, gap: 2, badge: { cx: 26, cy: 26, r: 6, knock: 2 } },
};
const TASKBAR = { 浅色任务栏: { ink: '#1A1A1A', sync: '#0F6CBD', fail: '#D13438' }, 深色任务栏: { ink: '#FFFFFF', sync: '#4CC2FF', fail: '#FF5A5F' } };
function traySvg(s, tb, state) {
  const p = TRAY[s], col = TASKBAR[tb], id = `t${s}${tb === '浅色任务栏' ? 'l' : 'd'}${state === '同步中' ? 's' : 'f'}`;
  const m = mark({ c: s / 2, Rout: p.Rout, w: p.w, gap: p.gap, color: col.ink });
  if (state === '平常') return `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}">${m}</svg>`;
  const b = p.badge;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}"><defs><mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="${s}" height="${s}"><rect width="${s}" height="${s}" fill="#fff"/><circle cx="${b.cx}" cy="${b.cy}" r="${b.r + b.knock}" fill="#000"/></mask></defs><g mask="url(#${id})"${state === '同步失败' ? ' opacity=".45"' : ''}>${m}</g><circle cx="${b.cx}" cy="${b.cy}" r="${b.r}" fill="${state === '同步中' ? col.sync : col.fail}"/></svg>`;
}

// 软件内标志：无底板，32 网格，界面里按 18 / 32 / 44 缩放显示
const logoSvg = () => `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">${mark({ c: 16, Rout: 14.5, w: 2.75, gap: 1.75, color: INK })}</svg>`;

// ---------- 写文件、栅格化、打 ico（只在直接运行时） ----------
if (process.argv[1] === fileURLToPath(import.meta.url)) {
fs.rmSync(OUT, { recursive: true, force: true });
for (const d of ['svg', 'png']) fs.mkdirSync(path.join(OUT, d), { recursive: true });
const jobs = [];
const put = (name, svg, size) => {
  const sp = path.join(OUT, 'svg', name + '.svg'); fs.writeFileSync(sp, svg);
  jobs.push({ type: 'svg', svg: sp, out: path.join(OUT, 'png', name + '.png'), size });
};
const SIZES = Object.keys(APP).map(Number).sort((a, b) => a - b);
for (const s of SIZES) put(`${NAME}-${s}`, appSvg(s), s);
for (const tb of Object.keys(TASKBAR)) for (const st of ['平常', '同步中', '同步失败']) for (const s of [16, 32]) put(`托盘-${tb}-${st}-${s}`, traySvg(s, tb, st), s);
fs.writeFileSync(path.join(OUT, 'logo-32.svg'), logoSvg());
for (const s of [18, 32, 44, 72]) jobs.push({ type: 'svg', svg: path.join(OUT, 'logo-32.svg'), out: path.join(OUT, 'png', `logo-${s}.png`), size: s });
fs.writeFileSync(path.join(OUT, 'jobs.json'), JSON.stringify(jobs));
execFileSync(ELECTRON, [RENDER, path.join(OUT, 'jobs.json')], { stdio: 'inherit', timeout: 120000 });

// ico：10 个 PNG 条目，结构与原「日食光环.ico」相同
const pngs = SIZES.map((s) => fs.readFileSync(path.join(OUT, 'png', `${NAME}-${s}.png`)));
const head = Buffer.alloc(6 + 16 * pngs.length);
head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
let off = head.length;
pngs.forEach((buf, i) => {
  const o = 6 + 16 * i, s = SIZES[i];
  head[o] = s >= 256 ? 0 : s; head[o + 1] = s >= 256 ? 0 : s; head[o + 2] = 0; head[o + 3] = 0;
  head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(buf.length, o + 8); head.writeUInt32LE(off, o + 12);
  off += buf.length;
});
fs.writeFileSync(path.join(OUT, `${NAME}.ico`), Buffer.concat([head, ...pngs]));
console.log('ok', jobs.length, 'png +', `${NAME}.ico`);
}
