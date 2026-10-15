// 六个候选图标的几何。归一化坐标：画布中心为原点，图形外沿（含线宽）落在半径 1 内；
// 按目标尺寸换算成像素，小尺寸单独加粗线条、取消交叉处的间隙。
export const SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];

const f = (n) => { const v = Math.round(n * 10000) / 10000; return Object.is(v, -0) ? '0' : String(v); };
const fp = (p) => `${f(p[0])} ${f(p[1])}`;
export const polyD = (pts, closed) => 'M' + pts.map(fp).join('L') + (closed ? 'Z' : '');

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mul = (a, k) => [a[0] * k, a[1] * k];
const len = (a) => Math.hypot(a[0], a[1]);
const norm = (a) => mul(a, 1 / len(a));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const rot = (p, deg) => { const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r); return [p[0] * c - p[1] * s, p[0] * s + p[1] * c]; };

// ---------- 折线工具：弧长、取点、截段、求交 ----------
function cumLen(pts, closed) {
  const c = [0];
  for (let i = 1; i < pts.length; i++) c.push(c[i - 1] + len(sub(pts[i], pts[i - 1])));
  const total = closed ? c[c.length - 1] + len(sub(pts[0], pts[pts.length - 1])) : c[c.length - 1];
  return { c, total };
}
function pointAt(pts, L, s, closed) {
  const n = pts.length;
  if (closed) s = ((s % L.total) + L.total) % L.total; else s = Math.max(0, Math.min(L.total, s));
  if (closed && s >= L.c[n - 1]) { const t = (s - L.c[n - 1]) / (L.total - L.c[n - 1]); return add(pts[n - 1], mul(sub(pts[0], pts[n - 1]), t)); }
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (L.c[m] <= s) lo = m; else hi = m; }
  const t = (s - L.c[lo]) / (L.c[hi] - L.c[lo] || 1);
  return add(pts[lo], mul(sub(pts[hi], pts[lo]), t));
}
const subPath = (st, s0, s1) => { const n = Math.max(2, Math.ceil((s1 - s0) / 0.004)); const o = []; for (let i = 0; i <= n; i++) o.push(pointAt(st.pts, st.L, s0 + ((s1 - s0) * i) / n, st.closed)); return o; };
const tangentAt = (st, s) => norm(sub(pointAt(st.pts, st.L, s + 0.002, st.closed), pointAt(st.pts, st.L, s - 0.002, st.closed)));
function segX(p1, p2, p3, p4) {
  const r = sub(p2, p1), q = sub(p4, p3), d = cross(r, q);
  if (Math.abs(d) < 1e-14) return null;
  const w = sub(p3, p1), t = cross(w, q) / d, u = cross(w, r) / d;
  return t >= 0 && t < 1 && u >= 0 && u < 1 ? { t, u } : null;
}
// 两条（或同一条）折线的交点；返回弧长位置和分数下标
function crossings(A, B, self) {
  const res = [], nA = A.closed ? A.pts.length : A.pts.length - 1, nB = B.closed ? B.pts.length : B.pts.length - 1;
  for (let i = 0; i < nA; i++) {
    const a1 = A.pts[i], a2 = A.pts[(i + 1) % A.pts.length];
    for (let j = self ? i + 2 : 0; j < nB; j++) {
      if (self && A.closed && i === 0 && j === nA - 1) continue;
      const b1 = B.pts[j], b2 = B.pts[(j + 1) % B.pts.length];
      const x = segX(a1, a2, b1, b2);
      if (!x) continue;
      res.push({ sa: A.L.c[i] + x.t * len(sub(a2, a1)), sb: B.L.c[j] + x.u * len(sub(b2, b1)), ia: i + x.t, ib: j + x.u, p: add(a1, mul(sub(a2, a1), x.t)) });
    }
  }
  return res;
}
// 按外接框居中，并缩放到半宽 / 半高的较大者等于 R（三重对称图形按几何中心放会偏上）
function boxOf(pts) { let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity; for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, h: Math.max(x1 - x0, y1 - y0) / 2 }; }
function fitBox(pts, R) { const b = boxOf(pts); return pts.map(([x, y]) => [((x - b.cx) * R) / b.h, ((y - b.cy) * R) / b.h]); }
const strand = (pts, closed, paint) => { const st = { pts, closed, paint }; st.L = cumLen(pts, closed); return st; };

