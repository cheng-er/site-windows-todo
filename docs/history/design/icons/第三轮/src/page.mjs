// 拼对比页：单个 HTML，图片以 base64 内嵌，双击即可看。用法：node page.mjs（先跑 build.mjs 生成 PNG）
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ICONS, PALETTES, SIZES } from './icons.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const REPO = 'D:/CCSwitch/claude/site-windows-todo/build/resources/icon/png';
const ELECTRON = 'D:/CCSwitch/claude/site-windows-todo/node_modules/electron/dist/electron.exe';

const cache = new Map();
const b64 = (file) => { if (!cache.has(file)) cache.set(file, 'data:image/png;base64,' + fs.readFileSync(file).toString('base64')); return cache.get(file); };
// 按实际像素显示：宽高写成 CSS 像素，脚本再按设备像素比修正
const img = (file, size, cls = '') => `<img class="tp ${cls}" src="${b64(file)}" width="${size}" height="${size}" data-px="${size}" alt="">`;
const cand = (id, pal, s) => path.join(ROOT, 'png', id, `${id}-${pal}-${s}.png`);
const tray = (id, tk, s) => path.join(ROOT, 'png', id, `${id}-tray-${tk}-${s}.png`);
const cur = (s) => path.join(REPO, `日食光环-${s}.png`);
const curTray = (tk, s) => path.join(REPO, `托盘-${tk === 'light' ? '浅色' : '深色'}任务栏-平常-${s}.png`);
const ref = (k, s) => path.join(ROOT, '参照', `${k}-${s}.png`);

const COLS = [
  { key: 'cur', label: '现在：日食光环', file: (s) => cur(s), tray: (tk) => curTray(tk, 16) },
  ...ICONS.map((ic) => ({ key: ic.id, label: `${ic.id} ${ic.title}`, file: (s) => cand(ic.id, 'blue', s), tray: (tk) => tray(ic.id, tk, 16) })),
];
const REFS = [{ label: '参照：Edge', file: (s) => ref('edge', s) }, { label: '参照：UU远程', file: (s) => ref('uu', s) }];

const overviewRow = (s, bg) => `<tr class="${bg}"><th>${s}px</th>${[...COLS, ...REFS].map((c) => `<td>${img(c.file(s), s)}</td>`).join('')}</tr>`;
const overview = `<table class="ov"><tr><th></th>${[...COLS, ...REFS].map((c) => `<th class="h">${c.label}</th>`).join('')}</tr>
${[128, 48, 32, 24, 16].map((s) => overviewRow(s, 'light') + overviewRow(s, 'dark')).join('')}</table>`;

// 任务栏：高 48、每格 44、图标 24；运行中的应用下面有一道短横
const taskbar = (theme) => `<div class="tb ${theme}">${[...REFS, ...COLS].map((c, i) => `<div class="slot">${img(c.file(24), 24)}${i >= REFS.length ? '<i></i>' : ''}</div>`).join('')}</div>
<div class="tbl">${[...REFS, ...COLS].map((c) => `<span>${c.label.replace(/^参照：/, '').replace(/^现在：/, '现在 ').replace(/^(\w\d) .*/, '$1')}</span>`).join('')}</div>`;

// 托盘：16px 单色，右侧放一段时钟作对照
const trayArea = (theme) => `<div class="tray ${theme}">${COLS.map((c) => `<span class="ti" title="${c.label}">${img(c.tray(theme), 16)}</span>`).join('')}<span class="clk">21:30<br>2026/10/15</span></div>
<div class="trl">${COLS.map((c) => `<span>${c.key === 'cur' ? '现在' : c.key}</span>`).join('')}</div>`;

const desktop = `<div class="desk">${[...COLS].map((c) => `<div class="dk">${img(c.file(48), 48)}<div>闪记</div><small>${c.key === 'cur' ? '现在' : c.key}</small></div>`).join('')}</div>`;

