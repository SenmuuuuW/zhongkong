'use strict';
// 一直动的小动画（呼吸光圈、转圈、斜纹）走同一个节拍，主页面和侧边栏共用。
// 样式里每格都是 0.1 秒，但各个动画出现的时刻不同，换格的时刻会错开，画面一秒要重画几十次；
// 这里把起点都放到同一刻，大家同时换格，一秒只画十来次（实测画面进程从 15% 降到 6%）。
// 顺带的好处：列表刷新、元素重建以后，光圈接着原来的节奏走，不会每次从头开始
document.addEventListener('animationstart', (e) => {
  if (!e.target.getAnimations) return;
  for (const a of e.target.getAnimations({ subtree: true })) {
    const { iterations, delay } = a.effect.getComputedTiming();
    // 带延迟的不碰（侧边栏角标先弹出来、1 秒后才开始跳）：归零会跳过延迟，把弹出那一下盖掉
    if (iterations === Infinity && !delay && a.startTime !== 0) a.startTime = 0;
  }
});
