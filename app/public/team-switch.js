'use strict';
// 职位一键换人：页顶三家工具开关、团队方案菜单、职位卡底部直接换人弹层。
(() => {
  const ENGINES = engineOrder;
  const SHORT_MODE_LABEL = {
    self: '项目经理兼任',
    consult: '后台顾问（只读）',
    write: '写代码',
    review: '审查',
    read: '调研、核查',
    plan: '独立出方案',
    copy: '文案和交互',
    ask: '咨询',
  };

  function friendlyErr(err) {
    const status = err?.status;
    const msg = String(err?.message || '').trim();
    if (!msg || /^请求失败（\d+）$/.test(msg) || !/[\u4e00-\u9fff]/.test(msg)) {
      return status >= 500 ? '后台暂时出错，请稍后重试' : '连不上后台，请确认 Yggdrasil 正在运行后重试';
    }
    return msg;
  }

  // 由 roles.js 通过 init() 注入，避免复制模型列表、思考强度与说明逻辑
  let H = {
    loadCatalog: () => Promise.resolve(null),
    hasCatalog: () => false,
    engineModels: () => [],
    firstModel: (list) => list.find((m) => m.latest) || list[0] || null,
    modelOptions: (list) => list.map((m) => h('option', { value: m.id, text: gptModelName(m.id) || (m.label && m.label !== m.id ? m.label : prettyModel(m.id)) })),
    followInfo: ({ same, pinned }) => ({ kind: 'none', pinned: same ? !!pinned : false }),
    followText: () => '',
    modelUnused: () => false,
    hasEffort: () => false,
    effortList: () => [],
    defaultEffort: () => '',
    MODE_LABEL: SHORT_MODE_LABEL,
    roleImpactNote: () => '',
    invalidate: () => {},
  };

  const pop = h('aside', { id: 'teamSwitchPop', class: 'ts-pop', role: 'dialog', tabindex: '-1', hidden: true });
  document.body.append(pop);

  const P = {
    kind: null, // 'off' | 'on' | 'plans' | 'role'
    key: null,
    anchor: null,
    anchorSel: null,
    placement: 'below', // 'below' | 'above'
    align: 'left', // 'left' | 'right'
    seq: 0,
  };

  const pad2 = (n) => String(n).padStart(2, '0');
  function mmdd(t) {
    if (!t) return '';
    const d = new Date(t);
    if (Number.isNaN(d.getTime())) return '';
    return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function isEngineOff(engine) {
    return !!S.enginesOff?.[engine] || S.pauses?.[engine]?.window === 'off';
  }

  // 停用着的写什么：它说账号被停用了的照实写
  const isSuspended = (engine) => S.enginesOff?.[engine]?.why === 'suspended';
  const offWord = (engine) => (isSuspended(engine) ? '账号被停用' : neverOn(engine) ? '没打开' : '已停用');

  function quotaPauseOf(engine) {
    if (isEngineOff(engine)) return null;
    const p = S.pauses?.[engine];
    if (!p?.paused) return null;
    return p.window === '5h' || p.window === '7d' ? p : null;
  }

  // 带操作按钮的提示条（6 秒后自动消失，样式沿用 .toast.wide / .toast-act）
  function actionToast(text, label, onAct, ms = 6000) {
    let done = false;
    const btn = h('button', {
      class: 'toast-act',
      type: 'button',
      text: label,
      onclick: async () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        el.remove();
        await onAct();
      },
    });
    const el = h('div', { class: 'toast wide' }, h('span', { text }), btn);
    $('toasts').append(el);
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      el.remove();
    }, ms);
  }

  function applyState(res) {
    if (!res || typeof res !== 'object') return;
    if (Array.isArray(res.roles)) S.roles = res.roles;
    if (res.version != null) S.rolesVersion = res.version;
    if (res.enginesOff !== undefined) {
      S.enginesOff = res.enginesOff || {};
      S.pauses = S.pauses || {};
      for (const eng of ENGINES) {
        if (S.enginesOff[eng]) {
          S.pauses[eng] = { paused: true, window: 'off', pct: null, resetAt: null, needsUser: false };
        } else if (S.pauses[eng]?.window === 'off') {
          S.pauses[eng] = { paused: false, window: null, pct: null, resetAt: null, needsUser: false };
        }
      }
    }
    if (Array.isArray(res.teamPlans)) S.teamPlans = res.teamPlans;
    if (res.pauses !== undefined) S.pauses = res.pauses;
    H.invalidate();
    if (page === 'roles') views.roles?.render?.();
    if (typeof renderHud === 'function') renderHud();
  }

  // ---------- 弹层定位与关闭（照 member.js） ----------
  function getAnchor() {
    if (P.anchor?.isConnected) return P.anchor;
    if (P.anchorSel) {
      const found = document.querySelector(P.anchorSel);
      if (found) return (P.anchor = found);
    }
    return null;
  }

  function markAnchor(active) {
    const a = getAnchor();
    if (!a) return;
    a.classList.toggle('on', active);
    if (a.hasAttribute('aria-expanded')) a.setAttribute('aria-expanded', String(active));
  }

  function position() {
    if (!P.kind) return;
    if (page !== 'roles' && page !== 'overview' && !P.anywhere) return close(); // 总览的树上也能换人、停用
    const anchor = getAnchor();
    if (!anchor?.getClientRects().length) return close();
    const r = anchor.getBoundingClientRect();
    // 卡片弹层锚在滚动区里：滚动出可视区就自动收起
    if (P.kind === 'role') {
      const sc = anchor.closest('.roles-scroll');
      if (sc) {
        const sr = sc.getBoundingClientRect();
        if (r.bottom < sr.top || r.top > sr.bottom) return close();
      }
    }
    const pad = 8;
    const gap = 6;
    const pw = pop.offsetWidth;
    const ph = pop.offsetHeight;
    let left = P.align === 'right' ? r.right - pw : r.left;
    left = Math.max(pad, Math.min(left, innerWidth - pw - pad));
    let top;
    if (P.placement === 'above') {
      top = r.top - ph - gap;
      if (top < pad && innerHeight - r.bottom > r.top) top = r.bottom + gap;
    } else {
      top = r.bottom + gap;
      if (top + ph > innerHeight - pad && r.top > innerHeight - r.bottom) top = r.top - ph - gap;
    }
    top = Math.max(pad, Math.min(top, innerHeight - ph - pad));
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  function close() {
    if (!P.kind) return;
    const anchor = getAnchor();
    const refocus = pop.contains(document.activeElement);
    markAnchor(false);
    P.kind = null;
    P.key = null;
    P.anchor = null;
    P.anchorSel = null;
    P.seq++;
    pop.hidden = true;
    pop.className = 'ts-pop';
    fill(pop);
    if (refocus) anchor?.focus({ preventScroll: true });
  }

  function openPop({ kind, key, anchor, anchorSel, placement = 'below', align = 'left', anywhere = false, cls = '', label = '' }) {
    if (P.key === key) {
      close();
      return null;
    }
    close();
    const seq = ++P.seq;
    P.kind = kind;
    P.key = key;
    P.anchor = anchor;
    P.anchorSel = anchorSel;
    P.placement = placement;
    P.align = align;
    P.anywhere = anywhere;
    pop.className = 'ts-pop' + (cls ? ' ' + cls : '');
    if (label) pop.setAttribute('aria-label', label);
    else pop.removeAttribute('aria-label');
    pop.hidden = false;
    markAnchor(true);
    return seq;
  }

  function syncAnchor() {
    if (!P.kind) return;
    const a = getAnchor();
    if (!a) return close();
    markAnchor(true);
    position();
  }

  document.addEventListener('click', (e) => {
    if (!P.kind) return;
    const anchor = getAnchor();
    if (!pop.contains(e.target) && !(anchor && anchor.contains(e.target))) close();
  }, true);

  document.addEventListener('keydown', (e) => {
    if (!P.kind || e.key !== 'Escape') return;
    if (document.querySelector('dialog[open]')) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  }, true);

  window.addEventListener('resize', position);
  const popResize = new ResizeObserver(position);
  popResize.observe(pop);
  // 监听职位页滚动，保持卡片弹层紧跟锚点
  $('rolesView')?.querySelector('.roles-scroll')?.addEventListener('scroll', position, { passive: true });

  // ---------- 通用小块 ----------
  function popHead(title, role) {
    return h(
      'header',
      { class: 'ts-pop-head' },
      role ? h('h3', { class: 'ts-eng-main' }, avatar(role), title) : h('h3', { text: title }),
      h('button', { class: 'icon-btn ts-close', type: 'button', 'aria-label': '关闭', title: '关闭', text: '×', onclick: close }),
    );
  }

  function fmtAssign(a, showMode = false) {
    if (!a) return '';
    const eng = ENGINE_NAME[a.engine] || a.engine || '';
    const mod = prettyModel(a.model);
    const eff = a.effort ? `（${effortText(a.effort)}）` : '';
    const mode = showMode && a.mode ? ` · ${SHORT_MODE_LABEL[a.mode] || a.mode}` : '';
    return mod ? `${eng} · ${mod}${eff}${mode}` : `${eng}${mode}`;
  }

  function changeRow(item) {
    const name = item.name || roleById(item.id)?.name || item.id || '';
    const diffMode = !!(item.from?.mode && item.to?.mode && item.from.mode !== item.to.mode);
    return h(
      'li',
      { class: 'ts-ch-row' },
      h('span', { class: 'ts-ch-name', text: name }),
      h(
        'span',
        { class: 'ts-ch-move' },
        h('span', { class: 'ts-ch-from', text: fmtAssign(item.from, diffMode) }),
        h('span', { class: 'ts-arrow', 'aria-hidden': 'true', text: '→' }),
        h('span', { class: 'ts-ch-to', text: fmtAssign(item.to, diffMode) }),
      ),
    );
  }

  function skippedRow(item) {
    const name = item.name || roleById(item.id)?.name || item.id || '';
    return h(
      'li',
      { class: 'ts-skip-row' },
      h('span', { class: 'ts-ch-name', text: name }),
      h('span', { class: 'ts-skip-why', text: item.why || '未变动' }),
    );
  }

  // ---------- 1. 职位页顶上的工具开关条 ----------
  function renderBar(box) {
    if (!box) return;
    const roles = S.roles || [];
    const onCount = ENGINES.filter((e) => !isEngineOff(e)).length;
    const caps = ENGINES.map((eng) => {
      const off = isEngineOff(eng);
      const offRec = S.enginesOff?.[eng];
      const count = roles.filter((r) => r.engine === eng).length;
      const qPause = quotaPauseOf(eng);
      const since = mmdd(offRec?.at);
      // 没装、没登录：不写「开着」，说怎么接上。自动停用的不给「启用」，接上了会自己启用；
      // 你停用的、账号被停用的不会自己启用，「启用」一直给
      const setupInfo = window.onboarding?.engineStatus?.(eng) || null;
      const setupKey = 'setup:' + eng;
      const stat = setupInfo ? (off ? '' : `${count} 个职位`) : off ? (since ? `${offWord(eng)} · ${since} 起` : offWord(eng)) : `开着 · ${count} 个职位`;
      const lastOne = !off && onCount <= 1;
      const actKey = (off ? 'on:' : 'off:') + eng;
      const btn = h('button', {
        class: 'btn small ts-act' + (P.key === actKey ? ' on' : ''),
        type: 'button',
        'data-ts-act': actKey,
        'aria-haspopup': 'dialog',
        'aria-expanded': String(P.key === actKey),
        disabled: lastOne,
        title: lastOne ? '至少要留一家工具开着' : isSuspended(eng) ? '申诉通过了再启用' : '',
        text: !off ? '停用' : neverOn(eng) ? '打开' : '启用',
        onclick: (e) => {
          if (lastOne) return;
          if (off) openEnablePop(eng, e.currentTarget);
          else openDisablePop(eng, e.currentTarget);
        },
      });
      const qTip = qPause
        ? qPause.window === '7d'
          ? `7 天额度已用 ${qPause.pct}%，已暂停派活`
          : `5 小时额度已用 ${qPause.pct}%，已暂停派活`
        : '';
      return h(
        'div',
        { class: 'ts-cap' + (off ? ' off' : ''), 'data-engine': eng },
        h('span', { class: 'ts-dot', style: off ? null : { '--eng': ENGINE_COLOR[eng] } }),
        h('span', { class: 'ts-name', text: ENGINE_NAME[eng] }),
        stat ? h('span', { class: 'ts-stat', text: stat }) : null,
        qPause ? h('span', { class: 'ts-qpause', text: '额度暂停', title: qTip }) : null,
        setupInfo ? h('span', { class: `ob-eng-tag is-${setupInfo.state}`, text: setupInfo.label }) : null,
        setupInfo
          ? h('button', {
              class: 'link ob-eng-how' + (P.key === setupKey ? ' on' : ''),
              type: 'button',
              'data-ts-act': setupKey,
              'aria-haspopup': 'dialog',
              'aria-expanded': String(P.key === setupKey),
              text: '怎么接上',
              onclick: (e) => openSetupPop(eng, e.currentTarget),
            })
          : null,
        setupInfo && (offRec?.auto || neverOn(eng)) ? null : btn,
      );
    });
    const plansN = (S.teamPlans || []).length;
    const plansBtn = h(
      'button',
      {
        class: 'btn small ts-plans-btn' + (P.key === 'plans' ? ' on' : ''),
        type: 'button',
        'data-ts-act': 'plans',
        'aria-haspopup': 'dialog',
        'aria-expanded': String(P.key === 'plans'),
        onclick: (e) => openPlansPop(e.currentTarget),
      },
      '团队方案',
      plansN ? h('span', { class: 'ts-plans-n', text: String(plansN) }) : null,
    );
    fill(box, h('div', { class: 'ts-engines' }, caps), plansBtn);
  }

  // side：从右侧额度面板点开的，不在团队页也能用
  function openSetupPop(engine, anchor, { side = false } = {}) {
    const key = (side ? 'side-setup:' : 'setup:') + engine;
    const engName = ENGINE_NAME[engine] || engine;
    const seq = openPop({
      kind: 'setup',
      key,
      anchor,
      anchorSel: side ? `.engine[data-engine="${CSS.escape(engine)}"] .epause-setup` : `#teamSwitchBar [data-ts-act="${CSS.escape(key)}"]`,
      placement: 'below',
      align: side ? 'right' : 'left',
      anywhere: side,
      cls: 'ts-pop-setup',
      label: `接上 ${engName}`,
    });
    if (seq === null) return;
    const draw = () => {
      if (seq !== P.seq) return;
      const body = window.onboarding?.renderEngineFixContent?.(engine, {
        onUpdated: draw,
        onReady: () => {
          if (seq === P.seq) close();
        },
        onClose: close,
      });
      fill(pop, popHead(`接上 ${engName}`), body);
      position();
    };
    draw();
    pop.focus({ preventScroll: true });
  }

  async function openDisablePop(engine, anchor) {
    const key = 'off:' + engine;
    const engName = ENGINE_NAME[engine] || engine;
    const seq = openPop({
      kind: 'off',
      key,
      anchor,
      anchorSel: `:is(#teamSwitchBar, .yg-panel) [data-ts-act="${CSS.escape(key)}"]`,
      placement: 'below',
      align: 'left',
      cls: 'ts-pop-wide',
      label: `停用 ${engName}`,
    });
    if (seq === null) return;
    fill(pop, popHead(`停用 ${engName}`), h('div', { class: 'ts-loading' }, h('span', { class: 'spin' }), '正在查看会影响哪些职位…'));
    position();
    pop.focus({ preventScroll: true });

    let preview;
    try {
      preview = await api('/api/engines/off', { method: 'POST', body: { engine, dryRun: true } });
    } catch (e) {
      if (seq !== P.seq) return;
      fill(
        pop,
        popHead(`停用 ${engName}`),
        h('p', { class: 'ts-err', text: friendlyErr(e) }),
        h('div', { class: 'ts-acts' }, h('button', { class: 'btn small', type: 'button', text: '关闭', onclick: close })),
      );
      position();
      return;
    }
    if (seq !== P.seq) return;

    const changed = Array.isArray(preview.changed) ? preview.changed : [];
    const okBtn = h('button', {
      class: 'btn small primary',
      type: 'button',
      text: changed.length ? '停用并换人' : '停用',
      onclick: async () => {
        okBtn.disabled = cancelBtn.disabled = true;
        try {
          const res = await api('/api/engines/off', { method: 'POST', body: { engine } });
          const n = (res.changed || changed).length;
          applyState(res);
          close();
          toast(n ? `${engName} 已停用，换了 ${n} 个职位` : `${engName} 已停用`);
          refresh();
        } catch (e) {
          toast(friendlyErr(e), true);
          okBtn.disabled = cancelBtn.disabled = false;
        }
      },
    });
    const cancelBtn = h('button', { class: 'btn small', type: 'button', text: '取消', onclick: close });
    fill(
      pop,
      popHead(`停用 ${engName}`),
      changed.length
        ? [
            h('div', { class: 'ts-sec-h', text: `会换的职位（${changed.length}）` }),
            h('ul', { class: 'ts-changes' }, changed.map(changeRow)),
          ]
        : h('p', { class: 'ts-note', text: `没有职位在用 ${engName}，停用后派活、接力、顶班都不会再找它` }),
      h('div', { class: 'ts-acts' }, cancelBtn, okBtn),
    );
    position();
  }

  // 头一回打开（DeepSeek Harness）：没有职位要换回，先把花谁的钱说清楚
  function firstOn(engine, seq) {
    const name = ENGINE_NAME[engine];
    const no = h('button', { class: 'btn small', type: 'button', text: '先不用', onclick: close });
    const yes = h('button', { class: 'btn small primary', type: 'button', text: '打开' });
    yes.onclick = async () => {
      no.disabled = yes.disabled = true;
      try {
        applyState(await api('/api/engines/on', { method: 'POST', body: { engine, restore: false } }));
        close();
        toast(`${name} 打开了，在职位卡上就能换给它`);
        refresh();
      } catch (e) {
        if (seq === P.seq) no.disabled = yes.disabled = false;
        toast(friendlyErr(e), true);
      }
    };
    fill(
      pop,
      popHead(`打开 ${name}`),
      h('p', { class: 'ts-note', text: '它是 DeepSeek 自己出的写代码工具，用多少算多少，花的是你自己的 DeepSeek 额度。' }),
      h('p', { class: 'ts-note', text: '打开以后谁也不会被换掉。想用它，就把某个职位换给它，或者派活时点名。' }),
      h('div', { class: 'ts-acts' }, no, yes),
    );
    position();
    pop.focus({ preventScroll: true });
  }

  async function openEnablePop(engine, anchor) {
    const key = 'on:' + engine;
    const engName = ENGINE_NAME[engine] || engine;
    const seq = openPop({
      kind: 'on',
      key,
      anchor,
      anchorSel: `:is(#teamSwitchBar, .yg-panel) [data-ts-act="${CSS.escape(key)}"]`,
      placement: 'below',
      align: 'left',
      cls: 'ts-pop-wide',
      label: `${neverOn(engine) ? '打开' : '启用'} ${engName}`,
    });
    if (seq === null) return;
    if (neverOn(engine)) return firstOn(engine, seq);
    fill(pop, popHead(`启用 ${engName}`), h('div', { class: 'ts-loading' }, h('span', { class: 'spin' }), '正在查看可换回的职位…'));
    position();
    pop.focus({ preventScroll: true });

    let preview;
    try {
      preview = await api('/api/engines/on', { method: 'POST', body: { engine, restore: true, dryRun: true } });
    } catch (e) {
      if (seq !== P.seq) return;
      fill(
        pop,
        popHead(`启用 ${engName}`),
        h('p', { class: 'ts-err', text: friendlyErr(e) }),
        h('div', { class: 'ts-acts' }, h('button', { class: 'btn small', type: 'button', text: '关闭', onclick: close })),
      );
      position();
      return;
    }
    if (seq !== P.seq) return;

    const restored = Array.isArray(preview.restored) ? preview.restored : [];
    const skipped = Array.isArray(preview.skipped) ? preview.skipped : [];
    const btns = [];
    const run = async (restore) => {
      for (const b of btns) b.disabled = true;
      try {
        const res = await api('/api/engines/on', { method: 'POST', body: { engine, restore } });
        const n = (res.restored || []).length;
        applyState(res);
        close();
        toast(restore && n ? `${engName} 已启用，换回了 ${n} 个职位` : `${engName} 已启用`);
        refresh();
      } catch (e) {
        toast(friendlyErr(e), true);
        for (const b of btns) b.disabled = false;
      }
    };
    const cancelBtn = h('button', { class: 'btn small', type: 'button', text: '取消', onclick: close });
    const onlyBtn = h('button', { class: 'btn small' + (restored.length ? '' : ' primary'), type: 'button', text: '只启用', onclick: () => run(false) });
    const restoreBtn = restored.length
      ? h('button', { class: 'btn small primary', type: 'button', text: '启用并换回', onclick: () => run(true) })
      : null;
    btns.push(cancelBtn, onlyBtn);
    if (restoreBtn) btns.push(restoreBtn);

    fill(
      pop,
      popHead(`启用 ${engName}`),
      isSuspended(engine) ? h('p', { class: 'ts-note', text: `${engName} 说你的账号被停用了。申诉通过了再启用，不然派给它的活还是会失败。` }) : null,
      restored.length
        ? [h('div', { class: 'ts-sec-h', text: `会换回的（${restored.length}）` }), h('ul', { class: 'ts-changes' }, restored.map(changeRow))]
        : null,
      skipped.length
        ? [h('div', { class: 'ts-sec-h', text: `不会换回的（${skipped.length}）` }), h('ul', { class: 'ts-skipped' }, skipped.map(skippedRow))]
        : null,
      !restored.length && !skipped.length
        ? h('p', { class: 'ts-note', text: engine === 'deepseek' ? '启用后又能把职位换给它，或者派活时点名。它花的是你自己的 DeepSeek 额度，不会自己顶上来。' : `启用后派活、接力、顶班会重新使用 ${engName}，没有需要换回的职位。` })
        : null,
      h('div', { class: 'ts-acts' }, cancelBtn, onlyBtn, restoreBtn),
    );
    position();
  }

  // ---------- 2. 团队方案菜单 ----------
  function planTooltip(plan) {
    const assign = plan?.assign;
    if (!assign || typeof assign !== 'object') return plan?.name || '';
    const roleMap = new Map((S.roles || []).map((r, i) => [r.id, { r, i }]));
    const entries = Object.entries(assign).sort(([a], [b]) => {
      const ia = roleMap.has(a) ? roleMap.get(a).i : 9999;
      const ib = roleMap.has(b) ? roleMap.get(b).i : 9999;
      return ia - ib;
    });
    if (!entries.length) return plan?.name || '';
    const head = entries.slice(0, 8).map(([id, a]) => {
      const nm = roleMap.get(id)?.r?.name || id;
      const eng = ENGINE_NAME[a.engine] || a.engine || '';
      const mod = prettyModel(a.model);
      return `${nm}：${mod ? `${eng} · ${mod}` : eng}`;
    });
    return entries.length > 8 ? `${head.join('；')} 等 ${entries.length} 个` : head.join('；');
  }

  function openPlansPop(anchor) {
    const seq = openPop({
      kind: 'plans',
      key: 'plans',
      anchor,
      anchorSel: '#teamSwitchBar [data-ts-act="plans"]',
      placement: 'below',
      align: 'right',
      cls: 'ts-pop-plans',
      label: '团队方案',
    });
    if (seq === null) return;

    const st = { saving: false, draft: '', saveErr: '', saveBusy: false, confirmDelId: null, delBusyId: null };

    function renderList() {
      if (seq !== P.seq) return;
      const plans = S.teamPlans || [];
      const listEl = plans.length
        ? h(
            'ul',
            { class: 'ts-plan-list' },
            plans.map((p) => {
              const confirming = st.confirmDelId === p.id;
              const deleting = st.delBusyId === p.id;
              return h(
                'li',
                { class: 'ts-plan-row', title: planTooltip(p) },
                h(
                  'div',
                  { class: 'ts-plan-info' },
                  h(
                    'div',
                    { class: 'ts-plan-head' },
                    h('span', { class: 'ts-plan-name', text: p.name }),
                    p.auto != null ? h('span', { class: 'ts-auto-tag', text: '自动存的' }) : null,
                  ),
                  h('span', { class: 'ts-plan-time', text: ago(p.at) }),
                ),
                h(
                  'div',
                  { class: 'ts-plan-acts' },
                  h('button', {
                    class: 'btn small',
                    type: 'button',
                    text: '套用',
                    disabled: deleting,
                    onclick: () => previewApplyPlan(p),
                  }),
                  h('button', {
                    class: 'btn small danger' + (confirming ? ' ts-del-confirm' : ''),
                    type: 'button',
                    text: confirming ? '确认删除' : '删除',
                    title: confirming ? '删除后无法恢复' : null,
                    disabled: deleting,
                    onclick: async () => {
                      if (!confirming) {
                        st.confirmDelId = p.id;
                        renderList();
                        return;
                      }
                      st.delBusyId = p.id;
                      renderList();
                      try {
                        const res = await api('/api/team-plans/delete', { method: 'POST', body: { id: p.id } });
                        st.confirmDelId = null;
                        st.delBusyId = null;
                        applyState(res);
                        toast(`已删除方案「${p.name}」`);
                        if (seq === P.seq) renderList();
                        refresh();
                      } catch (e) {
                        st.delBusyId = null;
                        toast(friendlyErr(e), true);
                        if (seq === P.seq) renderList();
                      }
                    },
                  }),
                ),
              );
            }),
          )
        : h('p', { class: 'ts-empty', text: '还没有方案。把现在的安排存下来，以后一键换回来。' });

      let foot;
      if (!st.saving) {
        foot = h(
          'div',
          { class: 'ts-plan-foot' },
          h('button', {
            class: 'ts-save-trigger',
            type: 'button',
            text: '存为新方案…',
            onclick: () => {
              st.saving = true;
              st.confirmDelId = null;
              st.saveErr = '';
              renderList();
              pop.querySelector('.ts-save-input')?.focus();
            },
          }),
        );
      } else {
        const input = h('input', {
          class: 'ts-save-input',
          type: 'text',
          maxlength: '20',
          placeholder: '方案名字（1～20 字）',
          autocomplete: 'off',
          value: st.draft,
          disabled: st.saveBusy,
          oninput: () => {
            st.draft = input.value;
            if (st.saveErr) {
              st.saveErr = '';
              errEl.textContent = '';
              errEl.hidden = true;
            }
          },
        });
        const errEl = h('p', { class: 'ts-err', text: st.saveErr, hidden: !st.saveErr });
        const submitBtn = h('button', { class: 'btn small primary', type: 'submit', text: '保存', disabled: st.saveBusy });
        const form = h(
          'form',
          {
            class: 'ts-save-form',
            onsubmit: async (e) => {
              e.preventDefault();
              if (st.saveBusy) return;
              const nm = input.value.trim();
              const len = Array.from(nm).length;
              if (len < 1 || len > 20) {
                st.saveErr = len < 1 ? '请填写方案名字（1～20 字）' : '方案名字最多 20 个字';
                errEl.textContent = st.saveErr;
                errEl.hidden = false;
                input.focus();
                return;
              }
              st.saveBusy = true;
              input.disabled = submitBtn.disabled = true;
              try {
                const res = await api('/api/team-plans', { method: 'POST', body: { name: nm } });
                st.saving = false;
                st.draft = '';
                st.saveErr = '';
                st.saveBusy = false;
                applyState(res);
                toast(`已保存方案「${nm}」`);
                if (seq === P.seq) renderList();
                refresh();
              } catch (err) {
                st.saveBusy = false;
                st.saveErr = friendlyErr(err);
                if (seq === P.seq) renderList();
                toast(st.saveErr, true);
              }
            },
          },
          input,
          submitBtn,
        );
        foot = h('div', { class: 'ts-plan-foot' }, form, errEl);
      }

      fill(pop, popHead('团队方案'), listEl, foot);
      position();
    }

    async function previewApplyPlan(plan) {
      const mySeq = ++P.seq;
      pop.className = 'ts-pop ts-pop-wide';
      fill(pop, popHead(`套用「${plan.name}」`), h('div', { class: 'ts-loading' }, h('span', { class: 'spin' }), '正在查看会换哪些职位…'));
      position();

      let preview;
      try {
        preview = await api('/api/team-plans/apply', { method: 'POST', body: { id: plan.id, dryRun: true } });
      } catch (e) {
        if (mySeq !== P.seq) return;
        fill(
          pop,
          popHead(`套用「${plan.name}」`),
          h('p', { class: 'ts-err', text: friendlyErr(e) }),
          h('div', { class: 'ts-acts' }, h('button', { class: 'btn small', type: 'button', text: '关闭', onclick: close })),
        );
        position();
        return;
      }
      if (mySeq !== P.seq) return;

      const changed = Array.isArray(preview.changed) ? preview.changed : [];
      const skipped = Array.isArray(preview.skipped) ? preview.skipped : [];
      const cancelBtn = h('button', { class: 'btn small', type: 'button', text: changed.length ? '取消' : '关闭', onclick: close });
      const okBtn = changed.length
        ? h('button', {
            class: 'btn small primary',
            type: 'button',
            text: '确认套用',
            onclick: async () => {
              okBtn.disabled = cancelBtn.disabled = true;
              try {
                const res = await api('/api/team-plans/apply', { method: 'POST', body: { id: plan.id } });
                const n = Array.isArray(res.changed) ? res.changed.length : 0;
                applyState(res);
                close();
                if (!n) {
                  toast('没有职位要换');
                } else {
                  const msg = `已套用「${plan.name}」，换了 ${n} 个职位`;
                  if (res.backup?.id) {
                    const backupId = res.backup.id;
                    actionToast(
                      msg,
                      '撤回',
                      async () => {
                        try {
                          const u = await api('/api/team-plans/apply', { method: 'POST', body: { id: backupId } });
                          applyState(u);
                          toast('已撤回，恢复了之前的安排');
                          refresh();
                        } catch (err) {
                          toast(friendlyErr(err), true);
                        }
                      },
                      6000,
                    );
                  } else {
                    toast(msg);
                  }
                }
                refresh();
              } catch (e) {
                toast(friendlyErr(e), true);
                okBtn.disabled = cancelBtn.disabled = false;
              }
            },
          })
        : null;

      fill(
        pop,
        popHead(`套用「${plan.name}」`),
        changed.length
          ? [h('div', { class: 'ts-sec-h', text: `会换的（${changed.length}）` }), h('ul', { class: 'ts-changes' }, changed.map(changeRow))]
          : null,
        skipped.length
          ? [h('div', { class: 'ts-sec-h', text: `跳过的（${skipped.length}）` }), h('ul', { class: 'ts-skipped' }, skipped.map(skippedRow))]
          : null,
        !changed.length
          ? h('p', { class: 'ts-note', text: skipped.length ? '没有可以应用的改动。' : '现在每个职位的安排和这套方案一样，没有需要改动的。' })
          : null,
        h('div', { class: 'ts-acts' }, cancelBtn, okBtn),
      );
      position();
    }

    renderList();
    pop.focus({ preventScroll: true });
  }

  // ---------- 3. 卡片上直接换人 ----------
  function modesFor(engine) {
    const pmEng = typeof mainEngine === 'function' ? mainEngine() : (S.main?.engine || 'claude');
    const m = S.engines?.[engine]?.modes;
    if (Array.isArray(m) && m.length) return engine === pmEng ? m : m.filter((x) => x !== 'self');
    return engine === pmEng
      ? ['self', 'write', 'review', 'read', 'plan', 'copy', 'ask', 'consult']
      : ['write', 'review', 'read', 'plan', 'copy', 'ask', 'consult'];
  }

  // want.engine：一打开就选好这一家（总览上把枝拖到那条根上）
  function openRolePop(role, anchor, want = {}) {
    if (!role || role.main) return;
    const key = 'role:' + role.id;
    const seq = openPop({
      kind: 'role',
      key,
      anchor,
      anchorSel: `#badgeGrid [data-role-foot="${CSS.escape(role.id)}"], .yg-panel [data-ts-role="${CSS.escape(role.id)}"]`,
      placement: 'above',
      align: 'left',
      cls: 'ts-pop-role',
      label: `更换「${role.name}」的工具或模型`,
    });
    if (seq === null) return;

    const snapVersion = S.rolesVersion;
    const origEngine = role.engine;
    const origMode = role.mode;
    const origModel = role.model || '';
    const origEffort = role.effort || '';
    // 职位现在是不是固定用这一款（pinned）。没有这个字段 = 出了新款自动换上
    const origPinned = !!role.pinned;

    const st = {
      engine: origEngine,
      model: origModel,
      effort: origEffort,
      mode: origMode,
      follow: null, // 用户自己动过「出了新款自动换上」的话，是他勾的结果（true / false）；没动过是 null，照规则摆
      picked: false, // 动过模型下拉框没有
      forceNeedMode: false,
      serverModes: null,
      err: '',
      submitting: false,
    };

    const needMode = () => !modesFor(st.engine).includes(origMode) || st.forceNeedMode;
    const effectiveMode = () => (needMode() ? st.mode : origMode);
    // 用不到职位上模型的兼任职位（模型在项目经理那边切换）：和职位弹窗一样，不给选模型，提交时型号和 pinned 都照原来的。
    // 切到别家、或者要另选工作方式（这里选不了「项目经理兼任」）时就用得到模型了，照常显示下拉框
    const modelUnused = () => H.modelUnused(st.engine, effectiveMode(), role.id, role.main);
    // 「出了新款自动换上」那一行怎么显示、提交时 pinned 带什么（规则和职位弹窗共用 roles.js 的 followInfo）
    const followNow = () => {
      if (modelUnused()) return { kind: 'none', pinned: origPinned };
      const orig = st.engine === origEngine && st.model === origModel;
      return H.followInfo({
        engine: st.engine,
        model: st.model,
        same: !st.picked && orig,
        orig,
        pinned: origPinned,
        follow: st.follow === null ? undefined : st.follow,
      });
    };

    function selectEngine(next) {
      if (next === st.engine) return;
      st.engine = next;
      st.forceNeedMode = false;
      st.serverModes = null;
      st.err = '';
      // 换了一家：落在那家最新款里的第一款上；换回原来那家时恢复职位上的型号
      const first = H.firstModel(H.engineModels(st.engine))?.id || '';
      if (st.engine === origEngine) st.model = origModel || first;
      else st.model = first;
      st.mode = modesFor(st.engine).includes(origMode) ? origMode : modesFor(st.engine).includes(st.mode) ? st.mode : '';
      const pmEng = typeof mainEngine === 'function' ? mainEngine() : (S.main?.engine || 'claude');
      const em = effectiveMode() || (st.engine === pmEng ? origMode : 'write');
      st.effort = H.hasEffort(st.engine, em) ? H.defaultEffort(st.engine, st.model, st.effort, st.engine === origEngine ? origEffort : '') : '';
      draw();
    }

    function draw() {
      if (seq !== P.seq) return;
      const showMode = needMode();
      const effMode = effectiveMode();
      const list = H.engineModels(st.engine);
      // 职位上没有型号：先替它选最新款里的第一款
      if (!st.model) st.model = H.firstModel(list)?.id || '';
      const unused = modelUnused();
      // 名单标了最新款的分「最新款」「旧款」两组；职位上原来的型号不在名单里也照样列在最前面
      const modelOpts = H.modelOptions(list);
      if (st.model && !list.some((m) => m.id === st.model)) {
        modelOpts.unshift(h('option', { value: st.model, text: prettyModel(st.model) || st.model }));
      }
      const modelSel = h(
        'select',
        {
          disabled: st.submitting,
          onchange: () => {
            st.model = modelSel.value;
            st.picked = true;
            st.err = '';
            const checkMode = effMode || (showMode ? 'write' : origMode);
            if (H.hasEffort(st.engine, checkMode)) {
              st.effort = H.defaultEffort(st.engine, st.model, st.effort, st.engine === origEngine ? origEffort : '');
            }
            draw();
          },
        },
        modelOpts,
      );
      modelSel.value = st.model;

      // 模型下面：选的是最新款给一个勾选框「出了新款自动换上」；选了旧款换成一句「固定用这一款，不会自动换」；
      // 职位现在用的是旧款、还没轮到自动换的，写「有新款 …，稍后会自动换上」
      // 勾选框勾没勾照规则摆（followInfo 的 checked）：用户动过就听他的；没动过时，还是打开时那一款照职位现在的，改选了别的最新款默认勾上
      const f = followNow();
      let followEl = null;
      if (f.kind === 'follow') {
        const box = h('input', {
          type: 'checkbox',
          disabled: st.submitting,
          onchange: () => {
            st.follow = box.checked;
          },
        });
        box.checked = f.checked;
        followEl = h('label', { class: 'model-follow' }, box, h('span', { text: '出了新款自动换上' }));
      } else if (f.kind === 'fixed' || f.kind === 'pending') {
        followEl = h('small', { class: 'model-note', text: H.followText(f) });
      }

      // 思考强度：Codex 总是显示，Claude 仅在非「项目经理兼任」时显示；所选型号调不了（efforts 是空的）就不显示
      const effortMode = effMode || (showMode ? 'write' : origMode);
      const showEffort = H.hasEffort(st.engine, effortMode);
      const elist = showEffort ? H.effortList(st.engine, st.model) : [];
      if (showEffort && !elist.length) st.effort = '';
      let effortRow = null;
      if (elist.length) {
        st.effort = H.defaultEffort(st.engine, st.model, st.effort, st.engine === origEngine ? origEffort : '');
        const effortSel = h(
          'select',
          {
            disabled: st.submitting,
            onchange: () => {
              st.effort = effortSel.value;
            },
          },
          elist.map((e) => h('option', { value: e, text: effortText(e) })),
        );
        effortSel.value = st.effort;
        effortRow = h('label', { class: 'ts-field' }, h('span', { class: 'ts-lbl', text: '思考强度' }), effortSel);
      }

      // 工作方式：仅在当前方式不适用于新工具或后台返回 need-mode 时显示（必选）
      let modeRow = null;
      if (showMode) {
        const mList = (st.serverModes || modesFor(st.engine)).filter((m) => m !== 'self');
        const modeSel = h(
          'select',
          {
            required: true,
            disabled: st.submitting,
            onchange: () => {
              st.mode = modeSel.value;
              st.err = '';
              if (H.hasEffort(st.engine, st.mode)) {
                st.effort = H.defaultEffort(st.engine, st.model, st.effort, st.engine === origEngine ? origEffort : '');
              } else {
                st.effort = '';
              }
              draw();
            },
          },
          h('option', { value: '', disabled: true, text: '请选择工作方式…' }),
          mList.map((m) => h('option', { value: m, text: H.MODE_LABEL[m] || m })),
        );
        modeSel.value = mList.includes(st.mode) ? st.mode : '';
        if (!modeSel.value) st.mode = '';
        modeRow = h('label', { class: 'ts-field' }, h('span', { class: 'ts-lbl', text: '工作方式' }), modeSel);
      }

      const engSeg = h(
        'div',
        { class: 'seg ts-eng-seg', role: 'group', 'aria-label': '工具' },
        shownEngines().map((eng) => {
          const off = isEngineOff(eng);
          return h(
            'button',
            {
              type: 'button',
              class: (st.engine === eng ? 'on' : '') + (off ? ' off' : ''),
              disabled: off || st.submitting,
              title: off ? `${ENGINE_NAME[eng]} ${offWord(eng)}` : ENGINE_NAME[eng],
              onclick: () => !off && selectEngine(eng),
            },
            h('span', { class: 'ts-eng-main' }, h('span', { class: 'ts-dot', style: off ? null : { '--eng': ENGINE_COLOR[eng] } }), ENGINE_NAME[eng]),
            off ? h('small', { class: 'ts-off-sub', text: offWord(eng) }) : null,
          );
        }),
      );

      const impact =
        showMode && !st.mode
          ? `原来由项目经理兼任，换到 ${ENGINE_NAME[st.engine]} 需要先选一种工作方式。`
          : H.roleImpactNote(st.engine, effMode || origMode, role.id, role.main);

      const cancelBtn = h('button', { class: 'btn small', type: 'button', text: '取消', disabled: st.submitting, onclick: close });
      const okBtn = h('button', {
        class: 'btn small primary',
        type: 'button',
        text: '确认更换',
        disabled: st.submitting || !st.model || (showMode && !st.mode),
        onclick: submit,
      });

      fill(
        pop,
        popHead(role.name, roleOnEngine(role, st.engine)),
        h('div', { class: 'ts-field' }, h('span', { class: 'ts-lbl', text: '工具' }), engSeg),
        unused
          ? h('div', { class: 'ts-field' }, h('span', { class: 'ts-lbl', text: '模型' }), h('span', { class: 'ts-model-hint', text: `${inMainApp('中')}切换` }))
          : h('div', { class: 'ts-field' }, h('label', { class: 'ts-field-main' }, h('span', { class: 'ts-lbl', text: '模型' }), modelSel), followEl),
        effortRow,
        modeRow,
        impact ? h('p', { class: 'ts-impact', text: impact }) : null,
        st.err ? h('p', { class: 'ts-err', text: st.err }) : null,
        h('div', { class: 'ts-acts' }, cancelBtn, okBtn),
      );
      position();
    }

    async function submit() {
      const showMode = needMode();
      if (st.submitting || !st.model) return;
      if (showMode && !st.mode) {
        st.err = '请选择工作方式';
        draw();
        return;
      }
      st.submitting = true;
      st.err = '';
      draw();
      const effMode = showMode ? st.mode : origMode;
      const body = {
        id: role.id,
        engine: st.engine,
        // 用不到职位上模型的兼任职位：型号照原来的（下面的 pinned 也是，见 followNow）
        model: modelUnused() ? origModel || st.model : st.model,
        ...(H.hasEffort(st.engine, effMode) && st.effort ? { effort: st.effort } : {}),
        ...(showMode ? { mode: st.mode } : {}),
        // 明确带上固定不固定：勾着「出了新款自动换上」= false
        pinned: followNow().pinned,
        ...(snapVersion ? { version: snapVersion } : {}),
      };
      try {
        const res = await api('/api/roles/assign', { method: 'POST', body });
        applyState(res);
        close();
        toast(`已把「${role.name}」换成 ${ENGINE_NAME[st.engine]} · ${prettyModel(st.model)}`);
        refresh();
      } catch (e) {
        if (seq !== P.seq) return;
        if (e.status === 409) {
          toast('职位表刚在别处改过，已刷新，请重试', true);
          close();
          refresh();
          return;
        }
        st.submitting = false;
        if (e.status === 400 && e.data?.code === 'need-mode') {
          st.forceNeedMode = true;
          if (Array.isArray(e.data.modes) && e.data.modes.length) st.serverModes = e.data.modes;
          if (st.mode === 'self' || (st.serverModes && !st.serverModes.includes(st.mode))) st.mode = '';
          st.err = `换成 ${ENGINE_NAME[st.engine] || st.engine} 需要先选一种工作方式`;
          draw();
          return;
        }
        st.err = friendlyErr(e);
        draw();
      }
    }

    if (want.engine) selectEngine(want.engine);
    draw();
    pop.focus({ preventScroll: true });
    // 模型列表还没拿到时在后台拉取，拿到后顺带更新下拉框
    if (!H.hasCatalog()) {
      H.loadCatalog().then(() => {
        if (seq === P.seq && !st.submitting) draw();
      });
    }
  }

  window.teamSwitch = {
    init(helpers) {
      H = { ...H, ...helpers };
    },
    renderBar,
    openRolePop,
    openDisablePop,
    openEnablePop,
    openSetupPop,
    // 从右侧额度面板弹出的安装小窗：接上了就收起
    setupReady(engine) {
      if (P.key === 'side-setup:' + engine) close();
    },
    close,
    syncAnchor,
    isEngineOff,
  };
})();
