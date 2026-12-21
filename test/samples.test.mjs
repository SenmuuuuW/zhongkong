// 项目样板（D）：GET /api/samples、POST /api/projects 带 sample、删掉的职位落到项目经理、坏文件只跳过那一份、不带 sample 和现在一样
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { api, fixture } from './fixture.mjs';

test('GET /api/samples 列出内置样板，字段和五步顺序完整', async (t) => {
  const f = await fixture(t);
  const request = await api(f);
  const res = await request('/api/samples');
  assert.equal(res.code, 200);
  assert.deepEqual(res.body.samples.map((s) => s.id), ['article', 'video-script']);

  const [article, script] = res.body.samples;
  for (const s of [article, script]) {
    for (const k of ['id', 'label', 'note', 'name', 'idea', 'tasks', 'firstPrompt']) {
      assert.ok(k in s, `缺少字段 ${k}`);
    }
    assert.equal(s.tasks.length, 5);
    assert.ok(s.firstPrompt.trim().length > 0);
  }
  assert.equal(article.label, '写一篇文章');
  assert.deepEqual(
    article.tasks.map((x) => [x.title, x.who, x.after]),
    [
      ['定读者和要点', 'pm', []],
      ['查资料', 'research', ['brief']],
      ['写初稿', 'copywriter', ['research']],
      ['核对事实', 'checker', ['draft']],
      ['定稿', 'pm', ['check']],
    ],
  );
  assert.equal(script.label, '一条短视频脚本');
  assert.deepEqual(
    script.tasks.map((x) => [x.title, x.who, x.after]),
    [
      ['定一句话主题和时长', 'pm', []],
      ['出三个开头', 'ideas', ['topic']],
      ['写分镜和口播', 'copywriter', ['hooks']],
      ['核对数字和说法', 'checker', ['script']],
      ['定稿', 'pm', ['check']],
    ],
  );
});

test('POST /api/projects 带 sample：建项目、写想法、按先后放进任务图，并返回 firstPrompt', async (t) => {
  const f = await fixture(t);
  const { C } = f;
  const request = await api(f);
  const samples = (await request('/api/samples')).body.samples;
  const article = samples.find((s) => s.id === 'article');
  const script = samples.find((s) => s.id === 'video-script');

  // 不传 name 和 idea 时用样板的
  const r1 = await request('/api/projects', 'POST', { sample: 'article' });
  assert.equal(r1.code, 200);
  assert.equal(r1.body.name, article.name);
  assert.equal(r1.body.sample, 'article');
  assert.equal(r1.body.firstPrompt, article.firstPrompt);
  assert.ok(C.readText(path.join(r1.body.dir, 'CLAUDE.md')).includes(article.idea));
  const t1 = (await request(`/api/projects/${encodeURIComponent(r1.body.name)}/tasks`)).body.tasks;
  assert.deepEqual(
    t1.map((x) => [x.id, x.title, x.who, x.after, x.by]),
    [
      ['t1', '定读者和要点', 'pm', [], 'user'],
      ['t2', '查资料', 'research', ['t1'], 'user'],
      ['t3', '写初稿', 'copywriter', ['t2'], 'user'],
      ['t4', '核对事实', 'checker', ['t3'], 'user'],
      ['t5', '定稿', 'pm', ['t4'], 'user'],
    ],
  );
  assert.ok(t1.every((x) => typeof x.desc === 'string' && x.desc.trim().length > 0));

  // 传了自定义 name 和 idea 时用用户的，任务仍按样板建
  const r2 = await request('/api/projects', 'POST', { sample: 'video-script', name: '充电科普视频', idea: '讲清手机电池怎么保养' });
  assert.equal(r2.code, 200);
  assert.equal(r2.body.name, '充电科普视频');
  assert.equal(r2.body.firstPrompt, script.firstPrompt);
  assert.ok(C.readText(path.join(r2.body.dir, 'CLAUDE.md')).includes('讲清手机电池怎么保养'));
  const t2 = (await request(`/api/projects/${encodeURIComponent('充电科普视频')}/tasks`)).body.tasks;
  assert.deepEqual(
    t2.map((x) => [x.id, x.title, x.who, x.after]),
    [
      ['t1', '定一句话主题和时长', 'pm', []],
      ['t2', '出三个开头', 'ideas', ['t1']],
      ['t3', '写分镜和口播', 'copywriter', ['t2']],
      ['t4', '核对数字和说法', 'checker', ['t3']],
      ['t5', '定稿', 'pm', ['t4']],
    ],
  );
});