const detail = (ic) => `<section class="card"><h3>${ic.id} · ${ic.dir} · ${ic.kind}：${ic.title}</h3><p class="note">${ic.note}</p>
<div class="flex"><div class="light pad">${img(cand(ic.id, 'blue', 256), 256)}</div><div class="dark pad">${img(cand(ic.id, 'blue', 256), 256)}</div>
<div><div class="lad light">${SIZES.slice(0, 8).map((s) => img(cand(ic.id, 'blue', s), s)).join('')}</div><div class="lad dark">${SIZES.slice(0, 8).map((s) => img(cand(ic.id, 'blue', s), s)).join('')}</div>
<p class="cap">16 / 20 / 24 / 32 / 40 / 48 / 64 / 96，实际像素</p></div></div>
<div class="flex pals">${Object.entries(PALETTES).map(([pk, p]) => `<div class="pal"><div class="light pad">${img(cand(ic.id, pk, 128), 128)} ${img(cand(ic.id, pk, 32), 32)} ${img(cand(ic.id, pk, 24), 24)}</div><div class="dark pad">${img(cand(ic.id, pk, 128), 128)} ${img(cand(ic.id, pk, 32), 32)} ${img(cand(ic.id, pk, 24), 24)}</div><p class="cap">${p.name}</p></div>`).join('')}
<div class="pal"><div class="light pad">${[16, 20, 24, 32].map((s) => img(tray(ic.id, 'light', s), s)).join(' ')}</div><div class="dark pad">${[16, 20, 24, 32].map((s) => img(tray(ic.id, 'dark', s), s)).join(' ')}</div><p class="cap">托盘单色 16 / 20 / 24 / 32</p></div></div>
</section>`;

