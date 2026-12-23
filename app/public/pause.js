'use strict';
// 右侧额度面板上的暂停提示：5 小时额度展示预计恢复时间，7 天额度给「继续」按钮解除本周期暂停。
(() => {
  const pad2 = (n) => String(n).padStart(2, '0');
  function pauseClock(t) {
    const d = new Date(t);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function friendlyErr(err) {
    const status = err?.status;
    const msg = String(err?.message || '').trim();
    if (!msg || /^请求失败（\d+）$/.test(msg) || !/[\u4e00-\u9fff]/.test(msg)) {
      return status >= 500 ? '后台暂时出错，请稍后重试' : '连不上后台，请确认 Yggdrasil 正在运行后重试';
    }
    return msg;
  }

  function enginePauseNote(engine) {
    const p = S.pauses?.[engine];
    if (p?.window === 'off' || S.enginesOff?.[engine]) {
      // 没装、没登录而自动停用的，照实说缺什么，不写「已停用」，新用户没停过它；它说账号被停用了的也照实说
      const { auto, why: offWhy } = S.enginesOff?.[engine] || {};
      const suspended = offWhy === 'suspended';
      const why = { missing: '没装', 'signed-out': '没登录' }[auto];
      // 引导第一步过了以后，这里就是最显眼的入口：点一下弹出安装、登录的小窗
      if (why && window.onboarding?.engineStatus?.(engine) && window.teamSwitch?.openSetupPop) {
        const act = auto === 'missing' ? '安装' : '登录';
        return h(
          'button',
          {
            class: 'epause epause-off epause-setup',
            type: 'button',
            'aria-haspopup': 'dialog',
            'aria-label': `${ENGINE_NAME[engine] || engine} ${why}，点一下${act}`,
            title: `${why}，点一下就能${act}，好了自动启用`,
            onclick: (e) => window.teamSwitch.openSetupPop(engine, e.currentTarget, { side: true }),
          },
          h('span', { class: 'epause-txt', text: why }),
          h('span', { class: 'epause-go', text: act }),
        );
      }
      const tip = suspended
        ? `${ENGINE_NAME[engine] || engine} 说你的账号被停用了，申诉通过了再到「团队」页启用`
        : why
          ? `${why}，在「团队」页看怎么接上，接上后自动启用`
          : '已手动停用，可在「团队」页重新启用';
      return h('div', { class: 'epause epause-off', title: tip }, h('span', { class: 'epause-txt', text: suspended ? '账号被停用' : why || '已停用' }));
    }
    if (!p?.paused) return null;
    if (p.window === '7d') {
      const btn = h('button', {
        class: 'pause-resume-btn',
        type: 'button',
        text: '继续',
        onclick: async (e) => {
          e.stopPropagation();
          btn.disabled = true;
          try {
            const r = await api('/api/pause/resume', { method: 'POST', body: { engine } });
            const n = r.dispatched?.length || 0;
            toast(n ? `已恢复 ${ENGINE_NAME[engine] || engine} 派活，已派出 ${n} 项排队任务` : `已恢复 ${ENGINE_NAME[engine] || engine} 派活`);
            await refresh();
          } catch (err) {
            toast(friendlyErr(err), true);
            btn.disabled = false;
          }
        },
      });
      return h(
        'div',
        { class: 'epause epause-7d' },
        h('span', { class: 'epause-txt', text: `7 天额度已用 ${p.pct}%，点「继续」恢复派活` }),
        btn,
      );
    }
    const at = p.resetAt ? pauseClock(p.resetAt) : '';
    return h(
      'div',
      { class: 'epause epause-5h' },
      h('span', { class: 'epause-txt', text: `已暂停派活：5 小时额度已用 ${p.pct}%${at ? `，约 ${at} 恢复` : ''}` }),
    );
  }

  window.enginePauseNote = enginePauseNote;
})();