test('样板里的职位被删了就落到项目经理（含项目经理换了 id 的情况）', async (t) => {
  const f = await fixture(t);
  const { C } = f;
  const request = await api(f);

  // 删掉调研员、核查员，保留文案高手
  C.saveRoles(C.loadRoles().filter((r) => !['research', 'checker'].includes(r.id)));
  const r1 = await request('/api/projects', 'POST', { sample: 'article', name: '缺职位文章' });
  assert.equal(r1.code, 200);
  const t1 = (await request(`/api/projects/${encodeURIComponent('缺职位文章')}/tasks`)).body.tasks;
  assert.deepEqual(t1.map((x) => x.who), ['pm', 'pm', 'copywriter', 'pm', 'pm']);

  // 连 pm 也换成自定义主角色 boss
  C.saveRoles(C.loadRoles().map((r) => (r.id === 'pm' ? { ...r, id: 'boss', name: '负责人' } : r)));
  const r2 = await request('/api/projects', 'POST', { sample: 'article', name: '换了主角色' });
  assert.equal(r2.code, 200);
  const t2 = (await request(`/api/projects/${encodeURIComponent('换了主角色')}/tasks`)).body.tasks;
  assert.deepEqual(t2.map((x) => x.who), ['boss', 'boss', 'copywriter', 'boss', 'boss']);
});

test('样板文件坏了只跳过那一份，未知或损坏的样板不会建出半截项目', async (t) => {
  const f = await fixture(t);
  const { C } = f;
  const dir = path.join(f.home, 'templates', '样板');
  fs.writeFileSync(path.join(dir, '01-bad-json.json'), '{坏掉了');
  fs.writeFileSync(path.join(dir, '02-array.json'), '[]');
  fs.writeFileSync(path.join(dir, '03-missing.json'), JSON.stringify({ id: 'missing', label: '缺字段' }));
  fs.writeFileSync(path.join(dir, '04-bad-name.json'), JSON.stringify({
    id: 'bad-name', label: '坏名字', note: '', name: '../bad', idea: '', firstPrompt: '开工',
    tasks: [{ key: 'a', title: '一步', who: 'pm', after: [], desc: '' }],
  }));
  fs.writeFileSync(path.join(dir, '05-dup-key.json'), JSON.stringify({
    id: 'dup-key', label: '重键', note: '', name: '重键项目', idea: '', firstPrompt: '开工',
    tasks: [
      { key: 'a', title: '一', who: 'pm', after: [], desc: '' },
      { key: 'a', title: '二', who: 'pm', after: [], desc: '' },
    ],
  }));
  fs.writeFileSync(path.join(dir, '06-bad-after.json'), JSON.stringify({
    id: 'bad-after', label: '缺前置', note: '', name: '缺前置项目', idea: '', firstPrompt: '开工',
    tasks: [{ key: 'a', title: '一', who: 'pm', after: ['nope'], desc: '' }],
  }));
  fs.writeFileSync(path.join(dir, '07-cycle.json'), JSON.stringify({
    id: 'cycle', label: '有环', note: '', name: '有环项目', idea: '', firstPrompt: '开工',
    tasks: [
      { key: 'a', title: '一', who: 'pm', after: ['b'], desc: '' },
      { key: 'b', title: '二', who: 'pm', after: ['a'], desc: '' },
    ],
  }));
  fs.writeFileSync(path.join(dir, 'zz-dup-article.json'), JSON.stringify({
    id: 'article', label: '重复的文章', note: '', name: '重复文章', idea: '', firstPrompt: '开工',
    tasks: [{ key: 'a', title: '一', who: 'pm', after: [], desc: '' }],
  }));
  fs.writeFileSync(path.join(dir, '.hidden.json'), JSON.stringify({
    id: 'hidden', label: '隐藏', note: '', name: '隐藏项目', idea: '', firstPrompt: '开工',
    tasks: [{ key: 'a', title: '一', who: 'pm', after: [], desc: '' }],
  }));
  fs.writeFileSync(path.join(dir, 'notes.txt'), '不是 json');

  const request = await api(f);
  const res = await request('/api/samples');
  assert.equal(res.code, 200);
  assert.deepEqual(res.body.samples.map((s) => s.id), ['article', 'video-script']);
  assert.equal(res.body.samples[0].label, '写一篇文章', '重名时保留先读到的那一份');

  const beforeProjects = C.listProjects().map((p) => p.name);
  for (const bad of ['nope', 'cycle', 'bad-json', 123, '   ']) {
    const fail = await request('/api/projects', 'POST', { sample: bad, name: '不该建出来' });
    assert.equal(fail.code, 400, String(bad));
    assert.equal(fail.body.error, '没有这个样板');
  }
  assert.deepEqual(C.listProjects().map((p) => p.name), beforeProjects);
});

test('POST /api/projects 不带 sample（或为空）时行为和现在一样', async (t) => {
  const f = await fixture(t);
  const { C } = f;
  const request = await api(f);

  const missingName = await request('/api/projects', 'POST', { idea: '没填名字' });
  assert.equal(missingName.code, 400);

  for (const [name, extra] of [['普通项目一', {}], ['普通项目二', { sample: '' }], ['普通项目三', { sample: null }]]) {
    const r = await request('/api/projects', 'POST', { name, idea: '我的想法', ...extra });
    assert.equal(r.code, 200, name);
    assert.deepEqual(Object.keys(r.body).sort(), ['desc', 'dir', 'name', 'type', 'warnings']);
    assert.equal(r.body.name, name);
    assert.equal('sample' in r.body, false);
    assert.equal('firstPrompt' in r.body, false);
    assert.equal('tasks' in r.body, false);
    assert.deepEqual(C.loadTasks(name).tasks, []);
  }
});