// 线条交织：压在下面的一股在交叉处留出间隙（遮罩挖空，间隙边平行于上面那股）
function weave(strands, xs, w, g, idp) {
  const defs = [], body = [], masks = {};
  for (const c of xs) {
    const so = strands[c.over.k], su = strands[c.under.k];
    const to = tangentAt(so, c.over.s), tu = tangentAt(su, c.under.s);
    const sin = Math.abs(cross(to, tu)), cos = Math.abs(dot(to, tu));
    c.half = ((w / 2 + g) * cos) / sin + w / 2 / sin + 0.35 * w;
    c.seg = subPath(so, c.over.s - c.half, c.over.s + c.half);
    c.segExt = subPath(so, c.over.s - c.half - 0.6 * w, c.over.s + c.half + 0.6 * w);
    if (g > 0) (masks[c.under.k] ||= []).push(c);
  }
  strands.forEach((st, k) => {
    let m = '';
    if (masks[k]) {
      const id = `${idp}m${k}`;
      defs.push(`<mask id="${id}" maskUnits="userSpaceOnUse" x="-2" y="-2" width="4" height="4"><rect x="-2" y="-2" width="4" height="4" fill="#fff"/>${masks[k].map((c) => `<path d="${polyD(c.seg, false)}" fill="none" stroke="#000" stroke-width="${f(w + 2 * g)}"/>`).join('')}</mask>`);
      m = ` mask="url(#${id})"`;
    }
    body.push(`<path d="${polyD(st.pts, st.closed)}" fill="none" stroke="${st.paint}" stroke-width="${f(w)}" stroke-linejoin="round" stroke-linecap="round"${m}/>`);
  });
  // 自交被一并挖掉的上股补画回来；无间隙时靠补画决定上下次序
  for (const c of xs) if ((g > 0 && c.over.k === c.under.k) || g === 0) body.push(`<path d="${polyD(c.segExt, false)}" fill="none" stroke="${strands[c.over.k].paint}" stroke-width="${f(w)}"/>`);
  return { defs, body };
}

// ---------- A1 三向交织·线：一条线打成三叶结，三个叶瓣对应问题 / 待办 / 记录 ----------
function A1(o) {
  // 经典三叶结 x = sin t + q·sin 2t，y = cos t − q·cos 2t（q = 2 为标准形；q 越大叶瓣越大、中间三角越小）
  const q = o.q ?? 2, N = 1440, R = 1 - o.w / 2, r0 = o.rot ?? 0;
  let pts = [];
  for (let i = 0; i < N; i++) { const t = (2 * Math.PI * i) / N; pts.push(rot([Math.sin(t) + q * Math.sin(2 * t), Math.cos(t) - q * Math.cos(2 * t)], r0)); }
  pts = fitBox(pts, R);
  const st = strand(pts, true, o.paint);
  const z = (idx) => -Math.sin((3 * 2 * Math.PI * idx) / N);
  const xs = crossings(st, st, true).map((x) => (z(x.ia) > z(x.ib) ? { over: { k: 0, s: x.sa }, under: { k: 0, s: x.sb } } : { over: { k: 0, s: x.sb }, under: { k: 0, s: x.sa } }));
  return weave([st], xs, o.w, o.g, o.idp);
}

