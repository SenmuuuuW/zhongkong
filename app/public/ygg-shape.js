'use strict';
// 一种阵型长什么样。只看每一步在做什么（do），不看阵型叫什么：别人投稿的阵型也能自己长出来。
//   写：一股丝往上长。带分身写：分成几股再合拢。带分身查：先伸出几圈去看，回来再长粗。
//   图纸、拆单：先编一个空笼子。你点头：所有丝从一个窄口穿过去。验收没过再来：盘着往上，一圈一轮。每一件都走一遍：一节一节，像竹子。
//   审：另一个人的那股从自己的根长上来，缠一道就走。各写一份：几股从地里就分开长。挑：裁判绕一圈，没挑上的断在圈外面。
//   写的那一步交代了要自己查一遍的：侧面绕回来一股，再跟着往上。
// 从下往上就是先后。这里只算点，不碰页面也不碰画布：树（ygg-scene.js 的 knit）和底下那排小图（glyph）用的是同一份。
window.yggShape = (() => {
  const N = 74; // 露在地上的一根丝取几个点，和 ygg-scene.js 的 SEG - ROOT_SEG 一样
  const CROWN = 12; // 其中几个留给树冠
  const WRAP = [18, 14]; // 缠上来的那股：从根到开始缠用几个点，离开以后用几个点
  const Y0 = 0.12, YC = 1.60; // 从哪开始离地、到哪开始散成树冠
  const TAU = Math.PI * 2;
  const mix = (a, b, k) => a + (b - a) * k;
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const hash = (i, k) => { const x = Math.sin((i + 1) * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x); };
  const hump = (h, p) => Math.pow(Math.max(0, Math.sin(Math.PI * clamp(h, 0, 1))), p);

  // ---------- 一步占多高 ----------
  const TALL = { rope: 1, echo: 1, petal: 1.15, split: 1.7, cage: 1, neck: 0.42, coil: 2.3, beads: 2.4, wrap: 1.05, lanes: 1.7, ring: 0.5 };
  const DENSE = { coil: 3.6, beads: 2.2, wrap: 1.1, cage: 1.5, petal: 1.5, split: 1.3, lanes: 1.2 };
  const SELF = /自己.{0,12}(检查|查一遍|核对|再查)|从头(检查|查)/;
  const no = (s, i) => s.n ?? i + 1;

  function bandsOf(plan, { clones = 3, items = 0, rounds = 0 } = {}) {
    const steps = plan.steps, each = steps.find((s) => s.do === 'each'), back = steps.find((s) => s.do === 'check'), out = [];
    const add = (kind, of, more) => out.push({ kind, steps: of, w: TALL[kind], ...more });
    for (let i = 0; i < steps.length; i += 1) {
      const s = steps[i], at = no(s, i);
      if (s.do === 'each' || s.do === 'check') continue;
      const loop = each && at === each.from ? { kind: 'beads', end: each.to, by: each, count: clamp(items || plan.stops?.items || 5, 2, 7) }
        : back && at === (back.to || 1) ? { kind: 'coil', end: no(back, steps.indexOf(back)) - 1, by: back, count: clamp(rounds || plan.stops?.rounds || 4, 2, 5) } : null;
      if (loop) {
        const of = steps.filter((q, k) => no(q, k) >= at && no(q, k) <= loop.end);
        add(loop.kind, of, { count: loop.count, by: loop.by });
        i += Math.max(0, of.length - 1);
        continue;
      }
      if (s.do === 'scout') { add('petal', [s], { count: clones }); add('rope', [s], { w: 0.75, after: true }); }
      else if (s.do === 'lead') add('split', [s], { count: clones });
      else if (s.do === 'plan') add('cage', [s]);
      else if (s.do === 'split') add('cage', [s], { w: 0.72 });
      else if (s.do === 'ok') add('neck', [s]);
      else if (s.do === 'review') add('wrap', [s]);
      else if (s.do === 'race') add('lanes', [s], { count: Math.max(2, s.seats?.length || 2), first: !out.length });
      else if (s.do === 'pick') add('ring', [s]);
      else add(SELF.test(s.say || '') ? 'echo' : 'rope', [s], s.do === 'fix' ? { w: 0.7 } : null);
    }
    if (!out.length) add('rope', []);
    const all = out.reduce((n, b) => n + b.w, 0); let y = Y0;
    for (const b of out) { b.a = y; y += (YC - Y0) * b.w / all; b.b = y; }
    return out;
  }

  // ---------- 取样：弯得厉害的地方多取几个点，圈才圆 ----------
  function samplesOf(bands) {
    const want = bands.map((b) => b.w * (DENSE[b.kind] || 1)), sum = want.reduce((a, b) => a + b, 0), n = N - CROWN, ys = [];
    let left = n;
    bands.forEach((b, i) => {
      const k = i === bands.length - 1 ? left : clamp(Math.round(n * want[i] / sum), 3, left - (bands.length - 1 - i) * 3); left -= k;
      for (let q = 0; q < k; q += 1) ys.push({ y: mix(b.a, b.b, q / k), b });
    });
    return ys;
  }

  // 丝和丝并在一起的那根轴，带一点自然的弯
  const spine = (y) => [0.05 * Math.sin(y * 2.3 + 0.5) - 0.03, 0.03 * Math.sin(y * 1.9 + 1)];

  function of(plan, opts = {}) {
    const total = opts.total || 1500, bands = bandsOf(plan, opts), ys = samplesOf(bands), steps = plan.steps;
    const race = bands.find((b) => b.kind === 'lanes'), pick = bands.find((b) => b.kind === 'ring');
    const lanes = race ? race.steps[0].seats || [] : [];
    const won = race && pick ? clamp(opts.won ?? 0, 0, Math.max(0, lanes.length - 1)) : -1; // 挑中的是哪一条道。还没比的先画第一条，只是个样子
    const thick = 0.0050 * Math.sqrt(total) * (bands.some((b) => b.kind === 'coil') ? 0.62 : 1);
    // 主干那股是谁的：一路写下来的人；各写一份时一人一股
    const main = race ? lanes.slice() : [...new Set(steps.filter((s) => ['write', 'lead', 'scout', 'fix', 'plan', 'split'].includes(s.do)).flatMap((s) => s.seats || []))];
    if (!main.length) main.push('writer');
    const boss = steps.find((s) => ['write', 'lead', 'scout'].includes(s.do))?.seats?.[0];

    // 主干上的一根丝。q：{ a 朝哪个角, r 离中间多远, u, v, w 随便几个数, lane 第几条道 }
    function trunkLine(q) {
      const out = [], lose = race && pick && q.lane !== won;
      let last = null;
      for (const { y, b } of ys) {
        const h = (y - b.a) / (b.b - b.a), T = (y - Y0) / (YC - Y0), S = spine(y), tw = q.a + y * 1.5;
        let R = thick * mix(1.04, 0.82, T), x = Math.cos(tw) * q.r * R, z = Math.sin(tw) * q.r * R, dy = 0;
        if (b.kind === 'neck') { const k = 1 - 0.70 * hump(h, 1.2); x *= k; z *= k; }
        else if (b.kind === 'cage') {
          const e = hump(h, 0.62), col = Math.floor(q.u * 11), dir = q.v < 0.5 ? 1 : -1, an = col / 11 * TAU + dir * (h - 0.5) * 2.5, rr = 0.44 * e + 0.010 * (q.w - 0.5), k = smooth(0, 0.5, e);
          x = mix(x, Math.cos(an) * rr, k); z = mix(z, Math.sin(an) * rr, k);
        } else if (b.kind === 'split') {
          const e = smooth(0, 0.30, h) * (1 - smooth(0.72, 1, h)), k = b.count, j = Math.min(k - 1, Math.floor(q.u * k)), c = j - (k - 1) / 2, gap = k <= 3 ? 0.52 : 1.35 / k, rr = R / Math.sqrt(k) * 1.05, an = q.a * k + y * 3.2;
          x = mix(x, c * gap + Math.cos(an) * q.r * rr, e); z = mix(z, (j % 2 ? 0.16 : -0.10) + Math.sin(an) * q.r * rr, e); dy = 0;
        } else if (b.kind === 'petal') {
          if (q.v < 0.52) { // 伸出去看一圈的；剩下的在中间等着
            const k = Math.max(3, b.count + 1), j = Math.min(k - 1, Math.floor(q.u * k)), h0 = j / k * 0.52, e = hump((h - h0) / 0.48, 0.85), side = j % 2 ? 1 : -1, d = (0.50 + 0.20 * hash(j, 5)) * mix(0.50, 1, q.w);
            x = mix(x, side * d, e); z = mix(z, (j % 4 < 2 ? 0.20 : -0.20) * q.w + z * 0.4, e); dy = 0.10 * e * (q.w - 0.3);
          } else { x *= 0.72; z *= 0.72; }
        } else if (b.kind === 'coil') {
          const e = smooth(0, 0.10, h) * (1 - smooth(0.86, 1, h)), an = TAU * b.count * h + 0.4, rc = mix(0.46, 0.25, h) * e, rr = thick * 0.60, ux = Math.cos(an), uz = Math.sin(an);
          const cx = Math.cos(q.a + an * 0.3) * q.r * rr, cy = Math.sin(q.a + an * 0.3) * q.r * rr;
          x = mix(x, ux * (rc + cx), e); z = mix(z, uz * (rc + cx), e); dy = cy * e;
        } else if (b.kind === 'beads') {
          const e = Math.pow(Math.abs(Math.sin(Math.PI * b.count * h)), 0.75), rr = mix(thick * 0.40, 0.21, e), k = mix(q.r, mix(0.72, 1, q.r), e), an = q.a + y * 2.4;
          x = Math.cos(an) * rr * k; z = Math.sin(an) * rr * k;
        } else if (b.kind === 'lanes') {
          const e = b.first ? 1 - smooth(0.80, 1, h) : smooth(0, 0.25, h) * (1 - smooth(0.80, 1, h)), k = b.count, c = q.lane - (k - 1) / 2, gap = k <= 2 ? 0.92 : 1.5 / k, rr = R / Math.sqrt(k) * 1.15;
          const bend = 0.05 * Math.sin(h * 5 + q.lane * 2.1);
          x = mix(x, c * gap + bend + Math.cos(tw * 1.4) * q.r * rr, e); z = mix(z, (k > 2 && q.lane % 2 ? 0.2 : 0) + Math.sin(tw * 1.4) * q.r * rr, e);
          if (lose && h > 0.78) break;
        }
        last = [x + S[0], y + dy, z + S[1]];
        out.push(last);
      }
      if (lose) { // 没挑上的：断在圈外面，丝往外散开
        const side = Math.sign(q.lane - (lanes.length - 1) / 2) || 1, from = last, m = N - out.length;
        for (let k = 1; k <= m; k += 1) { const t = k / m; out.push([from[0] + side * (0.10 + 0.24 * q.u) * t + 0.10 * (q.v - 0.5) * t, from[1] + (0.20 + 0.16 * q.w) * t - 0.20 * q.u * t * t, from[2] + 0.22 * (q.w - 0.5) * t]); }
        return out;
      }
      return crown(out, last, q);
    }
    // 树冠：先分八股，再各自分叉，最外面散开
    function crown(out, from, q) {
      const b = Math.floor(q.u * 9), th = b / 9 * TAU + 0.5 + 0.35 * (hash(b, 1) - 0.5), ph = mix(0.10, 1.28, hash(b, 2)), A = [Math.sin(ph) * Math.cos(th), Math.cos(ph), Math.sin(ph) * Math.sin(th) * 0.8];
      const c = Math.floor(q.v * 4), t2 = th + (c - 1.5) * 0.62, p2 = clamp(ph + (hash(b * 7 + c, 3) - 0.42) * 0.95, 0, 1.6), B = [Math.sin(p2) * Math.cos(t2), Math.cos(p2), Math.sin(p2) * Math.sin(t2) * 0.8];
      const L1 = 0.32 * mix(0.85, 1.25, hash(b, 4)), L2 = 0.40 * mix(0.55, 1.1, q.w), cu = [hash(q.i, 7) - 0.5, hash(q.i, 8) - 0.62, hash(q.i, 9) - 0.5], S = spine(YC);
      for (let k = 1; k <= CROWN; k += 1) {
        const t = k / CROWN, g = 1 - 0.80 * smooth(0, 0.7, t), s1 = Math.min(1, t * 1.7), s2 = Math.max(0, t - 0.34) / 0.66;
        out.push([0, 1, 2].map((d) => {
          const core = d === 1 ? from[1] : (d === 0 ? S[0] : S[1]) + (from[d] - (d === 0 ? S[0] : S[1])) * g;
          return core + (d === 1 ? 0.07 * t : 0) + A[d] * L1 * s1 + B[d] * L2 * s2 + cu[d] * 0.20 * t * t * t;
        }));
      }
      return out;
    }

    // 从自己的根长上来，绕着主干缠几圈，再离开：审的人、裁判
    function wrapLine(q, w) {
      const out = [], [n1, n3] = WRAP, n2 = N - n1 - n3, flat = w.flat, end = w.a0 + w.dir * TAU * w.turns;
      const at = (h, y) => w.rad(h) + 0.018 * Math.cos(q.a) * q.r;
      const y2 = (h) => mix(w.ya, w.yb, h) + Math.sin(q.a) * q.r * flat;
      const p2 = (h) => { const y = y2(h), an = w.a0 + w.dir * TAU * w.turns * h, r = at(h, y), S = spine(y); return [S[0] + Math.cos(an) * r, y, S[1] + Math.sin(an) * r]; };
      const p0 = p2(0), foot = [w.foot[0] + Math.cos(q.a) * q.r * 0.05, Y0, w.foot[1] + Math.sin(q.a) * q.r * 0.05];
      for (let k = 0; k < n1; k += 1) {
        const t = k / n1, e = smooth(0.35, 1, t), low = [foot[0] + Math.cos(q.a + t * 4) * q.r * 0.012, foot[2] + Math.sin(q.a + t * 4) * q.r * 0.012];
        out.push([mix(low[0], p0[0], e), mix(Y0, p0[1], t), mix(low[1], p0[2], e)]);
      }
      for (let k = 0; k < n2; k += 1) out.push(p2(k / (n2 - 1)));
      const from = out[out.length - 1], S = spine(w.yb), dx = Math.cos(end), dz = Math.sin(end);
      for (let k = 1; k <= n3; k += 1) { // 看完就走，枝头散开一小撮
        const t = k / n3, go = 0.34 * t + 0.14 * q.u * t * t;
        out.push([from[0] + (dx * 0.9 - w.dir * dz * 0.25) * go + 0.16 * (q.v - 0.5) * t * t, from[1] + (0.16 + 0.12 * q.w) * t + 0.10 * (q.u - 0.5) * t * t, from[2] + (dz * 0.9 + w.dir * dx * 0.25) * go * 0.8 + 0.14 * (q.w - 0.5) * t * t]);
      }
      return out;
    }
    // 自己从头查一遍：到了上面，从侧面绕回底下，再跟着往上
    function echoLine(q, b) {
      const out = [], ya = mix(b.a, b.b, 0.30), yb = mix(b.a, b.b, 0.86), n1 = 16, n2 = 26, n3 = N - CROWN - n1 - n2;
      const rope = (y) => { const S = spine(y), tw = q.a + y * 1.5, R = thick * 0.95; return [S[0] + Math.cos(tw) * q.r * R, y, S[1] + Math.sin(tw) * q.r * R]; };
      for (let k = 0; k < n1; k += 1) out.push(rope(mix(Y0, yb, k / n1)));
      const top = rope(yb), low = rope(ya), wide = 0.46 + 0.05 * Math.cos(q.a) * q.r;
      for (let k = 0; k < n2; k += 1) {
        const t = k / (n2 - 1), an = Math.PI * t, e = hump(t, 0.7);
        out.push([mix(top[0], low[0], t) * (1 - e) + (S0(ya, yb, t) + wide * Math.sin(an)) * e, mix(yb, ya, smooth(0, 1, t)) + 0.10 * Math.sin(TAU * t) + 0.05 * Math.sin(q.a) * q.r * e, mix(top[2], low[2], t) * (1 - e) + 0.06 * e]);
      }
      for (let k = 0; k < n3; k += 1) out.push(rope(mix(ya, YC, k / n3)));
      return crown(out, out[out.length - 1], q);
    }
    const S0 = (a, b, t) => spine(mix(b, a, t))[0];

    // ---------- 一股一股列出来 ----------
    const dice = (salt, lane = 0) => (i) => ({ i: i * 13 + salt * 977, a: hash(i, salt) * TAU, r: Math.sqrt(hash(i, salt + 11)), u: hash(i, salt + 23), v: hash(i, salt + 37), w: hash(i, salt + 41), lane });
    const even = (n, lane = 0) => (i) => ({ i: i * 13, a: (i + 0.5) / n * TAU, r: 0.92, u: ((i * 0.6180339) % 1), v: (i * 0.7548776 + 0.13) % 1, w: 0.45 + 0.5 * ((i * 0.381966) % 1), lane }); // 小图用：匀着挑
    const echo = bands.find((b) => b.kind === 'echo');
    const groups = main.map((seat, g) => {
      const n = Math.round(race ? total / main.length : main.length === 1 ? total : seat === boss ? total * 0.68 : total * 0.32 / (main.length - 1)) * (echo ? 0.76 : 1);
      return { id: `m:${seat}`, seat, main: true, lost: !!race && !!pick && g !== won, n: Math.round(n), q: dice(g + 1, g), line: trunkLine };
    });
    if (echo) groups.push({ id: 'echo', seat: echo.steps[0].seats?.[0] || main[0], n: Math.round(total * 0.24), q: dice(31), line: (q) => echoLine(q, echo) });
    let side = 1; const sideOf = new Map();
    const wrap = (id, seat, w) => { groups.push({ id, seat, n: w.n || 300, q: dice(51 + groups.length), line: (q) => wrapLine(q, w), at: (h) => WRAP[0] + (N - WRAP[0] - WRAP[1]) * h }); }; // at：缠到几成，是第几个点
    for (const b of bands) {
      if (b.kind === 'wrap') {
        const s = b.steps[0], c = side; sideOf.set(s, c); side = -side;
        wrap(`w:${no(s, steps.indexOf(s))}`, s.seats?.[0] || 'reviewer', { ya: b.a + 0.03, yb: b.b - 0.03, turns: 2, dir: c, a0: c > 0 ? 0 : Math.PI, foot: [c * 0.50, 0.05], flat: 0.040, rad: (h) => mix(0.34, thick + 0.055, smooth(0, 0.16, h)) });
      } else if (b.kind === 'ring') {
        const s = b.steps[0]; sideOf.set(s, 1);
        wrap(`w:${no(s, steps.indexOf(s))}`, s.seats?.[0] || 'reviewer', { n: 240, ya: b.a - 0.02, yb: b.a + (b.b - b.a) * 0.55, turns: 2, dir: 1, a0: -Math.PI / 2, foot: [0, -0.24], flat: 0.022, rad: (h) => mix(0.30, thick * 0.9 + 0.06, smooth(0, 0.5, h)) });
      } else if (b.kind === 'beads' || b.kind === 'coil') {
        const s = b.steps.find((q) => q.do === 'review'); if (!s) continue;
        const c = side; sideOf.set(s, c); side = -side;
        wrap(`w:${no(s, steps.indexOf(s))}`, s.seats?.[0] || 'reviewer', { n: 280, ya: b.a + 0.02, yb: b.b, turns: b.count, dir: c, a0: c > 0 ? 0 : Math.PI, foot: [c * 0.52, 0.05], flat: 0.013,
          rad: (h) => mix(0.36, mix(thick * 0.45, 0.225, Math.pow(Math.abs(Math.sin(Math.PI * b.count * h)), 0.75)) + 0.03, smooth(0, 0.10, h)) });
      }
    }

    // ---------- 名字挂在哪 ----------
    // 往上写的人站左边，看的人站在他那股丝的一边；各写一份的各站各的道旁边
    const reach = { rope: thick, echo: thick, petal: 0.62, split: 0.72, cage: 0.44, neck: thick * 0.4, coil: 0.44, beads: 0.21, wrap: thick + 0.06, lanes: 0.5, ring: thick + 0.1 };
    const marks = [];
    const mark = (s, seat, b, y, c, x, more) => marks.push({ step: s ? no(s, steps.indexOf(s)) : 0, do: s?.do || '', seat, y, side: c, a: b.a, b: b.b, p: [spine(y)[0] + c * x, y, 0], ...more });
    for (const b of bands) {
      const mid = (b.a + b.b) / 2;
      if (b.kind === 'lanes') b.steps[0].seats.forEach((seat, j) => { const c = j - (b.count - 1) / 2, gap = b.count <= 2 ? 0.92 : 1.5 / b.count; mark(b.steps[0], seat, b, mid - 0.10 + (b.count > 2 ? (j % 2 ? 0.2 : -0.1) : 0), Math.sign(c) || 1, Math.abs(c * gap) + 0.12, { limb: `m:${seat}` }); });
      else if (b.kind === 'beads' || b.kind === 'coil') {
        const list = b.steps, n = list.filter((q) => q.do !== 'review').length; let k = 0;
        for (const s of list) { if (s.do === 'review') mark(s, s.seats?.[0], b, mix(b.a, b.b, 0.42), sideOf.get(s), 0.30, { loop: true, limb: `w:${no(s, steps.indexOf(s))}` }); else { mark(s, s.seats?.[0], b, mix(b.a, b.b, n > 1 ? mix(0.22, 0.70, k / (n - 1)) : 0.36), -1, reach[b.kind], { loop: true }); k += 1; } }
        mark(b.by, '', b, mix(b.a, b.b, b.kind === 'coil' ? 0.62 : 0.86), sideOf.get(list.find((q) => q.do === 'review')) || 1, reach[b.kind] + 0.02, { loop: true, count: b.count });
      } else if (!b.after) {
        const s = b.steps[0]; if (!s) continue; const c = sideOf.get(s) || (s.do === 'ok' ? 1 : -1);
        mark(s, s.seats?.[0], b, b.kind === 'echo' ? mix(b.a, b.b, 0.30) : b.kind === 'rope' && bands.length === 1 ? 0.92 : mid, c, reach[b.kind] + 0.02, c > 0 && s.do !== 'ok' ? { limb: `w:${no(s, steps.indexOf(s))}` } : null);
        if (b.kind === 'echo') mark(s, '', b, mix(b.a, b.b, 0.60), 1, 0.52, { limb: 'echo', self: true });
        if (b.kind === 'petal') { const next = bands[bands.indexOf(b) + 1]; mark(s, '', next, (next.a + next.b) / 2, -1, thick + 0.02, { then: true }); }
      }
    }
    // 光走到多高，对应丝上的第几个点（0 到 1，含土里那段）
    const reachAt = (y, seg, rootSeg) => { let k = ys.findIndex((q) => q.y >= y); if (k < 0) k = ys.length; return (rootSeg + k) / (seg - 1); };
    return { groups, marks, bands, thick, reachAt, even };
  }

  // ---------- 底下那排小图 ----------
  // 同一份形状，每股只挑几根，从正面压平
  function glyph(plan, { w = 62, h = 58 } = {}) {
    const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), shape = of(plan), k = h / 2.35, X = (x) => (w / 2 + x * k).toFixed(1), Y = (y) => (h - 3 - (y + 0.02) * k).toFixed(1);
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`); svg.setAttribute('width', w); svg.setAttribute('height', h); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('class', 'yf-glyph');
    shape.groups.forEach((g, gi) => {
      const n = g.main ? Math.max(5, Math.round((shape.bands.some((b) => ['cage', 'split', 'petal'].includes(b.kind)) ? 16 : 10) / shape.groups.filter((q) => q.main).length)) : 3, pick = shape.even(n, g.main ? shape.groups.filter((q) => q.main).indexOf(g) : 0);
      for (let i = 0; i < n; i += 1) {
        const p = g.line(pick(i)), path = document.createElementNS(NS, 'path');
        path.setAttribute('d', p.map((q, j) => `${j ? 'L' : 'M'}${X(q[0])} ${Y(q[1])}`).join('')); path.setAttribute('class', g.main ? (g.lost ? 'lost' : 'main') : g.id === 'echo' ? 'main' : 'other');
        svg.append(path);
      }
    });
    return svg;
  }
  return { of, glyph, bandsOf, N };
})();