const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>闪记 · 图标第三轮对比</title><style>
body{margin:0;padding:24px 32px 64px;font:14px/1.6 "Microsoft YaHei UI","Segoe UI",sans-serif;color:#1d1d1f;background:#fff}
h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:36px 0 10px;padding-top:12px;border-top:1px solid #e5e5ea}h3{font-size:15px;margin:0 0 4px}
.sub{color:#6e6e73;margin:0 0 16px}
.rec{background:#f5f5f7;border-radius:10px;padding:12px 18px;max-width:1100px}.rec li{margin:3px 0}
.light{background:#F3F3F3}.dark{background:#202020;color:#fff}
table.ov{border-collapse:collapse}table.ov th,table.ov td{padding:8px 10px;text-align:center;vertical-align:middle}
table.ov th.h{font-weight:600;font-size:12px;max-width:110px}table.ov tr>th:first-child{font-size:12px;color:#888;background:#fff}
.tb{display:flex;align-items:center;height:48px;padding:0 8px;width:max-content}.tb.light{background:#EEF1F6}.tb.dark{background:#1C1C1C}
.slot{width:44px;height:40px;margin:0 2px;display:flex;align-items:center;justify-content:center;position:relative;border-radius:4px}
.slot i{position:absolute;bottom:2px;width:6px;height:3px;border-radius:2px;background:#8a8a8a}
.tbl{display:flex;padding:0 8px;margin:2px 0 12px}.tbl span{width:48px;font-size:11px;color:#888;text-align:center}
.tray{display:flex;align-items:center;height:48px;padding:0 10px;width:max-content;gap:0}.tray.light{background:#EEF1F6;color:#1a1a1a}.tray.dark{background:#1C1C1C;color:#fff}
.ti{width:32px;display:flex;justify-content:center}.clk{margin-left:14px;font-size:12px;line-height:1.3;text-align:right}
.trl{display:flex;padding:0 10px;margin:2px 0 12px}.trl span{width:32px;font-size:11px;color:#888;text-align:center}
.desk{display:flex;gap:6px;padding:24px;width:max-content;border-radius:8px;background:linear-gradient(135deg,#3a6186,#89253e)}
.dk{width:84px;text-align:center;color:#fff;font-size:12px;text-shadow:0 1px 2px rgba(0,0,0,.6)}.dk div{margin-top:4px}.dk small{opacity:.7}
.card{margin:22px 0;padding:16px 18px;border:1px solid #e5e5ea;border-radius:12px;max-width:1500px}
.note{margin:0 0 12px;color:#3a3a3c}.flex{display:flex;gap:12px;align-items:flex-start;flex-wrap:wrap}
.pad{padding:14px;border-radius:8px;display:flex;align-items:center;gap:10px}
.lad{display:flex;align-items:flex-end;gap:12px;padding:12px 14px;border-radius:8px;margin-bottom:8px}
.cap{font-size:12px;color:#888;margin:4px 0 0}.pals{margin-top:12px}.pal .pad{margin-bottom:6px}
</style><body>
<h1>闪记 · 图标第三轮：三个方向 × 线 / 面</h1>
<p class="sub">2026-10-15 · 请在 100% 缩放下看（Ctrl+0）。小图都按实际像素显示，不放大。主配色为蓝，每个方案下方另附暖橙、墨色白底板两种配色。</p>
<div class="rec"><b>我的看法</b><ul>
<li><b>首推 A1 三叶结</b>：最接近“优美线条”，一条线到底，三瓣对应问题 / 待办 / 记录，有含义又不直白；浅色、深色任务栏都清楚，托盘单色版直接由主图简化而来。不足：16px 下交叉处的缝隙没了，只剩三叶轮廓（仍认得出）；三叶结本身是公共图形，别家也可能用。</li>
<li><b>次选 C1 双框相扣</b>：两节链环，寓意电脑和手机连在一起，线条干净。不足：16px 单色托盘有点像“眼睛”；链环容易让人联想到“链接 / 网址”类工具。</li>
<li><b>B1 勾破环、B2 疾笔勾</b>：一眼就知道是待办软件，小尺寸最清楚；但“勾”是这类软件最常见的符号，放在一堆待办图标里记忆点最弱。B2 和 Microsoft To Do 的勾有几分像。</li>
<li><b>A2 三叶花瓣、C2 双面叠影</b>：色块叠加，在任务栏上最醒目，接近 UU远程 的路数；但精致感不如线型。A2 容易被看成三圆韦恩图，C2 偏通用。</li>
<li><b>线型的共同代价</b>：A1、B1、C1 在任务栏 24px 下比 Edge、UU远程 这类实心图标“轻”一截（见第二节）。选定后可以把小尺寸的线再加粗一档，或者给线型配一块底板。</li>
<li><b>配色</b>：蓝在两种任务栏上都稳；暖橙最醒目，但和 Claude 的暖色调有些接近；墨色白底板最像 ChatGPT 的做法，深色任务栏上最清楚，浅色任务栏上白底板和背景贴得太近。</li>
</ul></div>

<h2>一、总览（主配色·蓝，与现在的图标和参照软件并排）</h2>${overview}
<h2>二、任务栏（24px，Windows 11 100% 缩放下的实际尺寸）</h2>
<p class="cap">左边两个是本机 Edge、UU远程 的真实图标，用来对比分量。</p>
${taskbar('light')}${taskbar('dark')}
<h2>三、托盘（16px 单色）</h2>${trayArea('light')}${trayArea('dark')}
<h2>四、桌面快捷方式（48px）</h2>${desktop}
<h2>五、逐个方案</h2>${ICONS.map(detail).join('')}
<script>
// 屏幕缩放不是 100% 时，按设备像素比缩小，保证一个图片像素对一个屏幕像素
const r = window.devicePixelRatio || 1;
if (r !== 1) document.querySelectorAll('img.tp').forEach((e) => { const s = +e.dataset.px / r; e.width = s; e.height = s; });
</script></body></html>`;

const out = path.join(ROOT, '对比.html');
fs.writeFileSync(out, html);
console.log('written', out, (fs.statSync(out).size / 1024).toFixed(0) + 'KB');
fs.writeFileSync(path.join(ROOT, 'jobs-final.json'), JSON.stringify([{ type: 'page', html: out, outPrefix: path.join(ROOT, 'review', 'page'), width: 1880, tile: 1000 }]));
execFileSync(ELECTRON, [path.join(import.meta.dirname, 'render.cjs'), path.join(ROOT, 'jobs-final.json')], { stdio: 'inherit', timeout: 120000 });
console.log(fs.readdirSync(path.join(ROOT, 'review')).filter((f) => f.startsWith('page')).join(' '));
