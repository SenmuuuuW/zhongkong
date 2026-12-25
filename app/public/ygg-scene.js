'use strict';
// Yggdrasil 的那棵树，直接用 WebGL2 画，不用别的库。
// 三种树，同一套丝：总览那棵一根枝是一个职位（ygg-home.js），项目里那棵一根枝是一件活、一片叶子是一件做完的（ygg-project.js），
// 「阵型」页那棵长成选中的那种打法、一片叶子是用它走完的一局（ygg-form.js，形状在 ygg-shape.js）。
// 一条根是一家 AI（平时三条，打开了 DeepSeek Harness 就长出第四条），主干都是项目经理；换一棵树看的时候，丝从旧的样子重新编成新的。
// 规矩：树平时不发光。亮着的每一根丝都是一件真的事（正在做、等用户、没做成），不拿假的光点撑场面。
// 玻璃也在这里画：把面板的位置交给着色器，边上折射、里面磨砂、朝着树的那条边会接住树的光。
window.yggScene = (() => {
  const SEG = 112; // 一根光丝取多少个点
  const ROOT_SEG = 38; // 其中多少个在土里
  const HEART = [0, 0.5, 0];
  const TOP = 0.92; // 主干到这里开始分枝
  const cv = document.createElement('canvas');
  cv.id = 'yggCanvas';
  cv.setAttribute('aria-hidden', 'true');
  let gl = null;
  let P = {};
  let tree = null;
  let tex = {};
  let fb = {};
  let W = 0, H = 0, sw = 0, sh = 0, dpr = 1;
  let jobs = [];
  let focus = { mode: 0, limb: -1, eng: -1 }; // 指着哪根枝（1）、哪条根（2）
  let hiK = 0; // 指着的亮一点、其余暗下去，慢慢过去
  let vital = [1, 1, 1, 1], vit = [1, 1, 1, 1]; // 每条根还剩多少额度，越少越干
  let bloom = 1; // 叶子和枝头的光点张开了多少：换了树，丝编好了才张开
  let morph = 1, growing = []; // 换了工具：丝从一条根挪到另一条；正在长出来的丝
  let last = 0, clock = 0, lastDraw = 0, busyUntil = 0;
  let quality = 1;
  const onFrame = [];
  let ready = false;
  const root = document.documentElement;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const ptr = { x: 0, y: 0, tx: 0, ty: 0, px: -9999, py: -9999, moved: 0 };

  // ---------- 小工具 ----------
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.0;
  const mix = (a, b, k) => a + (b - a) * k;
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  // ---------- 长树 ----------
  // 空间占领：一团团光点是养分，枝条朝最近的养分长，吃掉就没了。长出来的分叉和真的树一样没有规律
  function colonize(start, pts, step, reach, kill, max) {
    const nodes = start[0].p ? start.slice() : start.map((p, i) => ({ p, up: i - 1 }));
    const cell = reach;
    const key = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
    const grid = new Map();
    const put = (i) => { const k = key(...nodes[i].p); (grid.get(k) || grid.set(k, []).get(k)).push(i); };
    nodes.forEach((_, i) => put(i));
    let live = pts.slice();
    for (let it = 0; it < max && live.length; it += 1) {
      const pull = new Map();
      const keep = [];
      for (const a of live) {
        let best = -1, bd = reach * reach;
        const cx = Math.floor(a[0] / cell), cy = Math.floor(a[1] / cell), cz = Math.floor(a[2] / cell);
        for (let x = cx - 1; x <= cx + 1; x += 1) for (let y = cy - 1; y <= cy + 1; y += 1) for (let z = cz - 1; z <= cz + 1; z += 1) {
          const g = grid.get(`${x},${y},${z}`);
          if (g) for (const i of g) {
            const q = nodes[i].p, d = (q[0] - a[0]) ** 2 + (q[1] - a[1]) ** 2 + (q[2] - a[2]) ** 2;
            if (d < bd) { bd = d; best = i; }
          }
        }
        if (best < 0) { keep.push(a); continue; }
        if (bd < kill * kill) continue;
        keep.push(a);
        const q = nodes[best].p, d = Math.sqrt(bd), v = pull.get(best) || pull.set(best, [0, 0, 0]).get(best);
        for (let k = 0; k < 3; k += 1) v[k] += (a[k] - q[k]) / d;
      }
      live = keep;
      if (!pull.size) break;
      const n0 = nodes.length;
      for (const [i, v] of pull) {
        const q = nodes[i].p, up = nodes[i].up >= 0 ? nodes[nodes[i].up].p : q;
        for (let k = 0; k < 3; k += 1) v[k] = v[k] + (q[k] - up[k]) / step * 0.55 + gauss() * 0.22; // 带一点惯性，枝条才不打折
        const l = Math.hypot(...v) || 1;
        nodes.push({ p: [q[0] + v[0] / l * step, q[1] + v[1] / l * step, q[2] + v[2] / l * step], up: i });
      }
      for (let i = n0; i < nodes.length; i += 1) put(i);
      if (nodes.length > 9000) break;
    }
    const kids = new Uint16Array(nodes.length);
    nodes.forEach((n) => { if (n.up >= 0) kids[n.up] += 1; });
    nodes.tips = nodes.map((_, i) => i).filter((i) => !kids[i]);
    return nodes;
  }
  function cloud(c, r, n) {
    const out = [];
    while (out.length < n) {
      const x = rnd() * 2 - 1, y = rnd() * 2 - 1, z = rnd() * 2 - 1, d = x * x + y * y + z * z;
      if (d > 1 || rnd() > 0.35 + d) continue; // 外面密一点，像树冠
      out.push([c[0] + x * r[0], c[1] + y * r[1], c[2] + z * r[2]]);
    }
    return out;
  }
  const norm = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
  function bough(nodes, from, start, dir, len, bow, depth, lift) {
    const step = 0.036, n = Math.max(5, Math.round(len / step)), ph = [rnd() * 6, rnd() * 6, rnd() * 6], fr = 2.2 + rnd() * 1.6, amp = 0.34 + 0.16 * depth;
    let d = norm(dir), p = start.slice(), up = from;
    const forks = depth >= 3 ? [] : depth === 0 ? [0.34, 0.5, 0.66, 0.82, 0.97] : depth === 1 ? [0.4, 0.68, 0.95] : [0.55, 0.92];
    let next = 0, turn = rnd() < 0.5 ? 1 : -1;
    for (let k = 1; k <= n; k += 1) {
      const t = k / n;
      d = norm([0, 1, 2].map((q) => d[q] + bow[q] * step * 2.1 + (q === 1 ? lift * step * (0.4 + t) : 0) + Math.sin(ph[q] + t * len * fr * 5) * amp * step * 3.2));
      p = [0, 1, 2].map((q) => p[q] + d[q] * step);
      nodes.push({ p: p.slice(), up }); up = nodes.length - 1;
      if (next < forks.length && t >= forks[next]) {
        const side = norm([-d[1], d[0], gauss() * 1.5]), a = (0.62 + rnd() * 0.42) * turn, out = norm([0, 1, 2].map((q) => d[q] * Math.cos(a) + side[q] * Math.sin(a)));
        bough(nodes, up, p, out, len * mix(0.62, 0.34, t) * (0.8 + rnd() * 0.4), [0, 1, 2].map((q) => (d[q] - out[q]) * 0.5 + gauss() * 0.4), depth + 1, lift * 0.8);
        next += 1; turn = -turn;
      }
    }
    if (depth) (nodes.ends = nodes.ends || []).push(p);
  }
  const bez = (a, b, c, t) => [0, 1, 2].map((k) => (1 - t) ** 2 * a[k] + 2 * t * (1 - t) * b[k] + t * t * c[k]);

  const paths = (nodes, tip) => { const o = []; for (let i = tip; i >= 0; i = nodes[i].up) o.push(i); return o.reverse(); };
  // 根：三大股，一家一股
  // n 条根从左铺到右。三条时一根丝都不动；四条时往两边让一让，每条收窄一点
  function growRoots(girth, size, n = 3) {
    seed = 4242; const gap = n > 3 ? 0.145 : 0.19;
    return (n > 3 ? [-1.16, -0.4, 0.4, 1.16] : [-1, 0, 1]).map((side, i) => {
      const parts = [];
      for (let k = 0; k < 4; k += 1) {
        const spread = side * 0.98 + (k - 1.5) * gap + gauss() * 0.04, z = (k % 2 ? 0.36 : -0.3) + gauss() * 0.1;
        const deep = -0.62 - 0.42 * Math.cos(spread * 0.9) + gauss() * 0.08;
        const at = [Math.sin(spread) * 0.23 * girth, 0.12, z * 0.46 * girth], stem = [{ p: at, up: -1 }];
        bough(stem, 0, at, [Math.sin(spread) * 1.05, -0.62 - 0.3 * Math.cos(spread), z * 1.1], (0.66 + 0.42 * Math.abs(Math.sin(spread)) + 0.12 * rnd()) * mix(0.55, 1, size), [Math.sin(spread) * 0.5, 0.35 - 0.7 * Math.cos(spread), 0], 0, -0.25);
        const pts = []; for (const e of stem.ends) pts.push(...cloud(e, [0.13, 0.1, 0.12], 7));
        stem.spread = spread; stem.z = z; (parts.at0 = parts.at0 || []).push(at);
        parts.push(colonize(stem, pts, 0.03, 0.2, 0.045, 16));
      }
      return { i, parts };
    });
  }
  // full：丝有多密（刚开始的项目是一棵小树）；size：枝和根伸多远
  function grow(limbs, { full = 1, size = 1, roots: feetN = 3 } = {}) {
    seed = 20261223; const girth = mix(0.42, 1, full); // 小树的主干也细
    const total = Math.round(2300 * quality * full);
    const wsum = limbs.reduce((s, l) => s + l.weight, 0);
    const strands = [];
    // 树冠：一个职位一根大枝。角度从左铺到右，前后错开，才有纵深
    const n = limbs.length;
    const room = limbs.map((L) => Math.pow(L.weight, 0.55)), roomy = room.reduce((a, b) => a + b, 0); let at0 = 0; // 活多的枝地盘大一点
    limbs.forEach((L, i) => {
      seed = 1 + [...L.id].reduce((q, ch) => (q * 131 + ch.charCodeAt(0)) % 2147483000, 7);
      const wide = room[i] / roomy * 3.5, ang = n === 1 ? 0 : -1.75 + at0 + wide / 2; at0 += wide;
      const depth = (i % 2 ? 1 : -1) * mix(0.2, 0.5, Math.cos(ang) ** 2) + gauss() * 0.08;
      const far = (1 + 0.10 * Math.cos(ang * 2) + gauss() * 0.06) * size;
      const c = [Math.sin(ang) * 1.52 * far, TOP + 0.10 + Math.cos(ang) * 0.92 * far, depth * 1.2];
      L.center = c; L.ang = ang;
      const s = clamp(0.72 + 0.34 * Math.sqrt(L.weight / limbs[Math.floor(n / 2)].weight || 1), 0.78, 1.08);
      const leave = TOP - 0.34 * Math.abs(Math.sin(ang)) + 0.05 * (i % 2), dir = Math.hypot(Math.sin(ang), depth) || 1;
      L.leave = leave; L.dir = [Math.sin(ang) / dir, depth / dir];
      const a0 = [L.dir[0] * 0.13 * girth, leave, L.dir[1] * 0.13 * girth], to = [0, 1, 2].map((q) => c[q] - a0[q]), len = Math.hypot(...to) * 0.98 * s;
      const start = norm([Math.sin(ang) * 0.95 + gauss() * 0.12, 0.72 + 0.55 * Math.cos(ang), depth * 0.8]);
      const sk = [{ p: a0, up: -1 }]; bough(sk, 0, a0, start, len, [Math.sin(ang) * 0.35, 0.1, depth * 0.3], 0, 0.30 * Math.cos(ang) - 0.42 * Math.abs(Math.sin(ang)));
      const pts = []; for (const e of sk.ends) pts.push(...cloud(e, [0.13, 0.10, 0.14], 10));
      L.nodes = colonize(sk, pts, 0.030, 0.22, 0.042, 26);
      // 各占一块扇面，不长到隔壁去：看哪盏灯亮，就知道是哪根枝
      const half = clamp(wide * 0.72, 0.16, 0.6);
      for (const q of L.nodes) { const x = q.p[0], y = q.p[1] - 0.62, rad = Math.hypot(x, y), a = Math.atan2(x, y), dev = a - ang, k = smooth(0.35, 0.8, rad); const to = ang + mix(dev, half * Math.tanh(dev / half), k); q.p[0] = Math.sin(to) * rad; q.p[1] = 0.62 + Math.cos(to) * rad; }
      L.count = Math.max(60, Math.round(total * L.weight / wsum));
    });
    const roots = growRoots(girth, size, feetN);
    limbs.forEach((L, li) => {
      const load = new Uint16Array(L.nodes.length), tips = L.nodes.tips.slice().sort((a, b) => far(L.nodes[a].p) - far(L.nodes[b].p));
      const list = [];
      for (let s = 0; s < L.count; s += 1) {
        const tip = tips[Math.floor(s / L.count * tips.length)];
        const path = paths(L.nodes, tip);
        path.forEach((i) => { load[i] += 1; });
        list.push({ limb: li, path, tip, rank: s / L.count });
      }
      list.forEach((s) => { s.load = load; s.nodes = L.nodes; strands.push(s); });
    });
    function far(p) { return Math.hypot(p[0], (p[1] - TOP) * 1.1, p[2]); }
    // 真的派活：每个职位的活按时间从里往外排，最新的在枝头最外面
    const byLimb = limbs.map(() => []);
    strands.forEach((s, i) => { s.i = i; byLimb[s.limb].push(s); });
    limbs.forEach((L, li) => {
      const list = byLimb[li], js = L.jobs, dx = Math.sin(L.ang), dy = Math.cos(L.ang), near = [];
      const lie = list.map((s) => { const p = L.nodes[s.tip].p, x = p[0], y = p[1] - 0.62; return [x * dx + y * dy, Math.abs(x * dy - y * dx), p]; }), whole = Math.max(0.1, ...lie.map((q) => q[0]));
      // 最近几件要长在枝头正中：灯一亮，旁边就是它自己的名字，不会跑到邻居那边去
      js.slice(-4).forEach((j) => { let b = -1, bd = 1e9; lie.forEach(([a, c, p], i) => { if (list[i].job) return; const d = Math.abs(a / whole - 0.86) + 1.5 * c / whole + near.reduce((m, q) => m + Math.max(0, 0.16 - Math.hypot(q[0] - p[0], q[1] - p[1])) * 4, 0); if (d < bd) { bd = d; b = i; } }); if (b >= 0) { list[b].job = j; j.strand = list[b].i; near.push(lie[b][2]); } });
      js.forEach((j, k) => {
        if (j.strand != null) return;
        let at = Math.floor(list.length * (js.length === 1 ? 0.9 : mix(0.12, 0.995, Math.pow(k / Math.max(1, js.length - 1), 0.7))));
        while (list[at]?.job && at > 0) at -= 1;
        const s = list[at];
        if (s && !s.job) { s.job = j; j.strand = s.i; }
      });
    });
    const rootLoad = roots.map((r) => r.parts.map((p) => new Uint16Array(p.length)));
    strands.forEach((s) => {
      // 七成的丝接到这个职位现在用的那家，三成撑住树的样子；干过的活接到当时干活的那家
      const u = rnd(), w = Math.floor(rnd() * feetN); s.frame = !s.job && u > 0.68;
      const mixed = limbs[s.limb].mix; const e = s.job ? s.job.eng : s.frame ? w : mixed?.length ? mixed[Math.floor(rnd() * mixed.length)] : limbs[s.limb].eng; s.eng = e;
      const k = Math.floor(rnd() * 4), part = roots[e].parts[k], tip = part.tips[Math.floor(rnd() * part.tips.length)];
      s.rp = paths(part, tip); s.rn = part; s.r0 = roots[e].parts.at0[k]; s.rl = rootLoad[e][k]; s.rk = k;
      s.rp.forEach((i) => { s.rl[i] += 1; });
    });
    // 主干里的站位：每根大枝是一股绳，股和股之间留缝；一股里再拧一道
    const data = new Float32Array(strands.length * SEG * 4), info = new Float32Array(strands.length * 4);
    const R0 = 0.0046;
    strands.forEach((s, si) => {
      const L = limbs[s.limb], r = Math.sqrt(rnd()), a = rnd() * 6.283, da = [Math.cos(a) * r, Math.sin(a) * r];
      const cr = 0.0054 * Math.sqrt(L.count), top = L.leave, endA = Math.atan2(L.dir[1], L.dir[0]);
      const raw = [];
      // 土里：从须根走到主干底
      for (let k = s.rp.length - 1; k >= 0; k -= 1) raw.push(around(s.rn, s.rp, k, da, R0 * Math.sqrt(s.rl[s.rp[k]]) * 1.04));
      const tipR = raw[0], d0 = raw[1] || raw[0], fr = [];
      for (let k = 7; k >= 1; k -= 1) fr.push([0, 1, 2].map((q) => tipR[q] + (tipR[q] - d0[q]) * k * 0.62 + gauss() * 0.008 * k));
      const under = resample([...fr, ...raw], ROOT_SEG - 4, 1);
      // 主干
      const trunk = [];
      const y0 = 0.10;
      for (let k = 0; k <= 26; k += 1) {
        const h = k / 26, y = mix(y0, top, h), tw = (1 - h) * 2.7 * (y0 + top), own = (h - 1) * 5; // 到顶时正好和枝里的丝对上，不打叉
        const thick = mix(0.098, 0.125, smooth(0.35, 1, h)) + 0.05 * (1 - smooth(0, 0.4, h)), layer = s.limb % 3 === 0 ? 0.62 : 1;
        const ca = endA + tw, sx = da[0] * Math.cos(own) - da[1] * Math.sin(own), sz = da[0] * Math.sin(own) + da[1] * Math.cos(own);
        const x = Math.cos(ca) * thick * girth * mix(layer, 1, h) + sx * cr, z = Math.sin(ca) * thick * girth * mix(layer, 1, h) + sz * cr;
        const kb = 1 - smooth(0, 0.62, h), rr0 = R0 * 1.15 * Math.sqrt(strands.length / 12);
        trunk.push([mix(x, s.r0[0] - da[0] * rr0, kb) + Math.sin(h * 3.1) * 0.035, y, mix(z, s.r0[2] - da[1] * rr0, kb)]);
      }
      // 树冠
      const up = [];
      for (let k = 0; k < s.path.length; k += 1) up.push(around(s.nodes, s.path, k, [da[0], -da[1]], R0 * Math.sqrt(s.load[s.path[k]]) * 1.02));
      const e1 = up[up.length - 1], e0 = up[Math.max(0, up.length - 3)], fray = [], fl = s.job ? 0.3 + rnd() * 0.25 : 0.25 + rnd() * 0.5, cu = [gauss(), gauss() - 0.25, gauss()];
      for (let k = 1; k <= 9; k += 1) fray.push([0, 1, 2].map((q) => e1[q] + (e1[q] - e0[q]) * k * 0.3 * fl + cu[q] * 0.0021 * k * k));
      const all = relax([...under, ...trunk, ...up, ...fray], 9);
      const cut = under.length, body = all.slice(0, cut), rest = all.slice(cut);
      const pts = [...resample(body, ROOT_SEG, 1), ...resample(rest, SEG - ROOT_SEG, 1)];
      const o = si * SEG * 4;
      for (let k = 0; k < SEG; k += 1) { const p = pts[k]; data[o + k * 4] = p[0]; data[o + k * 4 + 1] = p[1]; data[o + k * 4 + 2] = p[2]; data[o + k * 4 + 3] = r; }
      s.end = pts[SEG - 1]; s.root = pts[0];
      if (s.job) s.job.at = s.end;
      info[si * 4] = rnd(); info[si * 4 + 1] = s.limb * 8 + s.eng + (s.frame ? 4 : 0); info[si * 4 + 2] = 0; info[si * 4 + 3] = 1.05;
    });
    limbs.forEach((L, li) => { // 标签挂在这根枝最外面
      let b = null; const outs = [];
      for (const s of byLimb[li]) { const d = s.end[0] * Math.sin(L.ang) + (s.end[1] - 0.62) * Math.cos(L.ang); outs.push([d, s.end]); } outs.sort((p, q) => p[0] - q[0]); b = outs[Math.floor(outs.length * 0.93)][1];
      const c = byLimb[li].reduce((q, s) => [q[0] + s.end[0], q[1] + s.end[1], q[2] + s.end[2]], [0, 0, 0]).map((v) => v / byLimb[li].length);
      const far1 = Math.hypot(b[0], b[1] - 0.62) * 1.04; L.tip = [Math.sin(L.ang) * far1, 0.62 + Math.cos(L.ang) * far1, mix(c[2], b[2], 0.5)]; L.mid = c;
    });
    // 名字挂在根的最外面；鼠标认枝认根用的取样点也在这里挑好
    const at = (s, k) => { const o = (s.i * SEG + k) * 4; return [data[o], data[o + 1], data[o + 2]]; };
    const feet = roots.map((_, e) => { const l = strands.filter((s) => s.eng === e).map((s) => s.root).sort((a, b) => a[1] - b[1]); const c = l.slice(0, Math.max(1, Math.floor(l.length * 0.5))).reduce((q, p) => [q[0] + p[0], q[1] + p[1], q[2] + p[2]], [0, 0, 0]).map((v) => v / Math.max(1, Math.floor(l.length * 0.5))); return [c[0] * 1.06, c[1] - 0.06, c[2]]; });
    const hits = [];
    limbs.forEach((L, li) => { if (L.bare) return; const l = byLimb[li]; for (let q = 0; q < 20; q += 1) { const s = l[Math.floor(q / 20 * l.length)]; for (const k of [58, 66, 74, 82, 90, 98, 106]) hits.push({ kind: 'limb', i: li, p: at(s, k) }); } });
    for (let e = 0; e < feetN; e += 1) { const l = strands.filter((s) => s.eng === e); for (let q = 0; q < 26; q += 1) { const s = l[Math.floor(q / 26 * l.length)]; for (const k of [2, 8, 14, 20, 26]) hits.push({ kind: 'root', i: e, p: at(s, k) }); } }
    for (let y = 0.12; y < 0.86; y += 0.09) hits.push({ kind: 'trunk', i: 0, p: [0, y, 0], r: 44 });
    return { strands, data, info, limbs, byLimb, feet, hits };
  }
  // 照给好的形状编：groups 一股一条，{ id, eng, n 几根丝, q(i) 第 i 根的站位, line(q) 露在地上的 SEG - ROOT_SEG 个点, jobs }。
  // 根和总览是同一副（七成接到这一股用的那家，三成撑住样子），换过来的时候根不动，只有上面重新编
  function knit(groups, feetN = 3) {
    const roots = growRoots(1, 1, feetN), strands = [], byLimb = groups.map(() => []), load = roots.map((r) => r.parts.map((p) => new Uint16Array(p.length))), R0 = 0.0046;
    const limbs = groups.map((g) => ({ ...g, weight: g.n, ang: 0, tip: [0, 1, 0], mid: [0, 1, 0], jobs: g.jobs || [] }));
    seed = 20261224;
    groups.forEach((g, li) => { for (let k = 0, n = Math.max(24, Math.round(g.n * quality)); k < n; k += 1) { const s = { i: strands.length, limb: li, rank: k / n, q: g.q(k) }; strands.push(s); byLimb[li].push(s); } });
    limbs.forEach((L, li) => L.jobs.forEach((j) => { // 亮的丝要在外面看得见的那一圈；叶子匀着分到枝头
      const list = byLimb[li], free = list.filter((s) => !s.job && (j.leaf ? s.q.r > 0.3 : s.q.r > 0.90)), s = free[Math.floor(rnd() * free.length)] || list.find((q) => !q.job); if (s) { s.job = j; j.strand = s.i; }
    }));
    for (const s of strands) {
      const u = rnd(), w = Math.floor(rnd() * feetN), k = Math.floor(rnd() * 4); s.frame = !s.job && u > 0.68; s.eng = s.job ? s.job.eng : s.frame ? w : limbs[s.limb].eng;
      const part = roots[s.eng].parts[k], tip = part.tips[Math.floor(rnd() * part.tips.length)];
      s.rp = paths(part, tip); s.rn = part; s.r0 = roots[s.eng].parts.at0[k]; s.rl = load[s.eng][k]; s.rp.forEach((i) => { s.rl[i] += 1; });
    }
    const data = new Float32Array(strands.length * SEG * 4), info = new Float32Array(strands.length * 4), rr0 = R0 * 1.15 * Math.sqrt(strands.length / 12), top = SEG - ROOT_SEG;
    for (const s of strands) {
      const L = limbs[s.limb], q = s.q, da = [Math.cos(q.a) * q.r, Math.sin(q.a) * q.r], raw = [], up = L.line(q); if (up.length !== top) throw new Error('ygg-shape.js 和 ygg-scene.js 的点数对不上');
      for (let k = s.rp.length - 1; k >= 0; k -= 1) raw.push(around(s.rn, s.rp, k, da, R0 * Math.sqrt(s.rl[s.rp[k]]) * 1.04));
      const tipR = raw[0], d0 = raw[1] || raw[0], fr = [];
      for (let k = 7; k >= 1; k -= 1) fr.push([0, 1, 2].map((d) => tipR[d] + (tipR[d] - d0[d]) * k * 0.62 + gauss() * 0.008 * k));
      const under = resample([...fr, ...raw], ROOT_SEG, 1); let low = true;
      const over = up.map((p, k) => { if (p[1] > 0.52) low = false; const kb = low ? 1 - smooth(0.04, 0.52, p[1] - 0.02 * (k === 0)) : 0; return [mix(p[0], s.r0[0] - da[0] * rr0, kb), p[1], mix(p[2], s.r0[2] - da[1] * rr0, kb)]; }); // 刚离地的一截先跟着根
      const all = relax([...under, ...over], 2), o = s.i * SEG * 4;
      for (let k = 0; k < SEG; k += 1) { const p = all[k]; data[o + k * 4] = p[0]; data[o + k * 4 + 1] = p[1]; data[o + k * 4 + 2] = p[2]; data[o + k * 4 + 3] = Math.max(q.r, L.airy || 0); }
      s.end = all[SEG - 1]; s.root = all[0]; if (s.job) s.job.at = s.end;
      info[s.i * 4] = rnd(); info[s.i * 4 + 1] = s.limb * 8 + s.eng + (s.frame ? 4 : 0); info[s.i * 4 + 3] = 1.05;
    }
    const at = (s, k) => { const o = (s.i * SEG + k) * 4; return [data[o], data[o + 1], data[o + 2]]; }, hits = [];
    const feet = roots.map((_, e) => { const l = strands.filter((s) => s.eng === e).map((s) => s.root).sort((a, b) => a[1] - b[1]).slice(0, 200); const c = l.reduce((m, p) => m.map((v, d) => v + p[d]), [0, 0, 0]).map((v) => v / Math.max(1, l.length)); return [c[0] * 1.06, c[1] - 0.06, c[2]]; });
    return { strands, data, info, limbs, byLimb, feet, hits, at };
  }
  function around(nodes, path, k, d, r) {
    const p = nodes[path[k]].p, a = nodes[path[Math.max(0, k - 2)]].p, b = nodes[path[Math.min(path.length - 1, k + 2)]].p;
    let t = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; const l = Math.hypot(...t) || 1; t = t.map((v) => v / l);
    let nx = [t[1], -t[0], 0]; const m = Math.hypot(nx[0], nx[1]) || 1; nx = nx.map((v) => v / m); // t × z
    const by = [t[1] * nx[2] - t[2] * nx[1], t[2] * nx[0] - t[0] * nx[2], t[0] * nx[1] - t[1] * nx[0]];
    const w = k * 0.09, u = d[0] * Math.cos(w) - d[1] * Math.sin(w), v = d[0] * Math.sin(w) + d[1] * Math.cos(w);
    return [0, 1, 2].map((q) => p[q] + (nx[q] * u + by[q] * v) * r);
  }
  function relax(p, times) {
    for (let t = 0; t < times; t += 1) { const o = p.slice(); for (let i = 1; i < p.length - 1; i += 1) o[i] = [0, 1, 2].map((k) => (p[i - 1][k] + 2 * p[i][k] + p[i + 1][k]) / 4); p = o; }
    return p;
  }
  function resample(p, n) {
    const L = [0]; for (let i = 1; i < p.length; i += 1) L.push(L[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1], p[i][2] - p[i - 1][2]));
    const all = L[L.length - 1], o = []; let j = 0;
    for (let i = 0; i < n; i += 1) { const d = all * i / (n - 1); while (j < L.length - 2 && L[j + 1] < d) j += 1; const k = clamp((d - L[j]) / (L[j + 1] - L[j] || 1), 0, 1); o.push([0, 1, 2].map((q) => mix(p[j][q], p[j + 1][q], k))); }
    return o;
  }

  // ---------- 着色器 ----------
  const HEAD = '#version 300 es\nprecision highp float;precision highp int;precision highp sampler2D;\n';
  const NOISE = `
float h21(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<4;i++){s+=a*vn(p);p=mat2(1.6,1.2,-1.2,1.6)*p;a*=.5;}return s;}`;
  // 颜色沿着光丝走：须根是深水绿，心口是淡金，往上过玉色、青、蓝，枝头带一点紫和旧玫瑰
  const RAMP = `
vec3 ramp(float v,float r,float lift){
  vec3 c=mix(vec3(.050,.082,.080),vec3(.130,.140,.090),smoothstep(.04,.26,v));
  c=mix(c,vec3(.270,.195,.095),smoothstep(.20,.38,v));
  c=mix(c,vec3(.175,.185,.110),smoothstep(.45,.57,v));
  c=mix(c,vec3(.082,.165,.140),smoothstep(.56,.71,v+r*.06));
  c=mix(c,vec3(.075,.130,.185),smoothstep(.71,.87,v+(r-.5)*.12));
  c=mix(c,mix(vec3(.135,.125,.225),vec3(.225,.140,.165),step(.78,r)),smoothstep(.82,1.,v+(r-.5)*.10)*(.45+.4*lift));
  return c;}`;
  const SWAY = `
vec3 sway(vec3 p,float t){float k=smoothstep(.7,2.4,p.y)*.034+smoothstep(-.1,-1.1,p.y)*.012;
  p.x+=k*(sin(t*.42+p.y*1.7+p.z*2.)+.45*sin(t*.97+p.x*3.1));p.z+=k*.8*cos(t*.36+p.x*1.9);p.y+=k*.35*sin(t*.61+p.x*2.3);return p;}`;
  const SRC = {
    strand: [`${HEAD}${SWAY}
uniform sampler2D uPos,uOld,uInfo;uniform mat4 uVP;uniform vec3 uEye,uFocus;uniform vec4 uRoot;uniform float uT,uPx,uThin,uMorph,uForm;
out float vU,vV,vAo,vA,vR,vHi,vDry;flat out float vSt,vEng,vGr;out vec3 vP,vT,vS;out float vW;
vec4 at(int k,int s){vec4 q=texelFetch(uPos,ivec2(k,s),0);if(uMorph<1.){vec4 o=texelFetch(uOld,ivec2(k,s),0);float m=smoothstep(0.,1.,clamp(uMorph*1.7-.7*float(s%97)/97.,0.,1.));q=mix(o,q,m);}q.xyz=sway(q.xyz,uT);return q;}
void main(){int s=gl_InstanceID,k=gl_VertexID>>1;float side=float(gl_VertexID&1)*2.-1.;
 vec4 q=at(k,s),i=texelFetch(uInfo,ivec2(s%64,s/64),0);
 vec3 p=q.xyz,a=at(max(k-1,0),s).xyz,b=at(min(k+1,${SEG - 1}),s).xyz;
 vec3 T=normalize(b-a+1e-5),V=normalize(uEye-p),S=normalize(cross(T,V));float d=distance(uEye,p),v=float(k)/${SEG - 1}.;
 vW=v;if(uForm>.5){float j=.90+(i.x-.5)*.07;vW=v<.36?v:v<j?mix(.36,.70+(i.x-.5)*.10,(v-.36)/(j-.36)):mix(.70+(i.x-.5)*.10,1.,(v-j)/(1.-j));}  // 照形状编的丝一样长：换算成原来那棵的长法，每根错开一点，粗细和颜色才不会齐齐断成一条线
 float code=i.y,limb=floor(code/8.),e=mod(code,8.),fr=step(3.5,e);e=mod(e,4.);
 vHi=uFocus.x<.5||uFocus.x>3.5?0.:uFocus.x>2.5?smoothstep(uFocus.y-.05,uFocus.y+.03,q.y)*smoothstep(uFocus.z+.05,uFocus.z-.03,q.y):uFocus.x<1.5?step(abs(limb-uFocus.y),.5)*max(step(abs(e-uFocus.z),.5),smoothstep(.34,.52,v)):step(abs(e-uFocus.z),.5)*(1.-fr);
 vDry=mix(1.,e<.5?uRoot.x:e<1.5?uRoot.y:e<2.5?uRoot.z:uRoot.w,smoothstep(.36,.12,v));
 float w=mix(.0060,.0015,smoothstep(.46,.96,vW));w=mix(w,.0012,1.-smoothstep(.0,.26,v));w*=.8+.5*i.x;
 if(i.z>.5)w=max(w*1.15,.0034);
 float px=d*uPx,m=max(w,.62*px);vA=w/m;vU=side;vV=v;vAo=q.w;vR=i.x;vSt=i.z;vEng=e;vGr=i.w;vP=p;vT=T;vS=S;
 gl_Position=uVP*vec4(p+S*side*m,1.);if(uThin>1.5&&i.z<.5)gl_Position=vec4(9.,9.,9.,1.);}`,
    `${HEAD}${RAMP}
uniform vec3 uEye;uniform float uT,uHi,uThin,uGrow;in float vU,vV,vW,vAo,vA,vR,vHi,vDry;flat in float vSt,vEng,vGr;in vec3 vP,vT,vS;out vec4 o;
void main(){float top=min(uGrow,vGr);if(vV>top)discard;
 bool solid=vA>.72&&vW>.16&&vW<.80;if(uThin<1.5&&(uThin<.5)!=solid)discard;
 vec3 V=normalize(uEye-vP);float nz=sqrt(max(0.,1.-vU*vU));vec3 N=normalize(vS*vU+V*nz);
 float hv=mix(.37,.76,smoothstep(.42,1.42,vP.y+.42*abs(vP.x)));      // 主干到大枝按高矮上色，不按丝的长短，断面才不会花
 vec3 c=ramp(mix(vW,hv,smoothstep(.24,.36,vW)*smoothstep(.88,.74,vW)),vR,.5+.5*sin(vR*40.));
 float hd=distance(vP,vec3(0.,.42,0.));
 vec3 K=normalize(vec3(-.55,.75,.6));                       // 左上来的一盏冷光，像展柜里的灯
 float df=max(0.,dot(N,K)),tk=dot(vT,normalize(K+V)),sp=pow(max(0.,1.-tk*tk),40.)*nz;
 float bundle=smoothstep(.80,.42,vW)*smoothstep(.05,.3,vV);
 float ao=mix(1.,mix(.05,1.,smoothstep(.45,1.,vAo)),bundle);    // 埋在里面的丝暗下去，股与股之间才有缝
 vec3 L=c*(.12+.80*df)+vec3(.50,.62,.62)*sp*.045;
 L*=ao*(.35+.65*nz)*(.42+.58*fract(vR*37.3));
 float heart=exp(-hd*hd*8.);L+=vec3(.92,.70,.34)*heart*(1.-smoothstep(.45,.98,vAo))*.34*nz;L+=c*heart*.18*ao;
 L+=c*smoothstep(.72,1.,vW)*.16;
 float g=dot(L,vec3(.3,.6,.1));L=mix(vec3(g)*vec3(.62,.66,.66),L,.25+.75*vDry)*(.30+.70*vDry);  // 额度快没了，这条根就干下去
 vec3 e=vEng<.5?vec3(.95,.43,.20):vEng<1.5?vec3(.18,.62,.74):vEng<2.5?vec3(.55,.45,.95):vec3(.60,.72,1.);
 L=mix(L,L*1.12+mix(c,e,.66)*(.05+.15*nz)*ao,vHi*uHi);
 L*=mix(1.,.34,uHi*(1.-vHi));
 if(vSt>.5){vec3 G=vec3(1.,.74,.34);
  if(vSt<1.5)L=e*.62*(.45+.55*nz);
  else if(vSt<2.5){float f=fract(vV*1.15-uT*.16+vR);L=e*(.30+2.4*exp(-f*f*130.)+1.2*exp(-(1.-f)*(1.-f)*700.))*(.4+.6*nz);}  // 正在做：光从根往枝头走
  else if(vSt<3.5)L=G*(.26+.42*smoothstep(.45,1.,vV))*(.4+.6*nz)*(.86+.14*sin(uT*1.5));
  else L=vec3(.78,.24,.18)*.55*(.4+.6*nz);
  L+=(vSt<2.5?e:G)*3.2*smoothstep(.035,0.,vGr-vV)*step(vGr,1.);}
 float far=clamp((distance(uEye,vP)-distance(uEye,vec3(0.,.6,0.)))*.62+.42,0.,1.);L=mix(L*1.18,L*.40+vec3(.003,.007,.008),far*smoothstep(.40,.62,vW)+far*smoothstep(.3,.1,vV)*.8);
 float al=uThin>1.5?.34*nz:uThin>.5?vA*nz*mix(.95,.50,smoothstep(.8,1.,vW)):1.;
 al*=smoothstep(uGrow,uGrow-.03,vV);
 o=vec4(L*al,uThin>1.5?0.:uThin>.5?al*.80:1.);}`],
    dust: [`${HEAD}${SWAY}
layout(location=0)in vec4 aP;layout(location=1)in vec4 aC;uniform mat4 uVP;uniform vec3 uEye;uniform vec3 uFocus;uniform float uT,uPx,uHi,uGrow;out vec4 vC;
void main(){vec3 p=sway(aP.xyz,uT);float d=distance(uEye,p);gl_Position=uVP*vec4(p,1.);
 float up=smoothstep(1.0,2.1,p.y);vec3 c=mix(vec3(.13,.24,.20),mix(vec3(.13,.21,.30),mix(vec3(.24,.22,.38),vec3(.38,.24,.27),step(.8,aC.x)),smoothstep(.3,.8,aC.z)),up);
 float hi=uFocus.x<.5||uFocus.x>3.5?0.:uFocus.x>2.5?smoothstep(uFocus.y,uFocus.z,p.y)*step(p.y,uFocus.z):uFocus.x<1.5?step(abs(aC.w-uFocus.y),.5):0.;
 float far=clamp((d-distance(uEye,vec3(0.,.6,0.)))*.6+.45,0.,1.);
 vC=vec4(c*(.35+.65*aC.y)*mix(1.,.35,far)*mix(1.,mix(.30,1.5,hi),uHi),1.)*smoothstep(.90,1.04,uGrow);
 gl_PointSize=clamp(aP.w/(d*uPx),1.,9.);}`,
    `${HEAD}in vec4 vC;out vec4 o;void main(){vec2 q=gl_PointCoord*2.-1.;float r=dot(q,q);if(r>1.)discard;float a=1.-r*r;o=vec4(vC.rgb*a*.62,a*.30*vC.a);}`],
    // 枝头的芽：一粒是一次派活。做完的只是一粒素的，正在做、等用户的才亮
    bud: [`${HEAD}${SWAY}
layout(location=0)in vec4 aP;layout(location=1)in vec4 aC;uniform mat4 uVP;uniform vec3 uEye;uniform float uT,uPx,uHi,uGrow,uDpr;out vec4 vC;out float vS;
void main(){vec3 p=sway(aP.xyz,uT);gl_Position=uVP*vec4(p,1.);float st=aC.w;vS=st;
 vC=vec4(aC.rgb,(st<.5?mix(.42,.18,uHi):st>2.5&&st<3.5?mix(1.,.72,uHi):1.)*smoothstep(.92,1.04,uGrow));
 gl_PointSize=(st<.5?3.2:st<1.5?11.:st<2.5?20.+3.*sin(uT*3.):st<3.5?30.+3.*sin(uT*1.5):18.)*uDpr*aP.w;}`,
    `${HEAD}in vec4 vC;in float vS;out vec4 o;void main(){vec2 q=gl_PointCoord*2.-1.;float r=length(q);if(r>1.)discard;
 if(vS<.5){float a=smoothstep(1.,.55,r);o=vec4(vC.rgb*a*vC.a,a*vC.a*.8);return;}
 float core=smoothstep(.30,.20,r),halo=pow(1.-r,2.6);o=vec4((vC.rgb*halo*.55+mix(vC.rgb,vec3(1.),.45)*core*1.1)*vC.a,core*vC.a);}`],
    // 叶子：一片是一件做完的活。越新的越亮，指着的那片最亮；叶子不发光，和枝条一样靠那盏灯照出来
    leaf: [`${HEAD}${SWAY}
layout(location=0)in vec4 aP;layout(location=1)in vec4 aC;uniform mat4 uVP;uniform vec3 uEye,uFocus;uniform float uT,uPx,uHi,uOpen;out vec4 vC;flat out vec2 vR;
void main(){vec3 p=sway(aP.xyz,uT);float d=distance(uEye,p),on=step(.5,aC.w),o=smoothstep(0.,1.,clamp(uOpen*1.7-aC.z*.7,0.,1.));gl_Position=uVP*vec4(p,1.);
 float a=aC.x*6.283+.10*sin(uT*.7+aC.x*40.);vR=vec2(cos(a),sin(a));
 float set=floor(aC.y*.25),k=aC.y-set*4.,dry=step(1.5,k),tone=k-dry*2.;   // 第几拨、黄不黄、新旧，挤在一个数里
 float mine=uFocus.x<.5?1.:uFocus.x<1.5?step(abs(floor(fract(aP.w)*100.+.5)-uFocus.y),.5):uFocus.x>3.5?step(abs(set-uFocus.y),.5):0.;
 float far=clamp((d-distance(uEye,vec3(0.,.6,0.)))*.62+.42,0.,1.);
 vec3 c=mix(vec3(.040,.070,.056),mix(vec3(.066,.128,.086),vec3(.150,.255,.128),smoothstep(.60,1.,tone)),smoothstep(0.,.60,tone));
 c=mix(c,mix(vec3(.105,.060,.026),vec3(.300,.170,.058),tone),dry);
 c=mix(c,vec3(.70,.84,.52),on);vC=vec4(c*mix(1.15,.42,far*(1.-on))*mix(1.,mix(.30,1.25,mine),uHi*(1.-on)),fract(aC.x*7.31));
 gl_PointSize=max(1.,(floor(aP.w)*.001)*o*(1.+.45*on)/(d*uPx));}`,
    `${HEAD}in vec4 vC;flat in vec2 vR;out vec4 o;void main(){vec2 q=gl_PointCoord*2.-1.;q=vec2(q.x*vR.x+q.y*vR.y,-q.x*vR.y+q.y*vR.x);
 float w=mix(.26,.50,vC.a),t=clamp(q.x*.5+.5,0.,1.),edge=w*pow(sin(3.1416*pow(t,.78)),.85),y=abs(q.y),px=fwidth(q.y)*1.1;   // 一头圆一头尖
 float a=smoothstep(edge+px,edge-px,y);if(a<.02||abs(q.x)>.98)discard;
 float side=step(0.,q.y),rib=smoothstep(px*1.4,0.,y)*smoothstep(1.,.2,t);
 vec3 c=vC.rgb*(mix(.74,1.22,side)+.35*rib)*(.80+.35*t);o=vec4(c*a,a);}`],
    back: [`${HEAD}out vec2 uv;void main(){vec2 p=vec2(float(gl_VertexID==1),float(gl_VertexID==2))*4.-1.;uv=p*.5+.5;gl_Position=vec4(p,0.,1.);}`,
    `${HEAD}${NOISE}
in vec2 uv;uniform sampler2D uDeep;uniform vec4 uCam;uniform vec2 uAsp,uMid;uniform float uT;out vec4 o;
void main(){vec2 p=(uv-.5)*uAsp/uCam.z+uCam.xy,q=p+.5;
 q+=(vec2(fbm(p*3.+uT*.006),fbm(p*3.4-uT*.005+7.))-.47)*.030;
 vec3 d=pow(texture(uDeep,clamp(q,.004,.996)).rgb,vec3(1.7));float l=dot(d,vec3(.3,.6,.1));d=mix(vec3(l)*vec3(.72,1.,1.04),d,.35);
 vec2 h=(uv-uMid)*vec2(uAsp.x/uAsp.y,1.);float r=dot(h,h);
 vec3 c=vec3(.0058,.0098,.0108)+vec3(.0105,.0175,.0185)*exp(-r*5.5)+d*.16;     // 树后面一团很淡的亮，像雾里透出来的
 o=vec4(c,1.);}`],
    down: ['back', `${HEAD}in vec2 uv;uniform sampler2D uA;uniform vec2 uD;out vec4 o;
void main(){vec3 s=texture(uA,uv).rgb*4.;s+=texture(uA,uv+uD*vec2(1,1)).rgb+texture(uA,uv+uD*vec2(-1,1)).rgb+texture(uA,uv+uD*vec2(1,-1)).rgb+texture(uA,uv-uD).rgb;o=vec4(min(s/8.,vec3(24.)),1.);}`],
    up: ['back', `${HEAD}in vec2 uv;uniform sampler2D uA,uB;uniform vec2 uD;uniform float uK;out vec4 o;
void main(){vec2 d=uD;vec3 s=(texture(uA,uv+vec2(-2.*d.x,0)).rgb+texture(uA,uv+vec2(2.*d.x,0)).rgb+texture(uA,uv+vec2(0,2.*d.y)).rgb+texture(uA,uv-vec2(0,2.*d.y)).rgb)+2.*(texture(uA,uv+d).rgb+texture(uA,uv-d).rgb+texture(uA,uv+vec2(d.x,-d.y)).rgb+texture(uA,uv+vec2(-d.x,d.y)).rgb);
 o=vec4(mix(texture(uB,uv).rgb,s/12.,uK),1.);}`],
    final: ['back', `${HEAD}${NOISE}
in vec2 uv;uniform sampler2D uS,uB1,uB2,uB3;uniform vec2 uRes,uLight,uPtr;uniform float uT,uDpr,uDim;uniform int uN;uniform vec4 uR[10],uG[10];out vec4 o;
vec3 aces(vec3 x){return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.);}
float rr(vec2 p,vec2 b,float r){vec2 q=abs(p)-b+r;return min(max(q.x,q.y),0.)+length(max(q,0.))-r;}
vec3 crisp(vec2 q){return texture(uS,q).rgb*.95+texture(uB1,q).rgb*.06+texture(uB2,q).rgb*.05+texture(uB3,q).rgb*.05;}
void main(){vec2 f=vec2(uv.x,1.-uv.y)*uRes;vec3 c=crisp(uv);
 float inside=0.,ink=0.;vec3 rim=vec3(0.);
 for(int i=0;i<uN;i++){vec2 b=uR[i].zw*.5,m=uR[i].xy+b,p=f-m;float r=uG[i].x,d=rr(p,b,r);
  if(d>0.){float sh=rr(p-vec2(0.,10.*uDpr),b,r);c*=1.-uG[i].w*.42*exp(-max(sh,0.)/(22.*uDpr));continue;}
  float e=-d,bw=min(15.*uDpr,min(b.x,b.y)),x=clamp(1.-e/bw,0.,1.);
  vec2 q=vec2(1.,0.);vec2 n=normalize(vec2(rr(p+q.xy,b,r)-rr(p-q.xy,b,r),rr(p+q.yx,b,r)-rr(p-q.yx,b,r))+1e-5);
  float bend=x*x*x*30.*uDpr;vec2 off=vec2(n.x,-n.y)*bend/uRes;         // 玻璃边是弧的，会把外面的光弯进来
  float g=h21(floor(f/uDpr*1.6)+3.)-.5,g2=h21(floor(f/uDpr*1.6)+31.)-.5;vec2 fr=vec2(g,g2)*uG[i].z*uDpr/uRes; // 磨砂的细颗粒
  vec3 s=vec3(texture(uB3,uv+off*1.10+fr).r,texture(uB3,uv+off+fr).g,texture(uB3,uv+off*.90+fr).b);
  vec3 clear=vec3(texture(uS,uv+off*1.14).r,texture(uS,uv+off).g,texture(uS,uv+off*.86).b);
  s=mix(s,clear*.8+s*.35,x*x*.55);
  float lum=dot(s,vec3(.3,.6,.1));s=mix(vec3(lum),s,1.12);
  s*=1./(1.+max(0.,lum-.04)*6.*uG[i].y);s=s*(1.-uG[i].y)+vec3(.0110,.0168,.0180)*uG[i].y*(1.+.22*(1.-p.y/b.y));
  vec2 to=uLight-f;float ld=length(to);vec2 L=to/max(ld,1.);float l=max(0.,dot(n,L)),back=max(0.,-dot(n,L));
  vec3 lc=vec3(.86,.80,.52);float near=1./(1.+ld*ld/(uRes.y*uRes.y*.55));
  float line=smoothstep(1.7*uDpr,.4*uDpr,abs(e-.9*uDpr)),wide=x*x*x*x;
  s+=lc*(line*(.007+.055*l*l*near)+wide*.012*l*near);
  s+=vec3(.52,.66,.70)*(line*(.034*max(0.,-n.y)+.010*back*back)+wide*.008*max(0.,-n.y));
  float pd=length(uPtr-f);vec2 pl=(uPtr-f)/max(pd,1.);s+=vec3(.75,.86,.86)*line*.10*max(0.,dot(n,pl))*exp(-pd*pd/(90.*90.*uDpr*uDpr));
  s*=1.+.05*(h21(f*.7+uT)-.5);
  c=s;inside=1.;}
 vec2 v=uv-.5;c*=mix(1.-dot(v,v)*.55,1.,inside);c*=uDim;
 c=aces(c*1.34);c=pow(c,vec3(1./2.2));c=mix(c,c*c*(3.-2.*c),mix(.38,.18,inside));
 float gr=h21(f+fract(uT)*61.)-.5;c+=gr*mix(.012,.008,inside);o=vec4(c,1.);}`],
  };
  function program(name) {
    const [vs, fs] = SRC[name], v = vs === 'back' ? SRC.back[0] : vs, p = gl.createProgram();
    for (const [t, s] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, fs]]) {
      const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x);
      if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(`${name}: ${gl.getShaderInfoLog(x)}`);
      gl.attachShader(p, x);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`${name}: ${gl.getProgramInfoLog(p)}`);
    const u = {};
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i += 1) { const a = gl.getActiveUniform(p, i), n = a.name.replace('[0]', ''); u[n] = gl.getUniformLocation(p, a.name); }
    return { p, u };
  }
  function floatTex(w, h, data) {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, data);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    return t;
  }
  function target(w, h) {
    const t = gl.createTexture(), f = gl.createFramebuffer(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { t, f, w, h };
  }
  function free(x) { if (!x) return; if (x.t) gl.deleteTexture(x.t); if (x.f) gl.deleteFramebuffer(x.f); (x.rb || []).forEach((r) => gl.deleteRenderbuffer(r)); }
  function resize() {
    W = innerWidth; H = innerHeight; dpr = Math.min(1.5, devicePixelRatio || 1); // 字是网页画的，照样最清楚；树和玻璃 1.5 倍就够
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    const k = Math.min(dpr, 1.35) * (quality < 0.8 ? 0.7 : 1); sw = Math.round(W * k); sh = Math.round(H * k);
    Object.values(fb).flat().forEach(free);
    fb = { scene: target(sw, sh), down: [], up: [] };
    const n = Math.min(4, gl.getParameter(gl.MAX_SAMPLES)), f = gl.createFramebuffer(), c = gl.createRenderbuffer(), d = gl.createRenderbuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.bindRenderbuffer(gl.RENDERBUFFER, c); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, gl.RGBA16F, sw, sh); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, c);
    gl.bindRenderbuffer(gl.RENDERBUFFER, d); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, gl.DEPTH_COMPONENT24, sw, sh); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, d);
    fb.ms = { f, rb: [c, d] };
    for (let i = 1; i <= 6; i += 1) { const w = Math.max(2, sw >> i), h = Math.max(2, sh >> i); fb.down.push(target(w, h)); if (i < 6) fb.up.push(target(w, h)); }
    busyUntil = performance.now() + 1500; lastDraw = 0;
  }

  // ---------- 镜头：每一页是树上的一个地方 ----------
  const VIEW = {
    overview: { at: [0, 0.66, 0], span: 4.85, yaw: 0, dim: 1 },
    roles: { at: [0.1, 1.55, 0], span: 2.5, yaw: 0.3, dim: 0.62 },
    formations: { at: [0, 0.72, 0], span: 1.9, yaw: -0.3, dim: 0.62 },
    meeting: { at: [0, 0.42, 0], span: 1.5, yaw: 0.5, dim: 0.62 },
    report: { at: [0, -0.52, 0], span: 2.2, yaw: -0.22, dim: 0.66 },
    records: { at: [-0.5, -0.25, 0], span: 2.2, yaw: 0.3, dim: 0.62 },
    project: { at: [0.4, 1.2, 0], span: 2.8, yaw: -0.4, dim: 0.62 },
    tree: { at: [0, 0.66, 0], span: 4.85, yaw: 0, dim: 1 }, // 项目里的那棵
    form: { at: [0, 0.62, 0], span: 3.9, yaw: 0, dim: 1 }, // 「阵型」页的那棵
    sheet: { at: [0, 0.62, 0], span: 3.3, yaw: 0.2, dim: 0.5 }, // 台上放着成绩单，树退到后面
    dive: { at: [0.05, 1.25, 0], span: 1.9, yaw: 0.16, dim: 0.5 }, // 从总览飞进一个项目：先钻进树冠
  };
  const cam = { at: [0, 0.8, 0], span: 5.2, yaw: -0.5, dim: 0.2, sx: 0, sy: 0 };
  let goal = { ...VIEW.overview, sx: 0, sy: 0 };
  let vp = null, eye = [0, 0, 5], grown = 0;
  const FOV = 0.46;
  function matrices(t) {
    ptr.x = mix(ptr.x, ptr.tx, 0.05); ptr.y = mix(ptr.y, ptr.ty, 0.05);
    const yaw = cam.yaw + ptr.x * 0.05 + (calm.matches ? 0 : Math.sin(t * 0.06) * 0.045), pitch = -0.03 + ptr.y * 0.02 + (calm.matches ? 0 : Math.sin(t * 0.05) * 0.008);
    const dist = cam.span / 2 / Math.tan(FOV / 2), cp = Math.cos(pitch);
    eye = [cam.at[0] + Math.sin(yaw) * cp * dist, cam.at[1] - Math.sin(pitch) * dist, cam.at[2] + Math.cos(yaw) * cp * dist];
    const z = [Math.sin(yaw) * cp, -Math.sin(pitch), Math.cos(yaw) * cp], x = [Math.cos(yaw), 0, -Math.sin(yaw)], y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
    const f = 1 / Math.tan(FOV / 2), as = W / H, n = 0.05, r = 40, dot = (a) => -(a[0] * eye[0] + a[1] * eye[1] + a[2] * eye[2]);
    const V = [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, dot(x), dot(y), dot(z), 1];
    const Pm = [f / as, 0, 0, 0, 0, f, 0, 0, -cam.sx, -cam.sy, (r + n) / (n - r), -1, 0, 0, 2 * r * n / (n - r), 0]; // sx、sy 是镜头平移：树摆在空出来的那块中间
    vp = new Float32Array(16);
    for (let c = 0; c < 4; c += 1) for (let q = 0; q < 4; q += 1) { let s = 0; for (let k = 0; k < 4; k += 1) s += Pm[k * 4 + q] * V[c * 4 + k]; vp[c * 4 + q] = s; }
    return { x, y };
  }
  function project(p) {
    if (!vp) return null;
    const w = vp[3] * p[0] + vp[7] * p[1] + vp[11] * p[2] + vp[15];
    return [((vp[0] * p[0] + vp[4] * p[1] + vp[8] * p[2] + vp[12]) / w * 0.5 + 0.5) * W, (0.5 - (vp[1] * p[0] + vp[5] * p[1] + vp[9] * p[2] + vp[13]) / w * 0.5) * H, w];
  }

  // ---------- 一帧 ----------
  let panels = () => [];
  function use(p) { gl.useProgram(p.p); return p.u; }
  function bind(u, n, t) { gl.activeTexture(gl.TEXTURE0 + n); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(u, n); }
  function frame(now) {
    requestAnimationFrame(frame);
    if (!ready || document.hidden) return;
    const busy = now < busyUntil;
    const rest = !document.hasFocus() || now - ptr.moved > 60000 ? 110 : root.dataset.page === 'overview' || root.hasAttribute('data-tree') || root.hasAttribute('data-form') ? 40 : 62; // 没人看、一分钟没动鼠标，就慢下来
    if (now - lastDraw < (busy ? 15 : rest)) return; // 平时一秒 24 帧，和电影一样；切页时才拉满
    const dt = Math.min(0.05, (now - lastDraw) / 1000 || 0.016); lastDraw = now;
    clock += calm.matches ? 0 : dt;
    const k = 1 - Math.exp(-dt * 3.0); let move = 0;
    for (const n of ['span', 'yaw', 'dim', 'sx', 'sy']) { move += Math.abs(goal[n] - cam[n]); cam[n] = mix(cam[n], goal[n], k); }
    for (let i = 0; i < 3; i += 1) { move += Math.abs(goal.at[i] - cam.at[i]); cam.at[i] = mix(cam.at[i], goal.at[i], k); }
    if (move > 0.01) busyUntil = Math.max(busyUntil, now + 120);
    hiK = mix(hiK, focus.mode ? 1 : 0, 1 - Math.exp(-dt * (focus.mode ? 9 : 5)));
    for (let i = 0; i < 4; i += 1) vit[i] = mix(vit[i], vital[i], 1 - Math.exp(-dt * 1.6));
    if (morph < 1) { morph = Math.min(1, morph + dt / pace); busyUntil = Math.max(busyUntil, now + 200); }
    if (growing.length) { for (const g of growing) { g.v = Math.min(1.05, g.v + dt * 0.38); tree.info[g.i * 4 + 3] = g.v; } growing = growing.filter((g) => g.v < 1.05); sendInfo(); busyUntil = Math.max(busyUntil, now + 200); }
    grown = calm.matches ? 1.05 : Math.min(1.05, grown + dt * 0.42); if (grown < 1.05) busyUntil = now + 200;
    if (bloom < 1 && morph > 0.62 && grown > 1) { bloom = calm.matches ? 1 : Math.min(1, bloom + dt * 0.75); busyUntil = Math.max(busyUntil, now + 200); }
    draw(clock);
    if (!root.classList.contains('gl-on')) root.classList.add('gl-on'); // 第一帧画出来以前，面板先用普通底色
    for (const f of onFrame) f(now);
  }
  let pace = 2.2; // 丝挪过去用几秒
  function draw(t) {
    const ax = matrices(t), px = 2 * Math.tan(FOV / 2) / sh;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb.ms.f); gl.viewport(0, 0, sw, sh); gl.depthMask(true); gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.bindVertexArray(null);
    let u = use(P.back); bind(u.uDeep, 0, tex.deep); gl.uniform1f(u.uT, t);
    const as = W / H, ia = 1.5; gl.uniform2f(u.uAsp, as > ia ? 0.9 : 0.9 * as / ia, as > ia ? 0.9 * ia / as : 0.9);
    const zoom = Math.pow(3.95 / cam.span, 0.35); gl.uniform4f(u.uCam, -cam.sx * 0.06 + cam.at[0] * 0.03 - ptr.x * 0.010, (cam.at[1] - 0.8) * 0.05 - ptr.y * 0.006, zoom, 0); const mid = project([0, 1.1, 0]); gl.uniform2f(u.uMid, mid[0] / W, 1 - mid[1] / H);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.DEPTH_TEST);
    u = use(P.strand); gl.uniform1f(u.uForm, tree.form ? 1 : 0); bind(u.uPos, 0, tex.pos); bind(u.uInfo, 1, tex.info); bind(u.uOld, 2, morph < 1 && tex.old ? tex.old : tex.pos); gl.uniform1f(u.uMorph, tex.old ? morph : 1); gl.uniform3f(u.uFocus, focus.mode, focus.limb, focus.eng); gl.uniform4fv(u.uRoot, vit); gl.uniformMatrix4fv(u.uVP, false, vp); gl.uniform3fv(u.uEye, eye); gl.uniform1f(u.uT, t); gl.uniform1f(u.uPx, px); gl.uniform1f(u.uHi, hiK); gl.uniform1f(u.uGrow, grown);
    gl.disable(gl.BLEND); gl.uniform1f(u.uThin, 0); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, SEG * 2, tree.strands.length); // 粗的：挡得住后面
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); gl.uniform1f(u.uThin, 1); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, SEG * 2, tree.strands.length); // 细的：半透明
    gl.disable(gl.DEPTH_TEST); gl.uniform1f(u.uThin, 2); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, SEG * 2, tree.strands.length); gl.enable(gl.DEPTH_TEST); // 点亮的线钻进主干里也看得见
    const fine = Math.min(grown, 0.9 + 0.15 * bloom);
    if (tree.leafN) { u = use(P.leaf); gl.uniformMatrix4fv(u.uVP, false, vp); gl.uniform3fv(u.uEye, eye); gl.uniform1f(u.uT, t); gl.uniform1f(u.uPx, px); gl.uniform1f(u.uHi, hiK); gl.uniform1f(u.uOpen, grown < 1 ? 0 : bloom); gl.uniform3f(u.uFocus, focus.mode, focus.limb, focus.eng); gl.bindVertexArray(tree.leafVao); gl.drawArrays(gl.POINTS, 0, tree.leafN); }
    u = use(P.dust); gl.uniformMatrix4fv(u.uVP, false, vp); gl.uniform3fv(u.uEye, eye); gl.uniform1f(u.uT, t); gl.uniform1f(u.uPx, px); gl.uniform1f(u.uHi, hiK); gl.uniform1f(u.uGrow, fine); gl.uniform3f(u.uFocus, focus.mode, focus.limb, focus.eng);
    gl.bindVertexArray(tree.dustVao); gl.drawArrays(gl.POINTS, 0, tree.dustN);
    if (tree.budN) { u = use(P.bud); gl.uniformMatrix4fv(u.uVP, false, vp); gl.uniform1f(u.uT, t); gl.uniform1f(u.uHi, hiK); gl.uniform1f(u.uGrow, fine); gl.uniform1f(u.uDpr, sh / H); gl.bindVertexArray(tree.budVao); gl.disable(gl.DEPTH_TEST); gl.drawArrays(gl.POINTS, 0, tree.budN); }
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb.ms.f); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fb.scene.f); gl.blitFramebuffer(0, 0, sw, sh, 0, 0, sw, sh, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    // 一层层缩小再放大：光晕和磨砂玻璃用的是同一套模糊
    u = use(P.down); let a = fb.scene;
    for (const d of fb.down) { gl.bindFramebuffer(gl.FRAMEBUFFER, d.f); gl.viewport(0, 0, d.w, d.h); bind(u.uA, 0, a.t); gl.uniform2f(u.uD, 1 / a.w, 1 / a.h); gl.drawArrays(gl.TRIANGLES, 0, 3); a = d; }
    u = use(P.up); gl.uniform1f(u.uK, 0.72);
    for (let i = fb.up.length - 1; i >= 0; i -= 1) { const d = fb.up[i]; gl.bindFramebuffer(gl.FRAMEBUFFER, d.f); gl.viewport(0, 0, d.w, d.h); bind(u.uA, 0, a.t); bind(u.uB, 1, fb.down[i].t); gl.uniform2f(u.uD, 0.5 / a.w, 0.5 / a.h); gl.drawArrays(gl.TRIANGLES, 0, 3); a = d; }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, cv.width, cv.height);
    u = use(P.final); bind(u.uS, 0, fb.scene.t); bind(u.uB1, 1, fb.up[1].t); bind(u.uB2, 2, fb.up[3].t); bind(u.uB3, 3, fb.up[2].t);
    gl.uniform2f(u.uRes, cv.width, cv.height); gl.uniform1f(u.uT, t); gl.uniform1f(u.uDpr, dpr); gl.uniform1f(u.uDim, cam.dim);
    const l = project(HEART); gl.uniform2f(u.uLight, l[0] * dpr, l[1] * dpr); gl.uniform2f(u.uPtr, ptr.px * dpr, ptr.py * dpr);
    const list = panels().slice(0, 10), R = new Float32Array(40), G = new Float32Array(40);
    list.forEach((q, i) => { R.set([q.x * dpr, q.y * dpr, q.w * dpr, q.h * dpr], i * 4); G.set([q.r * dpr, q.tint, q.frost, q.shade], i * 4); });
    gl.uniform1i(u.uN, list.length); gl.uniform4fv(u.uR, R); gl.uniform4fv(u.uG, G);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // ---------- 把树搬进显卡 ----------
  // 每根丝从哪里挪过来。同一棵树：同一根枝的丝还认得自己，新的枝从根上长；换了一棵树：从左到右一根对一根
  function weave(from, to) {
    const n = to.strands.length, m = from.strands.length, out = new Float32Array(n * SEG * 4), same = from.name === to.name, was = new Map(from.limbs.map((L, i) => [L.id, from.byLimb[i]])), fresh = [];
    to.strands.forEach((s, i) => {
      const l = same ? was.get(to.limbs[s.limb].id) : null; let src = from.data, o = Math.min(m - 1, Math.floor(i * m / n));
      if (l?.length) o = l[Math.min(l.length - 1, Math.floor(s.rank * l.length + 1e-6))].i; else if (same) { src = to.data; o = i; fresh.push(i); }
      out.set(src.subarray(o * SEG * 4, (o + 1) * SEG * 4), i * SEG * 4);
    });
    return { out, fresh: fresh.length < n * 0.8 ? fresh : [] }; // 几乎全是新的，就别从零长起，免得树没了一截
  }
  function upload(from) {
    const n = tree.strands.length; for (const k of ['old', 'pos', 'info']) if (tex[k]) { gl.deleteTexture(tex[k]); tex[k] = null; }
    morph = 1; growing = [];
    if (from) { const w = weave(from, tree); if (!calm.matches) { tex.old = floatTex(SEG, n, w.out); morph = 0; pace = from.name === tree.name ? 2.2 : 1.5; if (from.name !== tree.name) bloom = 0; for (const i of w.fresh) { tree.info[i * 4 + 3] = 0; growing.push({ i, v: 0 }); } } }
    tex.pos = floatTex(SEG, n, tree.data);
    tree.infoH = Math.ceil(n / 64); const info = new Float32Array(64 * tree.infoH * 4); info.set(tree.info.subarray(0, n * 4)); tree.info = info;
    tex.info = floatTex(64, tree.infoH, info);
    if (tree.dustVao) { dropVao(tree.dustVao); tree.dustVao = null; }
    const pt = [], pc = [], cap = Math.round(9000 * quality * n / 2300); seed = 99;
    for (let i = 0; i < cap; i += 1) {
      const s = tree.strands[Math.floor(rnd() * n)], k = SEG - 1 - Math.floor(rnd() ** 1.5 * 15), o = (s.i * SEG + k) * 4, sp = 0.022 + 0.03 * rnd();
      pt.push(tree.data[o] + gauss() * sp, tree.data[o + 1] + gauss() * sp, tree.data[o + 2] + gauss() * sp, 0.006 + 0.010 * rnd() ** 3); pc.push(rnd(), rnd(), rnd(), s.limb);
    }
    tree.dustN = pt.length / 4; tree.dustVao = vao(pt, pc, 0); buds();
  }
  const sendInfo = () => { gl.bindTexture(gl.TEXTURE_2D, tex.info); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 64, tree.infoH, gl.RGBA, gl.FLOAT, tree.info); };
  const INK = [[0.95, 0.43, 0.20], [0.18, 0.62, 0.74], [0.55, 0.45, 0.95], [0.60, 0.72, 1.0]];
  function buds() {
    const p = [], c = [], lp = [], lc = []; tree.budN = 0; tree.leafN = 0; tree.leaves = [];
    for (const s of tree.strands) if (s.job) {
      const st = tree.info[s.i * 4 + 2], e = INK[s.eng], j = s.job; if (j.quiet) continue; // 只在走到的地方亮，枝头不另点灯
      if (j.leaf) { const r = (s.i * 0.6180339) % 1; lp.push(...s.end, Math.round(1000 * mix(0.066, 0.098, r) * (tree.jobs.length < 80 ? 1.2 : 1)) + s.limb / 100); lc.push((s.i * 0.7548776) % 1, Math.min(1, j.tone ?? 0.3) + (j.dry ? 2 : 0) + (j.set || 0) * 4, s.limb / Math.max(1, tree.limbs.length - 1), st); tree.leaves.push({ id: j.id, p: s.end }); continue; }
      p.push(...s.end, 1); c.push(...(st < 0.5 ? e.map((v) => 0.17 + v * 0.10) : st === 3 ? [1, 0.74, 0.34] : st === 4 ? [0.85, 0.28, 0.2] : e), st);
    }
    if (tree.budVao) { dropVao(tree.budVao); tree.budVao = null; } if (tree.leafVao) { dropVao(tree.leafVao); tree.leafVao = null; }
    if (p.length) { tree.budN = p.length / 4; tree.budVao = vao(p, c, 0); }
    if (lp.length) { tree.leafN = lp.length / 4; tree.leafVao = vao(lp, lc, 0); }
  }
  const held = new Map(); // 每个 vao 用着哪两块显存，丢的时候一起还
  function dropVao(v) { (held.get(v) || []).forEach((x) => gl.deleteBuffer(x)); held.delete(v); gl.deleteVertexArray(v); }
  function vao(a, b, div) {
    const v = gl.createVertexArray(); gl.bindVertexArray(v); held.set(v, []);
    [a, b].forEach((d, i) => { const x = gl.createBuffer(); held.get(v).push(x); gl.bindBuffer(gl.ARRAY_BUFFER, x); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(d), gl.STATIC_DRAW); gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(i, div); });
    gl.bindVertexArray(null); return v;
  }
  function loadDeep(src) {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([4, 14, 16, 255])); tex.deep = t;
    const im = new Image(); im.onload = () => { gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); };
    im.src = src;
  }
  function boot() {
    gl = cv.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    if (!gl || !gl.getExtension('EXT_color_buffer_float')) return false;
    gl.getExtension('OES_texture_float_linear');
    for (const n of Object.keys(SRC)) P[n] = program(n);
    loadDeep('/ygg/deep.jpg');
    resize(); addEventListener('resize', resize);
    addEventListener('pointermove', (e) => { ptr.tx = e.clientX / W * 2 - 1; ptr.ty = e.clientY / H * 2 - 1; ptr.px = e.clientX; ptr.py = e.clientY; ptr.moved = performance.now(); }, { passive: true });
    requestAnimationFrame(frame);
    return true;
  }
  return {
    canvas: cv,
    start(host) { host.prepend(cv); try { return boot(); } catch (e) { console.error('树没画出来', e); return false; } },
    // limbs：[{ id, name, eng, weight, jobs: [{ id, eng, … }] }]，从左到右。jobs 里带 leaf 的画成叶子。
    // roots：几条根（3 或 4）；name：哪一棵树；full、size：多密、多大；hold：先长好放着，不换上去。枝变了，丝从旧的样子挪过去，新的枝从根上长
    plant(limbs, all, { name = 'home', full, size, roots, hold } = {}) {
      const next = grow(limbs, { full, size, roots }); next.name = name; next.jobs = all; return hold ? next : this.show(next);
    },
    show(next) {
      if (!next || next === tree) return tree; const from = ready ? tree : null; tree = next; jobs = next.jobs; focus = { ...focus, mode: 0 }; hiK = 0;
      upload(from); ready = true; busyUntil = performance.now() + 3000; return tree;
    },
    view(name, shift) { goal = { ...(VIEW[name] || VIEW.overview), sx: shift?.x || 0, sy: shift?.y || 0 }; if (shift?.span) goal.span *= shift.span; busyUntil = performance.now() + 1800; },
    // 照给好的形状长一棵（knit）；hold 先放着不换上去
    knit(groups, { name = 'form', roots, hold } = {}) { const next = knit(groups, roots); next.name = name; next.form = true; next.jobs = next.limbs.flatMap((L) => L.jobs); return hold ? next : this.show(next); },
    SEG, ROOT_SEG,
    // 指着哪根枝、哪条根、哪一截（band，从多高到多高）、哪一拨叶子（set）：它亮一点，别的暗下去；不指就都一样
    focus(f) { if (f?.kind === 'set') focus = { mode: 4, limb: f.set, eng: -1 }; else if (f?.kind === 'band') focus = { mode: 3, limb: f.a, eng: f.b }; else if (f) focus = { mode: f.kind === 'root' ? 2 : 1, limb: f.limb ?? -1, eng: f.eng ?? -1 }; else focus = { ...focus, mode: 0 }; busyUntil = Math.max(busyUntil, performance.now() + 700); },
    // 哪几件事亮着：Map(派活编号 → 1 看着的 / 2 正在做 / 3 等用户 / 4 没做成)。写成 [状态, 走到第几成] 的，光只亮到那里
    light(map, of = tree) { if (!tree || of !== tree) return; let ch = false; for (const s of tree.strands) { const g = s.job && map.get(s.job.id), v = (Array.isArray(g) ? g[0] : g) || 0, o = s.i * 4 + 2; if (tree.info[o] !== v) { tree.info[o] = v; ch = true; } if (s.job?.quiet) { const to = Array.isArray(g) ? g[1] : 1.05; if (tree.info[o + 1] !== to) { tree.info[o + 1] = to; ch = true; } } } if (ch) { sendInfo(); buds(); } },
    vital(v) { vital = [0, 1, 2, 3].map((i) => v[i] ?? 1); },
    // 刚派出去的活：在它那根枝上找一根素的丝，从根长到枝头
    sprout(j, li, of = tree) {
      const list = of?.byLimb[li]; if (!list || j.strand != null) return;
      const T = of.limbs[li].tip, whole = Math.hypot(T[0], T[1] - 0.62), ux = T[0] / whole, uy = (T[1] - 0.62) / whole, off = (q) => Math.abs((q.end[0] * ux + (q.end[1] - 0.62) * uy) / whole - 0.84) + 1.5 * Math.abs(q.end[0] * uy - (q.end[1] - 0.62) * ux) / whole; // 长在枝头里面一点，别顶着名字
      const s = list.filter((q) => !q.job && !q.frame && q.eng === j.eng).sort((a, b) => off(a) - off(b))[0] || list.findLast((q) => !q.job);
      if (!s) return; s.job = j; j.strand = s.i; j.at = s.end; if (of === tree && !calm.matches) { tree.info[s.i * 4 + 3] = 0; growing.push({ i: s.i, v: 0 }); }
    },
    pickLeaf(x, y) { // 鼠标底下是哪片叶子
      if (!tree?.leaves?.length || !vp || bloom < 0.5) return null; let b = null, bd = 11;
      for (const q of tree.leaves) { const p = project(q.p), d = Math.hypot(p[0] - x, p[1] - y); if (d < bd) { bd = d; b = q; } }
      return b;
    },
    pick(x, y) { // 鼠标底下是哪根枝、哪条根、还是主干
      if (!tree || !vp) return null; let b = null, bd = 1e9;
      for (const q of tree.hits) { const p = project(q.p), d = Math.hypot(p[0] - x, p[1] - y) - ((q.r || 26) - 26); if (d < bd) { bd = d; b = q; } }
      return bd < 26 ? { kind: b.kind, i: b.i } : null;
    },
    set panels(f) { panels = f; },
    set onFrame(f) { onFrame.push(f); },
    regrow() { grown = 0; busyUntil = performance.now() + 3000; },
    project,
    get tree() { return tree; },
    set scale(k) { quality = k; resize(); },
    freeze(t) { grown = 1.05; hiK = focus.mode ? 1 : 0; vit = vital.slice(); morph = 1; bloom = 1; Object.assign(cam, goal, { at: goal.at.slice() }); clock = t; draw(t); for (const f of onFrame) f(performance.now()); },
  };
})();
