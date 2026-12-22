'use strict';
// 「阵型」页的成绩单：拿用户做过的几件活，每种做法各重做一遍，用当年的测试判对错，看谁做对了、花了多少。
// 数据来自后台的 /api/formations/record：做对几件、平均花多少、跟单挑比，都是后台算好的。这里只画，不下结论、不评哪种最好。
// formations.js 用 window.formationRecord：load 跟着那一页的刷新读；view 是这次要画什么，没变就不重画；
// draw 画出来，下面接着平时走完的局。还没拿旧活考过时和原来一样，只多一句。
// 活的名字、做法名、原因都是别处写来的字，一律当纯文字放。

(() => {
  const { num, words } = window.runsView;
  const SOLO = '单挑';
  const MAX_TABS = 5;
  const SAY = { pass: '做对', fail: '没做对', void: '不算', unfinished: '没跑完', todo: '还没跑到' };

  // ---------- 读数据 ----------
  // 不另起定时器。有一批在跑时隔 5 秒读一次；没有在跑的，外派有变化才读；没读到的，下次刷新再读，留着上次的
  const c = { at: 0, key: null, batches: null, failed: false, reading: null, paint: null };

  function load(key, force, paint) {
    c.paint = paint;
    if (c.reading || document.hidden) return;
    if (!force && c.at) {
      const age = Date.now() - c.at;
      const live = c.batches?.some((b) => b.state === 'running');
      if (age < PARTS_GAP || (!c.failed && key === c.key && !(live && age >= PARTS_LIVE))) return;
    }
    c.at = Date.now();
    c.key = key;
    c.reading = api('/api/formations/record')
      .then((d) => {
        if (!Array.isArray(d?.batches)) throw new Error('没有成绩');
        c.batches = d.batches;
        c.failed = false;
      })
      .catch(() => {
        c.failed = true;
      })
      .then(() => {
        c.at = Date.now();
        c.reading = null;
        paint();
      });
  }

  // ---------- 看哪一批 ----------
  let picked = null; // 点过的那一批；没点过、点回最新的，就一直跟着最新的走
  function view() {
    const tabs = (c.batches || []).slice(0, MAX_TABS);
    return {
      read: !!c.batches, failed: c.failed,
      tabs: tabs.map(({ id, project, created }) => ({ id, project, created })),
      batch: tabs.find((b) => b.id === picked) || tabs[0] || null,
    };
  }

  function dayText(t) {
    const d = new Date(t ?? NaN);
    if (!Number.isFinite(d.getTime())) return '';
    const year = d.getFullYear() === new Date(Date.now()).getFullYear() ? '' : `${d.getFullYear()} 年 `;
    return `${year}${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  }
  // 同一天考了几批的，带上几点
  function tabText(tab, tabs) {
    const day = dayText(tab.created);
    return day && tabs.filter((x) => dayText(x.created) === day).length > 1 ? `${day} ${hhmm(tab.created)}` : day || tab.id;
  }
  function tabsEl(b, tabs) {
    if (tabs.length < 2) return null;
    return h('div', { class: 'seg tiny fr-tabs', role: 'group', 'aria-label': '看哪一批' }, tabs.map((x, i) => h('button', {
      class: x.id === b.id ? 'on' : '', type: 'button', 'aria-pressed': String(x.id === b.id), 'data-fold': `record:${x.id}`,
      title: x.project, text: tabText(x, tabs),
      onclick: () => {
        picked = i ? x.id : null;
        c.paint();
      },
    })));
  }

  // ---------- 一格 ----------
  // 一件活跑了几遍的合成一格。做对、没做对的才算数；一遍算数的都没有，就看是还没跑到、没跑完，还是都不算
  function sumUp(reps) {
    const valid = reps.filter((r) => r.state === 'pass' || r.state === 'fail');
    const right = valid.filter((r) => r.state === 'pass').length;
    const ran = reps.filter((r) => r.state !== 'todo');
    const paid = valid.length ? valid : ran;
    return {
      reps, right, valid: valid.length, ran: ran.length,
      state: !valid.length ? ['todo', 'unfinished', 'void'].find((s) => reps.some((r) => r.state === s)) || 'todo'
        : right === valid.length ? 'pass' : right ? 'some' : 'fail',
      cost: paid.length ? paid.reduce((sum, r) => sum + num(r.fresh), 0) / paid.length : 0,
    };
  }

  // 一遍的结果，两句：做对没有、花了多少、用了多久；为什么不算、没跑完、要人看
  function tell(r) {
    const counts = r.state === 'pass' || r.state === 'fail';
    const why = words(r.note);
    return [
      [
        SAY[r.state],
        num(r.fresh) ? `花了 ${tokenText(r.fresh)}` : counts ? '没有用量记录' : '',
        num(r.ms) >= 1000 ? `用了 ${dur(new Date(0), new Date(r.ms))}` : '',
      ].filter(Boolean).join('，'),
      why ? `${counts ? '要人看' : '原因'}：${why}` : '',
    ];
  }
  // 读屏听到的一整句，悬停的小卡上有的这里都有
  function sentence(x, many) {
    if (!x.ran) return SAY.todo;
    const each = x.reps.map((r) => tell(r).filter(Boolean).join('，'));
    if (!many) return each[0];
    const sum = x.valid ? `${x.valid} 遍里做对 ${x.right} 遍${x.cost ? `，平均花了 ${tokenText(x.cost)}` : ''}` : SAY[x.state];
    return `${sum}。${each.map((s, i) => `第 ${i + 1} 遍：${s}`).join('；')}`;
  }

  // 悬停、键盘走到时的小卡，样子和时间轴那张一样（monitor.css 的 .tl-tip）
  let tip = null;
  let tipFor = null;
  function hideTip() {
    tipFor = null;
    if (tip) tip.hidden = true;
  }
  function placeTip() {
    if (!tipFor) return;
    const at = tipFor.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: tall } = tip;
    const top = at.bottom + 6 + tall <= window.innerHeight - 10 ? at.bottom + 6 : at.top - tall - 6;
    tip.style.left = `${Math.round(Math.max(10, Math.min(at.left + (at.width - w) / 2, window.innerWidth - w - 10)))}px`;
    tip.style.top = `${Math.round(Math.max(10, top))}px`;
  }
  function showTip(el, title, x, many) {
    if (!tip) {
      tip = h('div', { class: 'tl-tip fr-tip', 'aria-hidden': 'true' });
      document.body.append(tip);
      // 键盘走到看不见的格子，页面会自己滚过去：小卡跟着格子走
      $('fmBody').addEventListener('scroll', placeTip, { passive: true });
    }
    fill(tip, h('div', { class: 'tl-tip-t', text: title }), x.ran ? x.reps.flatMap((r, i) => {
      const [said, why] = tell(r);
      return [
        h('div', { class: 'tl-tip-m', text: many ? `第 ${i + 1} 遍：${said}` : said }),
        why ? h('div', { class: 'tl-tip-r is-warn', text: why }) : null,
      ];
    }) : h('div', { class: 'tl-tip-m', text: SAY.todo }));
    tip.hidden = false;
    tip.style.left = '0px'; // 先放到最左边再量宽：还贴着右边时，量出来的会偏窄
    tipFor = el;
    placeTip();
  }

  // 做对是实心的勾，没做对是空心的叉，没跑到是虚线圈；跑了几遍的写「2 / 3」。下面的横杠是花了多少，这一行最贵的那格是满的
  function cellEl(b, k, a, x, top, isNew) {
    const many = b.repeats > 1;
    const show = () => showTip(el, `${k.title} · ${a.label}`, x, many);
    const el = h(
      'div',
      {
        class: `fr-cell is-${x.state}${isNew ? ' is-new' : ''}`, tabindex: '0', role: 'img', 'aria-label': `${k.title}，${a.label}：${sentence(x, many)}`,
        'data-arm': a.label, 'data-fold': `record:${b.id}/${k.id}/${a.name}`,
        onpointerenter: show, onpointerleave: hideTip, onfocus: show, onblur: hideTip,
        onkeydown: (e) => {
          if (e.key === 'Escape') hideTip();
        },
      },
      x.valid && many ? h('span', { class: 'fr-mk is-n', text: `${x.right} / ${x.valid}` })
        : x.state === 'void' || x.state === 'unfinished' ? h('span', { class: 'fr-word', text: SAY[x.state] })
        : h('i', { class: 'fr-mk' }),
      x.cost ? h('span', { class: 'fr-cost' }, h('i', { style: { '--fr-w': `${Math.max(3, Math.round((x.cost / top) * 100))}%` } })) : null,
    );
    return el;
  }

  // ---------- 成绩单 ----------
  // 上次画的那一批每格是什么样：比上次多跑完的那格亮一下
  let last = { id: null, cells: new Map() };

  function tableEl(b, arms, rows) {
    const before = last.id === b.id ? last.cells : null;
    last = { id: b.id, cells: new Map() };
    // 窄的时候一行变成一张小卡，表格的样子没了，读屏还要认得出行和列，所以把身份都写上
    return h(
      'table',
      { class: 'fr-table', role: 'table', 'aria-label': '一行一件活，一列一种做法' },
      h('thead', { role: 'rowgroup' }, h(
        'tr',
        { role: 'row' },
        h('th', { role: 'columnheader', scope: 'col', text: '做过的活' }),
        arms.map((a) => h('th', { role: 'columnheader', scope: 'col', title: a.label, text: a.label })),
      )),
      h('tbody', { role: 'rowgroup' }, rows.map(({ k, cells }) => {
        const top = Math.max(...cells.map((x) => x.cost));
        return h(
          'tr',
          { role: 'row' },
          h('th', { role: 'rowheader', scope: 'row' }, h('span', { class: 'fr-case', title: k.title, text: k.title })),
          cells.map((x, i) => {
            const key = JSON.stringify([k.id, arms[i].name]);
            const now = x.reps.map((r) => r.state).join();
            last.cells.set(key, now);
            return h('td', { role: 'cell' }, cellEl(b, k, arms[i], x, top, !!before && !!x.ran && before.get(key) !== now));
          }),
        );
      })),
    );
  }

  // 花费差不到一成的，说差不多
  const near = (n) => n >= 0.9 && n <= 1.1;
  const times = (n) => Math.round(n * 10) / 10 || n;

  function armEl(b, a) {
    const valid = a.pass + a.fail;
    const vs = b.versus.find((v) => v.name === a.name);
    const than = a.name === SOLO ? (b.versus.length ? '拿它当标准' : '')
      : !vs || !valid ? ''
      : vs.costTimes === null ? '花费没法比'
      : near(vs.costTimes) ? '和单挑差不多' : `花费是单挑的 ${times(vs.costTimes)} 倍`;
    return h(
      'li',
      { class: 'fr-arm' },
      h('b', { class: 'fr-name', title: a.label, text: a.label }),
      valid
        ? h('p', { class: 'fr-big' }, h('span', { text: '做对' }), h('b', { text: String(a.pass) }), h('span', { class: 'fr-of', text: `/ ${valid}` }),
          a.voided ? h('small', { text: `${a.voided} ${b.repeats > 1 ? '遍' : '件'}不算` }) : null)
        : h('p', { class: 'fr-big' }, h('span', { class: 'fr-of', text: a.voided ? '都不算' : a.unfinished ? '没跑完' : '还没考到' })),
      valid ? h('p', { class: 'fr-avg', text: a.freshPerCell ? `平均一件 ${tokenText(a.freshPerCell)}` : '没有用量记录' }) : null,
      than ? h('p', { class: 'fr-than', text: than }) : null,
    );
  }

  // 每种做法跟单挑比，一句话，后面接后台给的那句结论，只把里面的做法名换成给人看的，和卡片、表头一个叫法
  function versusEl(b, arms) {
    const rows = arms.map((a) => [a.label, b.versus.find((v) => v.name === a.name)]).filter(([, v]) => v);
    if (!rows.length) return null;
    return h('div', { class: 'fr-say' }, rows.map(([label, v]) => h(
      'p',
      {},
      '跟单挑比，',
      h('b', { text: label }),
      !(v.better + v.worse + v.same) ? '还没有能比的活。' : [
        `多做对 ${v.better} 件、少做对 ${v.worse} 件`,
        v.skipped ? `，有 ${v.skipped} 件没法比` : '',
        v.costTimes === null ? '，花费没法比' : near(v.costTimes) ? '，花费差不多' : `，花费是 ${times(v.costTimes)} 倍`,
        '。',
      ].join(''),
      h('b', { text: `${v.verdict.replace(v.name, () => label)}。` }),
    )));
  }

  function stateEl(b) {
    const at = `${b.cells.done} / ${b.cells.total}`;
    if (b.state === 'running') return h('span', { class: 'st-chip st-doing' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), h('span', { text: `考到 ${at}` }));
    return b.state === 'partial' ? h('span', { class: 'st-chip st-todo', text: `停在 ${at}，接着跑就行` }) : null;
  }

  // 只说这张图里真有的
  function legendEl(rows) {
    const cells = rows.flatMap((r) => r.cells);
    const has = (state) => cells.some((x) => x.reps.some((r) => r.state === state));
    const told = [
      cells.some((x) => x.cost) && '横杠越长，花得越多',
      cells.some((x) => x.state === 'todo') && '虚线圈是还没跑到的',
      has('void') && '「不算」是作废的，不计对错',
    ].filter(Boolean);
    return told.length ? h('p', { class: 'fm-note fr-legend' }, told.map((text) => h('span', { text }))) : null;
  }

  function sheetEl(b, tabs) {
    // 单挑总在第一个，卡和表格的列一个顺序
    const arms = [...b.arms].sort((x, y) => (y.name === SOLO) - (x.name === SOLO));
    const rows = b.cases.map((k) => ({ k, cells: arms.map((a) => sumUp(k.cells[a.name] || [])) }));
    const day = dayText(b.created);
    const bar = [stateEl(b), tabsEl(b, tabs)];
    return h(
      'div',
      { class: 'fr', role: 'group', 'aria-label': '成绩单' },
      h(
        'div',
        { class: 'fr-head' },
        h('p', { class: 'fr-lead', text: '拿你做过的活，让几种做法各重做一遍，用当年的测试判对错。' }),
        h('p', { class: 'fr-meta' }, b.project ? h('b', { title: b.project, text: b.project }) : null, day ? h('span', { text: day }) : null),
      ),
      bar.some(Boolean) ? h('div', { class: 'fr-bar' }, bar) : null,
      h('ul', { class: 'fr-arms', 'aria-label': '每种做法的成绩' }, arms.map((a) => armEl(b, a))),
      tableEl(b, arms, rows),
      legendEl(rows),
      versusEl(b, arms),
    );
  }

  // usual 是平时走完的局那几行
  function draw(usual) {
    hideTip();
    const { read, failed, tabs, batch } = view();
    const note = (text) => h('p', { class: 'fm-note' }, h('span', { text }));
    if (!batch) return [...usual, failed ? note('成绩没读到。') : read ? note('还没拿旧活考过。') : null];
    return [
      failed ? note('成绩没读到，下面是上次的。') : null,
      sheetEl(batch, tabs),
      h('h3', { class: 'fr-usual', text: '平时走完的局' }),
      ...usual,
    ];
  }

  window.formationRecord = { load, view, draw };
})();
