// 定稿预览页：单个 HTML，图片内嵌。用法：node preview.mjs（先跑 final.mjs）
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HERE = import.meta.dirname, OUT = path.join(HERE, 'out'), PNG = path.join(OUT, 'png');
const ELECTRON = 'D:/CCSwitch/claude/site-windows-todo/node_modules/electron/dist/electron.exe';
const RENDER = path.resolve(HERE, '../src/render.cjs');
const REF = path.resolve(HERE, '../参照');
const OLD = path.join(HERE, 'out-148', 'png'); // 1.4.8 白底墨勾，作对照

const cache = new Map();
const b64 = (file) => { if (!cache.has(file)) cache.set(file, 'data:image/png;base64,' + fs.readFileSync(file).toString('base64')); return cache.get(file); };
const img = (file, size, zoom = 1) => `<img class="${zoom > 1 ? 'px' : 'tp'}" src="${b64(file)}" width="${size * zoom}" height="${size * zoom}" data-px="${size}" alt="">`;
const app = (s) => path.join(PNG, `勾破环-${s}.png`);
const tray = (tb, st, s) => path.join(PNG, `托盘-${tb}-${st}-${s}.png`);
const SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
const STATES = ['平常', '同步中', '同步失败'];

const ladder = (bg) => `<div class="lad ${bg}">${SIZES.map((s) => `<figure>${img(app(s), s)}<figcaption>${s}</figcaption></figure>`).join('')}</div>`;
const zoomRow = (bg) => `<div class="lad ${bg}">${[16, 20, 24, 32].map((s) => `<figure>${img(app(s), s, 6)}<figcaption>${s} ×6</figcaption></figure>`).join('')}</div>`;
const trayBlock = (tb, bg) => `<div class="lad ${bg}">${STATES.map((st) => `<figure>${img(tray(tb, st, 16), 16)} ${img(tray(tb, st, 32), 32)}<br>${img(tray(tb, st, 16), 16, 6)}<figcaption>${st}</figcaption></figure>`).join('')}</div>`;
const slot = (file) => `<div class="slot">${img(file, 24)}</div>`;
const taskbar = (bg) => `<div class="tb ${bg}">${slot(path.join(REF, 'edge-24.png'))}${slot(path.join(REF, 'uu-24.png'))}${slot(path.join(OLD, '勾破环-24.png'))}${slot(app(24))}</div><div class="tbl"><span>Edge</span><span>UU远程</span><span>1.4.8</span><span>1.4.9</span></div>`;
const trayArea = (tb, bg) => `<div class="tray ${bg}">${STATES.map((st) => `<span class="ti">${img(tray(tb, st, 16), 16)}</span>`).join('')}<span class="clk">21:30<br>2026/10/15</span></div>`;
const logoRow = `<div class="lad side">${[18, 32, 44].map((s) => `<figure>${img(path.join(PNG, `logo-${s}.png`), s)}<figcaption>${s}</figcaption></figure>`).join('')}<figure class="sidetb">${img(path.join(PNG, 'logo-18.png'), 18)}<b>闪记</b><figcaption>侧栏顶部示意</figcaption></figure></div>`;

const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>闪记 · 图标定稿：勾破环（1.4.9）</title><style>
body{margin:0;padding:24px 32px 64px;font:14px/1.6 "Microsoft YaHei UI","Segoe UI",sans-serif;color:#1d1d1f}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:30px 0 10px;padding-top:12px;border-top:1px solid #e5e5ea}.sub{color:#6e6e73;margin:0 0 12px}
.light{background:#F3F3F3}.dark{background:#202020;color:#ddd}.side{background:#f1f0ed}
.lad{display:flex;align-items:flex-end;gap:18px;padding:14px 16px;border-radius:8px;margin-bottom:8px;width:max-content}
figure{margin:0;text-align:center}figcaption{font-size:11px;color:#888;margin-top:4px}
.px{image-rendering:pixelated}
.tb{display:flex;align-items:center;height:48px;padding:0 8px;width:max-content}.tb.light{background:#EEF1F6}.tb.dark{background:#1C1C1C}
.slot{width:44px;height:40px;margin:0 2px;display:flex;align-items:center;justify-content:center}
.tbl{display:flex;padding:0 8px;margin:2px 0 12px}.tbl span{width:48px;font-size:11px;color:#888;text-align:center}
.tray{display:flex;align-items:center;height:48px;padding:0 10px;width:max-content;margin-bottom:8px}.tray.light{background:#EEF1F6;color:#1a1a1a}.tray.dark{background:#1C1C1C;color:#fff}
.ti{width:32px;display:flex;justify-content:center}.clk{margin-left:14px;font-size:12px;line-height:1.3;text-align:right}
.desk{display:flex;gap:6px;padding:24px;width:max-content;border-radius:8px}
.dk{width:84px;text-align:center;color:#fff;font-size:12px;text-shadow:0 1px 2px rgba(0,0,0,.6)}
.sidetb{display:flex;align-items:center;gap:8px;padding:6px 10px;background:#f1f0ed}.sidetb b{font-size:14px;color:#1f1e1b}
</style><body>
<h1>闪记 · 图标定稿：勾破环（蓝底板 · 白勾环，1.4.9）</h1>
<p class="sub">2026-10-15 · 请在 100% 缩放下看。小尺寸各自手调：环半径、线宽、缝宽对齐整像素。应用图标为蓝色渐变底板、白色勾环（约占底板宽 86%）；托盘与软件内标志仍是墨色 / 单色。</p>
<h2>一、应用图标 10 个尺寸（实际像素）</h2>${ladder('light')}${ladder('dark')}
<h2>二、小尺寸放大 6 倍（看像素）</h2>${zoomRow('light')}${zoomRow('dark')}
<h2>三、任务栏（24px）</h2>${taskbar('light')}${taskbar('dark')}
<h2>四、托盘三态（16 / 32，另放大 6 倍）</h2>
<p class="sub">平常：只有勾破环。同步中：右下角蓝点。同步失败：图形变淡 + 右下角红点。</p>
${trayBlock('浅色任务栏', 'light')}${trayBlock('深色任务栏', 'dark')}${trayArea('浅色任务栏', 'light')}${trayArea('深色任务栏', 'dark')}
<h2>五、桌面快捷方式（48px）</h2>
<div class="desk" style="background:linear-gradient(135deg,#3a6186,#89253e)"><div class="dk">${img(app(48), 48)}<div>闪记</div></div><div class="dk">${img(path.join(REF, 'edge-48.png'), 48)}<div>Edge</div></div><div class="dk">${img(path.join(REF, 'uu-48.png'), 48)}<div>UU远程</div></div></div>
<h2>六、软件内标志（无底板，界面侧栏底色上）</h2>${logoRow}
<script>const r = window.devicePixelRatio || 1; if (r !== 1) document.querySelectorAll('img.tp').forEach((e) => { const s = +e.dataset.px / r; e.width = s; e.height = s; });</script>
</body></html>`;

const out = path.resolve(HERE, '..', '定稿预览.html');
fs.writeFileSync(out, html);
fs.writeFileSync(path.join(OUT, 'jobs-page.json'), JSON.stringify([{ type: 'page', html: out, outPrefix: path.join(OUT, 'shot'), width: 1500, tile: 1000 }]));
execFileSync(ELECTRON, [RENDER, path.join(OUT, 'jobs-page.json')], { stdio: 'inherit', timeout: 120000 });
console.log(fs.readdirSync(OUT).filter((f) => f.startsWith('shot')).join(' '));