// ---------- A2 三向交织·面：三片椭圆叶片呈风车排布，重叠处逐层加深 ----------
function A2(o) {
  const d = o.d ?? 0.36, a = o.a ?? 0.62, b = o.b ?? 0.34, tilt = o.tilt ?? 25, base = o.rot ?? -90;
  const E = [0, 1, 2].map((k) => { const al = ((base + 120 * k) * Math.PI) / 180; return { cx: d * Math.cos(al), cy: d * Math.sin(al), ang: base + 120 * k + tilt }; });
  const all = [];
  for (const e of E) { const th = (e.ang * Math.PI) / 180; for (let i = 0; i < 720; i++) { const t = (2 * Math.PI * i) / 720; all.push([e.cx + a * Math.cos(t) * Math.cos(th) - b * Math.sin(t) * Math.sin(th), e.cy + a * Math.cos(t) * Math.sin(th) + b * Math.sin(t) * Math.cos(th)]); } }
  const bx = boxOf(all), s = 1 / bx.h;
  const X = (k) => f((E[k].cx - bx.cx) * s), Y = (k) => f((E[k].cy - bx.cy) * s);
  const el = (k, fill) => `<ellipse cx="${X(k)}" cy="${Y(k)}" rx="${f(a * s)}" ry="${f(b * s)}" transform="rotate(${f(E[k].ang)} ${X(k)} ${Y(k)})" fill="${fill}"/>`;
  const p = o.idp;
  const defs = [0, 1, 2].map((k) => `<clipPath id="${p}e${k}">${el(k, '#000')}</clipPath>`);
  const { L, M, D } = o.fills;
  // 裁剪套在不带变换的 <g> 上，裁剪区才不会跟着被裁的椭圆一起旋转
  const clip = (k, inner) => `<g clip-path="url(#${p}e${k})">${inner}</g>`;
  if (o.mono) {
    // 托盘单色：每片在下一片经过处让出一道缝（风车式循环压叠），中心留空
    const mdefs = [0, 1, 2].map((k) => `<mask id="${p}k${k}" maskUnits="userSpaceOnUse" x="-2" y="-2" width="4" height="4"><rect x="-2" y="-2" width="4" height="4" fill="#fff"/>${el((k + 1) % 3, '#000').replace('/>', ` stroke="#000" stroke-width="${f(2 * o.gap)}"/>`)}</mask>`);
    return { defs: mdefs, body: [0, 1, 2].map((k) => `<g mask="url(#${p}k${k})">${el(k, o.mono)}</g>`) };
  }
  const body = [el(0, L), el(1, L), el(2, L), clip(0, el(1, M)), clip(1, el(2, M)), clip(2, el(0, M)), clip(0, clip(1, el(2, D)))];
  return { defs, body };
}

// ---------- B1 一笔闪勾·线：勾从圆环的缺口里冲出去 ----------
function B1(o) {
  const w = o.w, g = Math.max(o.g, o.gMin ?? 0), R = 1 - w / 2;
  const S = o.S ?? [-0.44, 0.02], V = o.V ?? [-0.13, 0.33], ang = ((o.armDeg ?? 50) * Math.PI) / 180, d = [Math.cos(ang), -Math.sin(ang)];
  const b = dot(V, d), cc = dot(V, V) - R * R, E = add(V, mul(d, -b + Math.sqrt(b * b - cc)));
  const thE = Math.atan2(E[1], E[0]);
  const distSeg = (p) => { const t = Math.max(0, Math.min(1, dot(sub(p, V), sub(E, V)) / dot(sub(E, V), sub(E, V)))); return len(sub(p, add(V, mul(sub(E, V), t)))); };
  const on = (a) => [R * Math.cos(a), R * Math.sin(a)];
  let d1 = 0; while (distSeg(on(thE + d1)) < w + g) d1 += 0.002;
  let d2 = 0; while (distSeg(on(thE - d2)) < w + g) d2 += 0.002;
  const a0 = thE + d1, a1 = thE - d2 + 2 * Math.PI;
  const ring = `M${fp(on(a0))}A${f(R)} ${f(R)} 0 1 1 ${fp(on(a1))}`;
  const chk = `M${fp(S)}L${fp(V)}L${fp(E)}`;
  const st = `fill="none" stroke="${o.paint}" stroke-width="${f(w)}" stroke-linecap="round" stroke-linejoin="round"`;
  return { defs: [], body: [`<path d="${ring}" ${st}/>`, `<path d="${chk}" ${st}/>`] };
}

