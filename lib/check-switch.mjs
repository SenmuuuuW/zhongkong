// 写验收命令表（state/run-checks.json）的只有这一处。只许 lib/zk-check.mjs 和 app/server.mjs 引用：
// zk 开头的命令是预先放行的，从 lib/zk.mjs 顺着引用走，不能走到这里。理由见 lib/run-checks.mjs 开头，test/run-checks.test.mjs 在查。
import fs from 'node:fs';
import * as C from './core.mjs';
import { checksFile } from './run-checks.mjs';
import { shieldKind } from './shield.mjs';

export const NO_SHIELD = '这台电脑上没有保护：AI 刚写的代码会直接在你电脑上跑，能动你的文件、能上网。';

// 在锁里改一个项目那一行，返回 change 返回的东西。change 抛错就什么都不写
export function changeTable(project, change) {
  C.ensureDirs();
  const file = checksFile();
  return C.withLock(file, () => {
    const data = fs.existsSync(file) ? C.readJSON(file) : { v: 1, projects: [] };
    if (!Array.isArray(data?.projects)) throw new Error(`验收命令表读不懂，没有改动：${file}`);
    let row = data.projects.find((r) => r?.project === project);
    if (!row) data.projects.push(row = { project, auto: false, commands: [] });
    if (!Array.isArray(row.commands)) row.commands = [];
    const result = change(row);
    C.writeJSON(file, data);
    return result;
  }, { busy: '验收命令表正忙，稍后再试' });
}

// 没有保护，又没说清愿意不加保护地跑
export class NoShieldError extends Error {}

// 写代码的能不能自己跑测试。打开时自动验收也一起打开：它写完，还是要由我们再验一遍。
// 没有保护的电脑上，要 unprotected 是真才打得开，另记一笔 bare：用户明说过愿意。没有这一笔的，在这种电脑上不算打开（projectChecks）
export function switchSelf(project, on, { unprotected = false, kind = shieldKind() } = {}) {
  if (on && kind === 'none' && !unprotected) throw new NoShieldError(NO_SHIELD);
  changeTable(project, (row) => {
    delete row.self;
    delete row.bare;
    if (on) Object.assign(row, { auto: true, self: true, ...(kind === 'none' ? { bare: true } : {}) });
  });
}
