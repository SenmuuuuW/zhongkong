// 「技能库」页面测试共用的样例：一份 GET /api/skills/native 的返回（字段照 开发说明.md 接口那一节）。
// test/skills-page.test.mjs（不碰页面的部分）和 test/main-switch-ui.test.mjs 末尾（在假页面里画出来）都用它。
// 一共 9 个：Claude Code 4（其中 2 个只有名字）、Codex 5、Antigravity 4、项目 1；三家都能用 1；重名 2 组、同名不同内容 1 组、有问题 1 个。
export const HOME = '/Users/me';

export function sk(key, name, o = {}) {
  const dir = o.dir || `${HOME}/.claude/skills/${name}`;
  return {
    key,
    name,
    displayName: null,
    description: '',
    fullDescription: '',
    folder: dir.split('/').pop(),
    file: `${dir}/SKILL.md`,
    dir,
    real: `${dir}/SKILL.md`,
    links: [],
    nameOnly: false,
    scope: 'user',
    scopes: [o.scope || 'user'],
    engines: { claude: null, codex: null, gemini: null },
    pluginId: null,
    zkId: null,
    loadedLastRun: null,
    loadedAs: null,
    problems: [],
    ...o,
  };
}

// 只有名字、没有本地文件的自带技能
const bare = (key, name) => sk(key, name, { nameOnly: true, scope: 'system', file: null, dir: null, real: null, folder: null, loadedLastRun: true, loadedAs: name, engines: { claude: 'active', codex: null, gemini: null } });

export function sampleNative(updated = 1000, extra = {}) {
  const skills = [
    sk('a', 'pdf', { description: '读写 PDF', engines: { claude: 'active', codex: null, gemini: null } }),
    sk('b', 'pdf', { dir: `${HOME}/.agents/skills/pdf`, scope: 'shared', description: '处理 PDF 表单', engines: { claude: null, codex: 'active', gemini: 'active' } }),
    sk('c', 'docx', { dir: `${HOME}/.agents/skills/docx`, scope: 'shared', description: 'Word 文档', links: [`${HOME}/.claude/skills/docx/SKILL.md`], engines: { claude: 'active', codex: 'active', gemini: 'active' } }),
    sk('d', 'deploy', { dir: '/work/甲/.agents/skills/deploy', scope: 'project', problems: ['no-description'], engines: { claude: null, codex: 'active', gemini: 'active' } }),
    sk('e', 'deploy', { dir: `${HOME}/.gemini/config/skills/deploy-old`, description: '旧的上线步骤', engines: { claude: null, codex: null, gemini: 'shadowed' } }),
    sk('f', 'imagegen', { dir: `${HOME}/.codex/skills/.system/imagegen`, scope: 'system', description: '画图', engines: { claude: null, codex: 'active', gemini: null } }),
    sk('i', 'imagegen', { dir: `${HOME}/.codex/skills/imagegen`, description: '自己改过的画图', engines: { claude: null, codex: 'active', gemini: null } }),
    bare('g', 'review'),
    bare('h', 'init'),
  ];
  const by = Object.fromEntries(skills.map((s) => [s.key, s]));
  const item = (s, status) => ({ key: s.key, file: s.file, real: s.real, folder: s.folder, scope: s.scope, status });
  const dir = (p, kind, exists, count, engines) => ({ path: p, kind, exists, count, ...(engines ? { engines } : {}) });
  return {
    updated,
    project: '甲',
    home: HOME,
    refreshing: false,
    skills,
    sources: [
      { id: 'claude', how: 'scanned', note: null, error: null, lastRun: null, dirs: [dir(`${HOME}/.claude/skills`, 'user', true, 1)] },
      { id: 'codex', how: 'asked', note: null, error: null, dirs: [dir(`${HOME}/.agents/skills`, 'shared', true, 2), dir(`${HOME}/.codex/skills`, 'user', true, 1)] },
      { id: 'gemini', how: 'scanned', note: null, error: null, dirs: [dir(`${HOME}/.agents/skills`, 'shared', true, 2), dir(`${HOME}/.gemini/config/skills`, 'user', true, 1)] },
      { id: 'project', how: 'scanned', note: null, error: null, dirs: [dir('/work/甲/.agents/skills', 'project', true, 1, ['codex', 'gemini']), dir('/work/甲/.claude/skills', 'project', false, 0, ['claude'])] },
      { id: 'zk', how: 'scanned', note: null, error: null, dirs: [] },
    ],
    conflicts: [
      { name: 'imagegen', engine: 'codex', engineLabel: 'Codex', resolution: 'all-kept', effective: '两份都在', winnerKey: null, rule: 'Codex 不合并同名技能，两份都在', items: [item(by.i, 'active'), item(by.f, 'active')] },
      { name: 'deploy', engine: 'gemini', engineLabel: 'Antigravity', resolution: 'winner', effective: `项目（${by.d.file}）生效`, winnerKey: 'd', rule: '项目 > 全局 > 自带（同名只留一份生效）', items: [item(by.d, 'active'), item(by.e, 'shadowed')] },
    ],
    sameName: [
      { name: 'pdf', engines: ['claude', 'codex', 'gemini'], items: [by.a, by.b].map((s) => ({ key: s.key, file: s.file, real: s.real, folder: s.folder, scope: s.scope, engines: s.engines, contentHash: s.key })) },
    ],
    roles: {
      pm: { engine: 'claude', covering: null, skills: ['a', 'c', 'g', 'h'], assigned: [] },
      backend: { engine: 'codex', covering: null, skills: ['b', 'c', 'd', 'f', 'i'], assigned: [] },
    },
    ...extra,
  };
}
