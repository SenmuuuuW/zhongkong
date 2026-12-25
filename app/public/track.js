'use strict';
// 老账：你以前派出去写代码的活，哪些一次就成、哪些返工过。数是后台从工单里算的（lib/track.mjs），这里只管说和画。
//   say(odds)：一件活交回来，同样大小的以前怎么样，一句话。单子详情、任务面板、树上的卡片、阵型页共用
//   board(track, …)：「阵型」页右边那块。一片叶子一件活，绿的一次就成，黄的返工过；老返工的文件点开看上次为什么
//   hints(list)：单子详情里，开工前拿这些原因提醒了写的人什么
// 只说你这个项目自己的数，件数一起写出来；件数太少的不下结论。
(() => {
  const n = (v) => (Number.isFinite(v) ? v : 0);
  const SIZES = [
    { id: 'small', name: '改 0 到 2 个代码文件', short: '改得小的', like: '这么小的活' },
    { id: 'mid', name: '3 到 5 个', short: '改 3 到 5 个文件的', like: '差不多大的活' },
    { id: 'big', name: '6 个以上', short: '改 6 个以上的', like: '这么大的活' },
  ];
  const sizeOf = (id) => SIZES.find((s) => s.id === id) || null;
  const all = (redone, total) => (redone === total ? '都' : '');

  // 没有够得上说的话是 null
  function say(o) {
    const size = o && sizeOf(o.size);
    if (!size || !n(o.total) || !['take', 'look'].includes(o.call)) return null;
    const files = n(o.files) ? `改了 ${o.files} 个代码文件` : '没动代码，只改了文字或测试';
    const { spot } = o;
    return o.call === 'take'
      ? { call: 'take', head: '多半没事，看一眼就能收。', text: `${files}。${size.like}在这个项目里做过 ${o.total} 件，${o.total - n(o.redone)} 件一次就成。` }
      : { call: 'look', head: '收之前多看一眼。', text: `${files}。${size.like}在这个项目里做过 ${o.total} 件，${n(o.redone)} 件返工过。${spot ? `其中 ${near(spot.file)} 碰过 ${spot.total} 次，${all(spot.redone, spot.total) || `${spot.redone} 次`}返工过。` : ''}` };
  }

  // 哪几档直接收、哪几档多看一眼：和后台下结论用的是同一条线
  const callOf = (s) => (n(s?.total) < 5 ? '' : s.redone / s.total <= 0.25 ? 'take' : s.redone / s.total >= 0.4 ? 'look' : '');
  function rule(sizes) {
    const pick = (call) => SIZES.filter((z) => callOf(sizes.find((s) => s.id === z.id)) === call), take = pick('take'), look = pick('look');
    const join = (l) => (l.length === 2 && l[0].id === 'mid' ? '改 3 个文件以上的' : l.length === 3 ? '不管大小，' : l.map((z) => z.short).join('、'));
    return [take.length ? `${join(take)}多半一次就成，看一眼就能收。` : '', look.length ? `${join(look)}容易返工，收之前多看一眼，拿不准就再来一份比比。` : ''].join('') || '件数还少，看不出哪种更容易返工。';
  }

  const near = (f) => String(f).split('/').slice(-2).join('/'); // 路径太长，留最后两段，全的在悬停里
  const day = (t) => { const d = new Date(t); return Number.isNaN(+d) ? '' : `${d.getMonth() + 1} 月 ${d.getDate()} 日`; };
  const brief = (t) => { const s = String(t || '').replace(/^目标[：:]\s*/, ''); return s.length > 42 ? `${s.slice(0, 41)}…` : s; };
  // 指着一片叶子时写什么：树上和右边那排共用
  const note = (p) => [p.redone ? `返工 ${p.redone} 次` : '一次就成', n(p.files) ? `改了 ${p.files} 个代码文件` : '没动代码', day(p.at)].filter(Boolean).join(' · ');

  const inline = (t) => String(t || '').split('`').map((s, i) => (i % 2 ? h('code', { text: s }) : s)); // 反引号里的是代码
  // 上次为什么返工，一条一行，点了去看那张返工单。原话是后台从返工要求里摘的
  const whyEl = (why, open) => h('ul', { class: 'tk-why' }, why.map((w) => h('li', {}, h('button', { type: 'button', title: '看那次的返工要求', onclick: () => open?.({ id: w.job }) }, h('span', {}, inline(w.text)), h('time', { text: day(w.at) })))));
  // 老返工的一个文件：摘得到原因的能展开
  function spotEl(s, project, open) {
    const name = [h('code', { text: near(s.file), title: s.file }), h('span', { text: `碰过 ${s.total} 次，返工 ${s.redone}` })];
    if (!s.why?.length) return h('div', { class: 'tk-spot' }, name);
    const key = `spot:${project}:${s.file}`;
    return h('details', { class: 'tk-spot', 'data-fold-key': key, open: foldOpen.has(key) }, h('summary', { title: '看上次为什么返工' }, name), whyEl(s.why, open));
  }
  // 提醒有没有用，用数说话；带过提醒的不到 5 件，先不说
  const hinted = ({ hinted: t }) => (n(t?.total) >= 5 ? h('p', { text: `开工前提醒过这些的有 ${t.total} 件，返工 ${n(t.redone)} 件。` }) : null);
  // 一件活的详情里：开工前提醒了写的人什么
  function hints(list, open) {
    const l = (Array.isArray(list) ? list : []).filter((x) => x?.file && x.why?.length);
    return l.length ? h('div', {}, h('div', { class: 'block-title', text: '开工前提醒了它' }), h('div', { class: 'box tk-hints' }, l.map((x) => h('div', {}, h('p', {}, h('code', { text: near(x.file), title: x.file }), `以前碰过 ${x.total} 次，返工 ${x.redone} 次`), whyEl(x.why, open))))) : null;
  }

  // 右边那块。tracks 有几个项目，name 是现在看哪个；over(去看哪一档 / 哪一片)、open(点开哪一件)、swap(换项目)由用的人给
  function board(track, { tracks = [], over, open, swap }) {
    const others = tracks.filter((t) => n(t.total) >= 5), good = n(track.total) - n(track.redone);
    const row = (z) => {
      const s = track.sizes.find((x) => x.id === z.id) || {}, mine = track.past.filter((p) => p.size === z.id);
      if (!n(s.total)) return null;
      const leaves = h('div', { class: 'tk-leaves', role: 'img', 'aria-label': `${s.total} 件，${n(s.redone)} 件返工过` }, mine.map((p) => h('i', { class: p.redone ? 'dry' : null, 'data-id': p.id })));
      const pick = (e) => mine.find((p) => p.id === e.target.dataset?.id) || null;
      leaves.addEventListener('pointerover', (e) => { const p = pick(e); if (p) over?.({ size: z.id, leaf: p, at: e.target }); });
      leaves.addEventListener('click', (e) => { const p = pick(e); if (p) open?.(p); });
      const el = h('div', { class: 'tk-row' }, h('p', {}, h('span', { text: z.name }), h('span', { class: 'n' }, n(s.redone) ? h('b', { text: `返工 ${s.redone}` }) : '没返工过', ` / ${s.total}`)), leaves);
      el.addEventListener('pointerenter', () => over?.({ size: z.id }));
      el.addEventListener('pointerleave', () => over?.(null));
      return el;
    };
    return [
      h('div', { class: 'tk-head' }, h('h2', { text: '在你这里' }), others.length > 1 ? h('div', { class: 'tk-swap', role: 'group', 'aria-label': '看哪个项目' }, others.slice(0, 4).map((t) => h('button', { type: 'button', class: t === track ? 'on' : null, 'aria-pressed': String(t === track), 'data-fold': `track:${t.project}`, title: t.project, text: t.project, onclick: () => swap?.(t.project) }))) : null),
      h('strong', { text: `一次就成 ${good} / ${track.total}` }),
      h('div', { class: 'tk-rows' }, SIZES.map(row)),
      h('p', { text: rule(track.sizes) }),
      track.spots?.length ? h('div', { class: 'tk-spots' }, h('h3', { text: '老返工的地方' }), track.spots.map((x) => spotEl(x, track.project, open)), hinted(track)) : null,
    ].filter(Boolean);
  }

  window.trackView = { say, board, hints, note, brief, sizes: SIZES.map((s) => s.id) };
})();