// ---------- B2 一笔闪勾·面：一笔由粗到细的勾，像快速划过的一笔 ----------
function chaikin(pts, it) {
  for (let k = 0; k < it; k++) {
    const q = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) { const a = pts[i], b = pts[i + 1]; q.push(add(mul(a, 0.75), mul(b, 0.25)), add(mul(a, 0.25), mul(b, 0.75))); }
    q.push(pts[pts.length - 1]); pts = q;
  }
  return pts;
}
function resample(pts, n) { const st = strand(pts, false); const o = []; for (let i = 0; i <= n; i++) o.push(pointAt(pts, st.L, (st.L.total * i) / n, false)); return o; }
function B2(o) {
  const S = o.S ?? [-0.80, -0.02], V = o.V ?? [-0.30, 0.50], M = o.M ?? [0.24, -0.02], E = o.E ?? [0.84, -0.74];
  const ctrl = [S, add(V, mul(sub(S, V), 0.16)), V, add(V, mul(sub(M, V), 0.14)), M, E];
  const c = resample(chaikin(ctrl, 6), 360);
  // 离顶点最近处作为粗细分界
  let iv = 0; c.forEach((p, i) => { if (len(sub(p, V)) < len(sub(c[iv], V))) iv = i; });
  const uV = iv / 360, h0 = o.h0 ?? 0.11, hV = o.hV ?? 0.13, tip = o.tip ?? 0.012;
  const hAt = (u) => (u <= uV ? h0 + (hV - h0) * Math.sin((u / uV) * Math.PI / 2) : tip + (hV - tip) * (1 - (u - uV) / (1 - uV)) * (1 + 0.55 * ((u - uV) / (1 - uV))));
  const left = [], right = [];
  c.forEach((p, i) => { const tA = norm(sub(c[Math.min(360, i + 1)], c[Math.max(0, i - 1)])); const n = [-tA[1], tA[0]]; const h = hAt(i / 360); left.push(add(p, mul(n, h))); right.push(sub(p, mul(n, h))); });
  const arc = (ctr, r, a0, a1, steps) => { const o2 = []; for (let i = 1; i < steps; i++) { const a = a0 + ((a1 - a0) * i) / steps; o2.push(add(ctr, [r * Math.cos(a), r * Math.sin(a)])); } return o2; };
  const t0 = norm(sub(c[1], c[0])), a0 = Math.atan2(t0[1], t0[0]);
  const t1 = norm(sub(c[360], c[359])), a1 = Math.atan2(t1[1], t1[0]);
  const outline = [...left, ...arc(c[360], tip, a1 + Math.PI / 2, a1 - Math.PI / 2, 10), ...right.reverse(), ...arc(c[0], h0, a0 - Math.PI / 2, a0 - (3 * Math.PI) / 2, 40)];
  // 按外接框居中、缩放到半边长 1；渐变端点跟着同一变换
  const bx = boxOf(outline), tf = (p) => [(p[0] - bx.cx) / bx.h, (p[1] - bx.cy) / bx.h];
  const sc = outline.map(tf), S2 = tf(S), E2 = tf(E);
  const gid = `${o.idp}sw`;
  const defs = [`<linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="${f(S2[0])}" y1="${f(S2[1])}" x2="${f(E2[0])}" y2="${f(E2[1])}"><stop offset="0" stop-color="${o.fills.D}"/><stop offset="1" stop-color="${o.fills.L}"/></linearGradient>`];
  return { defs, body: [`<path d="${polyD(sc, true)}" fill="${o.mono ?? `url(#${gid})`}"/>`] };
}

// ---------- C1 双面叠合·线：两个圆角方框扣在一起，像电脑和手机连成一环 ----------
function squircle(cx, cy, h, n, N = 960) {
  const o = [];
  for (let i = 0; i < N; i++) { const t = (2 * Math.PI * i) / N, c = Math.cos(t), s = Math.sin(t); o.push([cx + h * Math.sign(c) * Math.abs(c) ** (2 / n), cy + h * Math.sign(s) * Math.abs(s) ** (2 / n)]); }
  return o;
}
function C1(o) {
  const off = o.off ?? 0.27, n = o.n ?? 4, r = o.rot ?? 0;
  let pa = squircle(-off, -off, 1 - off, n).map((p) => rot(p, r)), pb = squircle(off, off, 1 - off, n).map((p) => rot(p, r));
  // 外沿（中心线 + 半线宽）收到半径 1 以内
  let m = 0; [...pa, ...pb].forEach((p) => { m = Math.max(m, Math.abs(p[0]), Math.abs(p[1])); });
  const k = (1 - o.w / 2) / m; pa = pa.map((p) => mul(p, k)); pb = pb.map((p) => mul(p, k));
  const A = strand(pa, true, o.paintA), B = strand(pb, true, o.paintB);
  const xs = crossings(A, B, false).map((x) => { const q = rot(x.p, -r); return q[0] > q[1] ? { over: { k: 0, s: x.sa }, under: { k: 1, s: x.sb } } : { over: { k: 1, s: x.sb }, under: { k: 0, s: x.sa } }; });
  const res = weave([A, B], xs, o.w, o.g, o.idp);
  return res;
}

// ---------- C2 双面叠合·面：两块圆角面叠在一起，重叠处加深 ----------
function C2(o) {
  const off = o.off ?? 0.27, n = o.n ?? 4, r = o.rot ?? 0;
  const A = squircle(-off, -off, 1 - off, n).map((p) => rot(p, r)), B = squircle(off, off, 1 - off, n).map((p) => rot(p, r));
  // 实际外沿可能略超 1，收回来
  let m = 0; [...A, ...B].forEach((p) => { m = Math.max(m, Math.abs(p[0]), Math.abs(p[1])); });
  const dA = polyD(A.map((p) => mul(p, 1 / m)), true), dB = polyD(B.map((p) => mul(p, 1 / m)), true);
  const { L, M, D } = o.fills, cid = `${o.idp}ca`;
  if (o.mono) {
    // 托盘单色：左片在右片边缘让出一道缝
    const mid = `${o.idp}kb`;
    return { defs: [`<mask id="${mid}" maskUnits="userSpaceOnUse" x="-2" y="-2" width="4" height="4"><rect x="-2" y="-2" width="4" height="4" fill="#fff"/><path d="${dB}" fill="#000" stroke="#000" stroke-width="${f(2 * o.gap)}"/></mask>`],
      body: [`<path d="${dA}" fill="${o.mono}" mask="url(#${mid})"/>`, `<path d="${dB}" fill="${o.mono}"/>`] };
  }
  return { defs: [`<clipPath id="${cid}"><path d="${dA}"/></clipPath>`], body: [`<path d="${dA}" fill="${o.ACol ?? L}"/>`, `<path d="${dB}" fill="${o.BCol ?? M}"/>`, `<path d="${dB}" fill="${D}" clip-path="url(#${cid})"/>`] };
}

// ---------- 配色 ----------
export const PALETTES = {
  blue: { name: '蓝', L: '#5CC3FF', M: '#2F7BFF', D: '#1E4FDB', g0: '#4A90FF', g1: '#2453EA' },
  warm: { name: '暖橙', L: '#FFC25A', M: '#FF8A3D', D: '#E8572E', g0: '#FF9E3D', g1: '#EE5D2F' },
  ink: { name: '墨·白底板', L: '#A7A7AD', M: '#5C5C62', D: '#1D1D1F', g0: '#2E2E31', g1: '#1D1D1F', plate: '#FFFFFF' },
};

// ---------- 尺寸换算 ----------
const MARGIN = { 16: 0.5, 20: 0.75, 24: 1, 32: 1.25, 40: 1.5, 48: 2, 64: 2.5, 96: 4, 128: 5, 256: 10 };
const PLATE_MARGIN = { 16: 0.5, 20: 0.5, 24: 1, 32: 1, 40: 1.5, 48: 2, 64: 2.5, 96: 4, 128: 6, 256: 12 };
const MIN_W = { 16: 1.6, 20: 1.9, 24: 2.2, 32: 2.6, 40: 3, 48: 3.4 };

function plateSvg(size, color) {
  const m = PLATE_MARGIN[size], h = size / 2 - m, c = size / 2, pts = [];
  for (let i = 0; i < 720; i++) { const t = (2 * Math.PI * i) / 720, co = Math.cos(t), si = Math.sin(t); pts.push([c + h * Math.sign(co) * Math.abs(co) ** 0.4, c + h * Math.sign(si) * Math.abs(si) ** 0.4]); }
  const inner = pts.map(([x, y]) => [c + (x - c) * (h - 0.5) / h, c + (y - c) * (h - 0.5) / h]);
  return `<path d="${polyD(pts, true)}" fill="${color}"/><path d="${polyD(inner, true)}" fill="none" stroke="#000" stroke-opacity=".12" stroke-width="1"/>`;
}

export const ICONS = [
  { id: 'A1', dir: '三向交织', kind: '线', title: '三叶结', note: '一条线打成三叶结：三个叶瓣对应问题、待办、记录，一笔连到底、互相穿插。' },
  { id: 'A2', dir: '三向交织', kind: '面', title: '三叶花瓣', note: '三片椭圆叶片围成三叶，两两重叠处加深、中心最深；三类事项汇到中心。' },
  { id: 'B1', dir: '一笔闪勾', kind: '线', title: '勾破环', note: '勾从圆环的缺口里冲出去：完成了、而且快。圆环和勾同粗同色。' },
  { id: 'B2', dir: '一笔闪勾', kind: '面', title: '疾笔勾', note: '一笔由粗到细的勾，像快速划过的一笔；颜色顺着笔势由深到浅。' },
  { id: 'C1', dir: '双面叠合', kind: '线', title: '双框相扣', note: '两个圆角方框互相扣住：电脑和手机连成一环，一深一浅。' },
  { id: 'C2', dir: '双面叠合', kind: '面', title: '双面叠影', note: '两块圆角面错开叠放，重叠处加深：两端的内容在中间汇合。' },
];

// 生成单个尺寸的 SVG。mono：托盘单色（传颜色）
export function iconSvg(id, size, palKey, { mono = null, tweak = {} } = {}) {
  const pal = PALETTES[palKey], plate = !mono && !!pal.plate;
  const k = plate ? (size / 2 - PLATE_MARGIN[size]) * 0.64 : size / 2 - MARGIN[size];
  const idp = `${id}${palKey}${size}${mono ? 'm' : ''}`;
  const lineW = (wBase) => Math.max(wBase, (MIN_W[size] ?? 0) / k);
  const gap = (gBase) => { const px = gBase * k; return size < 32 ? 0 : Math.max(px, 1.25) / k; };
  const gid = `${idp}g`;
  const grad = `<linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="-1" y1="-1" x2="1" y2="1"><stop offset="0" stop-color="${pal.g0}"/><stop offset="1" stop-color="${pal.g1}"/></linearGradient>`;
  const paint = mono ?? `url(#${gid})`;
  const fills = mono ? { L: mono, M: mono, D: mono } : pal;
  const t = tweak[id] ?? {};
  let g;
  if (id === 'A1') g = A1({ w: lineW(t.w ?? 0.17), g: gap(t.g ?? 0.075), q: t.q, rot: t.rot, paint, idp });
  else if (id === 'A2') g = A2({ ...t, fills, mono, gap: Math.max(1, 0.04 * k) / k, idp });
  else if (id === 'B1') g = B1({ w: lineW(t.w ?? 0.16), g: Math.max(gap(t.g ?? 0.08), 1 / k), S: t.S, V: t.V, armDeg: t.armDeg, paint, idp });
  else if (id === 'B2') g = B2({ ...t, fills, mono, idp });
  else if (id === 'C1') g = C1({ w: lineW(t.w ?? 0.15), g: gap(t.g ?? 0.07), off: t.off, n: t.n, rot: t.rot, hK: t.hK, paintA: mono ?? paint, paintB: mono ?? (t.twoTone === false ? paint : pal.L), idp });
  else if (id === 'C2') g = C2({ ...t, fills, mono, gap: Math.max(1, 0.04 * k) / k, idp });
  const body = g.body.join('');
  const c = size / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${plate ? plateSvg(size, pal.plate) : ''}<defs>${mono ? '' : grad}${g.defs.join('')}</defs><g transform="translate(${c} ${c}) scale(${f(k)})">${body}</g></svg>`;
}
