// 读懂一份阵型文件，查出写错的地方。格式见 投稿阵型.md。自带的在 formations/，用户自己加的在 state/formations/。
// 这里只管读、查、加、去掉，不管怎么跑（推进器在 lib/formation-run.mjs）。
//
// 报错写给不懂代码的人看：哪里不对、该怎么写、能选哪几种。行号放在 line 里，text 里不写「第几行」。
// 一次报全，但同一个毛病只报一次：有一步没看懂时，靠它才能判断的规矩先不报。
import fs from 'node:fs';
import path from 'node:path';
import * as C from './core.mjs';
import { filenameProblem, renameRetry } from './platform.mjs';

// core.mjs 也会引用这个文件，路径要用的时候再算，不能在这里直接取 C.STATE
const builtinDir = () => path.join(C.ZK_HOME, 'formations');
const mineDir = () => path.join(C.STATE, 'formations');
const removedDir = () => path.join(mineDir(), '去掉的');

const MAX_BYTES = 8 * 1024;
const READ_CAP = MAX_BYTES * 2; // 比这还大的不读进来。留一倍是因为大小按 \n 换行算，\r\n 的文件在磁盘上会大一点
const MAX_NAME = 6;
const MAX_LATIN = 20; // 外面那些 harness 的名字放得下：superpowers、oh-my-claudecode
const MAX_SEATS = 4;
const MAX_STEPS = 8;
const MAX_SAY = 600;

const KINDS = ['及格线', '自带编排', '外置 harness', '传统框架'];
// zk 命令里有用处的词，不能当阵型的名字
const COMMAND_WORDS = ['show', 'stop', 'on', 'off', 'help', 'ok', 'no', '无'];

const FIELDS = [
  { label: '阵型', key: 'name', hint: `写名字，最多 ${MAX_NAME} 个字，全是英文和数字的最多 ${MAX_LATIN} 个` },
  { label: '难在哪', key: 'hard', max: 12, hint: '写什么难处用它，最多 12 个字，比如「说不准哪条路对」' },
  { label: '一句话', key: 'line', max: 40, hint: '写怎么打，最多 40 个字' },
  { label: '用在', key: 'use', hint: '写什么活用它' },
  { label: '别用', key: 'avoid', hint: '写什么活别用它' },
  { label: '好在哪', key: 'gain', hint: '写比一个 AI 干好在哪' },
  { label: '依据', key: 'proof', hint: '写一句话加链接，或者写「没比过」' },
  { label: '类别', key: 'kind', hint: `从这四个里选一个：${KINDS.join('、')}` },
  { label: '来自', key: 'from', hint: '写你的名字，或者从哪儿学来的' },
];

const DOES = new Map([['写代码', 'write'], ['审查', 'review'], ['只看', 'read']]);
const DOES_LIST = [...DOES.keys()].join('、');
const doesLabel = (does) => [...DOES].find(([, v]) => v === does)[0];
const SEAT_KEY = { write: 'writer', review: 'reviewer', read: 'reader' };
const ENGINES = new Map([['codex', 'codex'], ['claudecode', 'claude'], ['antigravity', 'gemini'], ['deepseekharness', 'deepseek']]);

// 一步能做什么。needs：「谁上」里写了哪一种的人才能做；「改」归写的那个人，在 checkOrder 里查
const ACTIONS = [
  { do: 'write', words: '写', needs: 'write' },
  { do: 'lead', words: '带分身写', pattern: '带分身 ?写', needs: 'write', clones: true },
  { do: 'scout', words: '带分身查，再写', pattern: '带分身 ?查 ?[，,]? ?再写', needs: 'write', clones: true },
  { do: 'race', words: '各写一份', needs: 'write' },
  { do: 'pick', words: '挑一份', needs: 'review' },
  { do: 'plan', words: '出图纸', needs: 'read' },
  { do: 'ok', words: '点头' },
  { do: 'split', words: '拆单', needs: 'read' },
  { do: 'review', words: '审', needs: 'review' },
  { do: 'fix', words: '改' },
].map((a) => ({ ...a, re: new RegExp(`^(.+?)( ?)${a.pattern || a.words}$`) }));
// 「带分身写」也以「写」结尾，先认长的
const LONGEST_FIRST = [...ACTIONS].sort((a, b) => b.words.length - a.words.length);
const CHECK_RE = /^验收 ?[，,]? ?没过就回 ?第 ?(\d{1,2}) ?步$/;
const EACH_RE = /^每一件都走 ?第 ?(\d{1,2}) ?到 ?(?:第 ?)?(\d{1,2}) ?步$/;
const SOLO_WRITES = ['write', 'lead', 'scout'];
const WRITES = [...SOLO_WRITES, 'race'];

// needs：要有哪一步才能这么停。比对之前空格都去掉了
const STOPS = [
  { words: '走完就停' },
  { words: '验收都过了就停', needs: 'check' },
  { words: '没有必须修的就停', needs: 'review' },
  { words: '挑出一份就停', needs: 'pick' },
  { words: '每一件都做完就停', needs: 'split' },
  { words: '你说不做就停', needs: 'ok' },
  { words: '最多 4 轮', re: /^最多(\d{1,6})轮$/, key: 'rounds', min: 1, max: 6, needs: 'check' },
  { words: '最多 5 件', re: /^最多(\d{1,6})件$/, key: 'items', min: 2, max: 8, needs: 'split' },
  { words: '连着 2 轮没有变好就停', re: /^连着(\d{1,6})轮没有变好就停$/, key: 'stale', min: 1, max: 6, needs: 'check' },
  { words: '最多花 150 万', re: /^最多花(\d{1,6})万$/, key: 'budget', min: 1, max: 999999, unit: 10000 },
];
// hint：没看懂的步骤里有这个字，多半想写的就是这一步，先不报「没有这一步」
const STOP_NEEDS = {
  check: { words: '验收，没过就回第 1 步', hint: '验收' },
  review: { words: '审', hint: '审' },
  pick: { words: '挑一份', hint: '挑' },
  split: { words: '拆单', hint: '拆' },
  ok: { words: '点头', hint: '点头' },
};

const SECTIONS = {
  谁上: `一行写一个人，比如「- 甲：写代码」。做什么只能是：${DOES_LIST}。`,
  怎么配合: '一行写一步，比如「1. 甲 写」。',
  什么时候停: '至少写一行，比如「- 走完就停」。',
};
const SECTION_LIST = Object.keys(SECTIONS).map((t) => `「## ${t}」`).join('');

const LINK = /<?(https:\/\/[^\s<>"'“”\u3000-\u303f\uff00-\uffef]+)>?/i;
const HTML = /<(?!https:\/\/)[a-z/!?][^>]*>?/gi;
const FENCE = /```|^>?\s*~~~/;

const len = (s) => [...s].length;
const cut = (s, n = 24) => (len(s) > n ? [...s].slice(0, n).join('') + '…' : s);
const squash = (s) => s.replace(/\s+/g, ' ').trim();
const tight = (s) => s.replace(/\s+/g, '').toLowerCase();
const kb = (bytes) => Math.ceil(bytes * 10 / 1024) / 10;
const tooBig = (bytes) => `文件太大：有 ${kb(bytes)} KB，最多 ${kb(MAX_BYTES)} KB，要删掉 ${kb(bytes - MAX_BYTES)} KB。`;

// 名字要当文件名、写进命令里。连字符打头会被当成命令的参数
const goodName = (name) => (/^[\p{Script=Han}A-Za-z0-9]+$/u.test(name) && len(name) <= MAX_NAME) || (/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(name) && name.length <= MAX_LATIN);
const takenWord = (name) => COMMAND_WORDS.includes(name.toLowerCase()) || !!filenameProblem(name, 'win');
// 装外面的 harness 时也用：包名就是阵型名
export const isFormationName = (name) => goodName(name) && !takenWord(name);

function byLine(errors) {
  const seen = new Set();
  return errors.filter((e) => {
    const key = `${e.line} ${e.text}`;
    return !seen.has(key) && seen.add(key);
  }).sort((a, b) => a.line - b.line);
}

// ---------- 读一份 ----------
export function parseFormation(text) {
  const { errors, plan } = parse(text);
  return { ok: !!plan, errors, plan };
}

// 比 parseFormation 多给 name（写的名字，不一定合格）和 nameLine（写在哪一行），查重名用
function parse(input) {
  const text = String(input ?? '').replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
  const giveUp = (line, why) => ({ errors: [{ line, text: why }], plan: null, name: '', nameLine: 1 });
  // 这三种往下读只会报出一堆没用的错
  const bytes = Buffer.byteLength(text);
  if (bytes > MAX_BYTES) return giveUp(1, tooBig(bytes));
  if (!text.trim()) return giveUp(1, '文件是空的。挑一个现成的阵型，改几行就是你的。');
  const garbled = text.indexOf('\uFFFD');
  if (garbled >= 0) return giveUp(text.slice(0, garbled).split('\n').length, '这里的字读不出来。把文件另存一遍，编码选 UTF-8。');

  const errors = [];
  const bad = (line, why) => { errors.push({ line, text: why }); };
  const rows = cleanRows(text, bad);
  const { head, top, end, rest } = readHead(rows, bad);
  const facts = checkHead(head, top, bad);
  const sections = readSections(rest, end, bad);
  const rowsOf = (title) => sections[title]?.rows || [];
  const { seats, vague } = readSeats(rowsOf('谁上'), bad);
  const { steps, loose } = readSteps(rowsOf('怎么配合'), seats, bad);
  for (const step of steps) checkWho(step, seats, vague, bad);
  if (steps.length) {
    checkOrder(steps, seats, sections.怎么配合.line, bad);
    for (const seat of seats) {
      if (steps.some((s) => s.who.includes(seat.name)) || loose.includes(seat.name)) continue;
      bad(seat.line, `「${cut(seat.name)}」没有用到。在「怎么配合」里安排一步，或者把这一行删掉。`);
    }
  }
  const stops = readStops(rowsOf('什么时候停'), steps, loose, bad);

  const found = { errors: byLine(errors), plan: null, name: head.name?.value || '', nameLine: head.name?.line ?? top };
  if (errors.length) return found;
  const keyOf = (name) => seats.find((s) => s.name === name).key;
  found.plan = {
    v: 1,
    ...facts,
    seats: seats.map(({ key, name, does, clones, prefer, differs, pack }) => ({ key, name, does, clones, prefer, differs: differs && keyOf(differs), pack })),
    steps: steps.map((s) => ({
      n: s.n,
      do: s.do,
      seats: s.do === 'ok' ? [] : s.who.map(keyOf),
      say: s.say.map((row) => row.text).join('\n').trim(),
      ...(s.do === 'each' ? { from: s.from, to: s.to } : {}),
      ...(s.do === 'check' ? { to: s.to } : {}),
    })),
    stops,
  };
  return found;
}

// 一行一行拆开，两头空格去掉。代码块整块拿掉、HTML 标签抠掉再往下读，同一处不会再报一遍「看不懂」
function cleanRows(text, bad) {
  const rows = text.split('\n').map((raw, i) => ({ line: i + 1, text: raw.trim() }));
  const first = rows.find((r) => r.text).line;
  const drop = new Set();
  let open = 0;
  for (const row of rows) {
    if (!FENCE.test(row.text)) continue;
    drop.add(row.line);
    if (open) {
      // 整份文件包在一个代码块里（从说明里连框一起复制的）：只拿掉头尾两行，里面照读
      if (open !== first) for (let n = open; n < row.line; n++) drop.add(n);
      open = 0;
      continue;
    }
    bad(row.line, row.line === first
      ? '整份文件被 ``` 框住了。把头尾这两行 ``` 删掉，文件直接从 --- 开始。'
      : '文件里不能带代码。把 ``` 和它框住的内容删掉，要交代的事用话写。');
    if (row.text.split('```').length <= 2) open = row.line; // 一行里开头收尾都有的，不往下找
  }
  const kept = rows.filter((r) => !drop.has(r.line));
  for (const row of kept) {
    const tag = row.text.match(HTML);
    if (tag) {
      bad(row.line, `文件里不能带 HTML 标签，把「${cut(tag[0])}」删掉，只留文字。`);
      row.text = row.text.replace(HTML, '').trim();
    }
    const link = [...row.text.matchAll(/\b([a-z][a-z0-9+.-]{0,20}):\/\//gi)].find((m) => m[1].toLowerCase() !== 'https');
    if (link) bad(row.line, `链接只能用 https:// 开头的，这里写的是「${link[0]}」。换成 https:// 的，没有就删掉。`);
  }
  return kept;
}

// 开头两条 --- 中间的几行。top 是开头那条，end 是收尾那条，rest 是后面的正文
function readHead(rows, bad) {
  const isRule = (row) => /^-{3,}$/.test(row?.text || '');
  const head = {};
  let i = rows.findIndex((r) => r.text);
  if (i < 0) i = rows.length;
  const top = rows[i]?.line ?? 1;
  let end = top;
  const opened = isRule(rows[i]);
  if (opened) i++;
  else bad(top, '最前面要有一行 ---。「阵型」「难在哪」这几行，写在两条 --- 中间。');
  for (; ; i++) {
    const row = rows[i];
    if (!row || row.text.startsWith('#')) {
      if (opened) bad(top, '开头那几行写完，要再加一行 --- 收尾，然后才是「## 谁上」。');
      break;
    }
    if (isRule(row)) {
      end = row.line;
      i++;
      break;
    }
    if (!row.text) continue;
    const m = row.text.match(/^([^:：]*)[:：](.*)$/);
    const field = m && FIELDS.find((f) => f.label === m[1].trim());
    if (!field) bad(row.line, `看不懂「${cut(row.text)}」。两条 --- 中间，一行写一个「名字: 内容」，名字只能是：${FIELDS.map((f) => f.label).join('、')}。`);
    else if (head[field.key]) bad(row.line, `「${field.label}」写了两遍，留一行就行。`);
    else head[field.key] = { line: row.line, value: m[2].trim() };
  }
  return { head, top, end, rest: rows.slice(i) };
}

// 「一句话 https://…」拆成话和链接
function splitLink(value) {
  const m = value.match(LINK);
  return m ? { text: squash(value.replace(m[0], ' ')), url: m[1] } : { text: value, url: null };
}

function checkHead(head, top, bad) {
  const missing = FIELDS.filter((f) => !head[f.key]);
  if (missing.length) {
    bad(top, `开头少了${missing.map((f) => `「${f.label}」`).join('')}。写在两条 --- 中间，一样一行，写成「名字: 内容」。${missing.map((f) => `「${f.label}」${f.hint}`).join('；')}。`);
  }
  for (const { key, label, max, hint } of FIELDS) {
    const row = head[key];
    if (!row) continue;
    if (!row.value) bad(row.line, `「${label}」后面是空的。这里${hint}。`);
    else if (max && len(row.value) > max) bad(row.line, `「${label}」最多 ${max} 个字，现在有 ${len(row.value)} 个，要去掉 ${len(row.value) - max} 个。`);
  }
  const value = (key) => head[key]?.value || '';

  const name = value('name');
  if (name && !goodName(name)) {
    bad(head.name.line, `「${cut(name)}」不能当名字。只能用中文、英文字母、数字，不能有空格和符号，最多 ${MAX_NAME} 个字（现在 ${len(name)} 个）。全是英文和数字的，最多 ${MAX_LATIN} 个，中间可以加连字符。`);
  } else if (name && takenWord(name)) {
    bad(head.name.line, `「${name}」是命令或者电脑自己要用的词，不能当名字，换一个。`);
  }

  const kind = KINDS.find((k) => tight(k) === tight(value('kind')));
  if (value('kind') && !kind) bad(head.kind.line, `「类别」里没有「${cut(value('kind'))}」，只能从这四个里选一个：${KINDS.join('、')}。`);

  const proof = splitLink(value('proof'));
  proof.text = proof.text.replace(/^没比过[。.]$/, '没比过');
  // 链接不是 https 的已经报过了
  if (proof.text && !proof.url && proof.text !== '没比过' && !proof.text.includes('://')) bad(head.proof.line, '「依据」要在话后面带上链接（https:// 开头）。没有就写「没比过」，不丢人。');
  const from = splitLink(value('from'));
  for (const [key, label, got] of [['proof', '依据', proof], ['from', '来自', from]]) {
    if (got.url && !got.text) bad(head[key].line, `「${label}」不能只有链接，在链接前面写一句话。`);
  }
  return { name, hard: value('hard'), line: value('line'), use: value('use'), avoid: value('avoid'), gain: value('gain'), proof, kind, from };
}

// 三节正文：标题 → { line, rows }
function readSections(rows, headEnd, bad) {
  const sections = {};
  let now = null;
  for (const row of rows) {
    if (!row.text) continue;
    const title = squash(row.text).match(/^(#+) ?(.*?) ?[:：]?$/);
    if (title) {
      const known = Object.hasOwn(SECTIONS, title[2]);
      if (!known) bad(row.line, `看不懂标题「${cut(row.text)}」。只能有这三个：${SECTION_LIST}，别的标题和它下面的内容要删掉。`);
      else if (title[1] !== '##') bad(row.line, `标题前面要正好两个 #，写成「## ${title[2]}」。`);
      else if (sections[title[2]]) bad(row.line, `「${title[2]}」写了两遍，合成一节。`);
      now = known ? (sections[title[2]] ??= { line: row.line, rows: [] }) : { rows: [] }; // 不认得的标题下面那些行，跟着标题报一次就够了
    } else if (now) now.rows.push(row);
    else bad(row.line, `看不懂「${cut(row.text)}」。开头以后只能写这三节：${SECTION_LIST}，这一行要删掉，或者放进其中一节。`);
  }
  let near = headEnd;
  for (const [title, how] of Object.entries(SECTIONS)) {
    if (!sections[title]) {
      bad(near, `后面少了「## ${title}」这一节。${how}`);
      continue;
    }
    near = sections[title].line;
    if (!sections[title].rows.length) bad(near, `「${title}」下面是空的。${how}`);
  }
  return sections;
}

// vague：有人的名字没读出来（或者一个人都没有），后面就不报「没有这个人」
function readSeats(rows, bad) {
  const seats = [];
  let vague = false;
  for (const row of rows) {
    const text = squash(row.text);
    const m = text.match(/^(?:[-*] ?)?([^:：]*)[:：](.*)$/);
    const name = m?.[1].trim();
    if (!name) {
      bad(row.line, `看不懂「${cut(text)}」。${SECTIONS.谁上}`);
      vague = true;
      continue;
    }
    if (/[ 、，,]/.test(name)) bad(row.line, `名字「${cut(name)}」里不能有空格、顿号、逗号，不然分不清是几个人。`);
    else if (name === '你') bad(row.line, '「你」留给你自己点头用，给这个 AI 换个名字。');
    else if (len(name) > MAX_NAME) bad(row.line, `名字最多 ${MAX_NAME} 个字，「${cut(name)}」有 ${len(name)} 个。`);
    const [job, ...more] = m[2].replace(/。$/, '').split(/[，,、；;]/).map((s) => s.trim());
    const seat = { line: row.line, name, does: DOES.get(job) ?? null, clones: false, prefer: null, differs: null, pack: null };
    if (!job) bad(row.line, `冒号后面要写做什么，只能是：${DOES_LIST}。`);
    else if (!seat.does) bad(row.line, `不认得「${cut(job)}」。做什么只能是：${DOES_LIST}。`);
    const once = (key, value, words) => {
      if (seat[key]) bad(row.line, `「${words}」只能写一个。`);
      seat[key] = value;
    };
    for (const extra of more.filter(Boolean)) {
      const engine = extra.match(/^最好是 ?(.+)$/)?.[1];
      const other = extra.match(/^最好和 ?(.+?) ?不同家$/)?.[1];
      const pack = extra.match(/^挂 ?(.+)$/)?.[1];
      if (extra === '带分身') seat.clones = true;
      else if (pack && !isFormationName(pack)) bad(row.line, `「挂」后面要写装好的那一套的名字，比如「挂 superpowers」。「${cut(pack)}」不像一个名字。`);
      else if (pack) once('pack', pack, '挂');
      else if (other) once('differs', other, '最好和谁不同家');
      else if (engine && ENGINES.has(tight(engine))) once('prefer', ENGINES.get(tight(engine)), '最好是');
      else if (engine) bad(row.line, `没有「${cut(engine)}」这一家。「最好是」后面只能写：Codex、Claude Code、Antigravity、DeepSeek Harness。`);
      else bad(row.line, `不认得「${cut(extra)}」。后面只能加这几种：带分身、最好是 Codex、最好是 Claude Code、最好是 Antigravity、最好是 DeepSeek Harness、最好和甲不同家（甲换成那个人的名字）、挂 superpowers（换成你装好的那一套的名字）。`);
    }
    if (seat.clones && seat.prefer && seat.prefer !== 'claude') bad(row.line, '现在只有 Claude Code 能带分身，「最好是」那几个字删掉，或者不带分身。');
    if (seat.pack && seat.does && seat.does !== 'write') bad(row.line, `只有「写代码」的人能挂外面的 harness，把「挂 ${seat.pack}」删掉，或者写到「写代码」的人那一行。`);
    else if (seat.pack && seat.prefer && seat.prefer !== 'claude') bad(row.line, `现在只有 Claude Code 挂得了外面的 harness，「最好是」那几个字删掉，或者不挂 ${seat.pack}。`);
    if (seats.some((s) => s.name === name)) bad(row.line, `「谁上」里有两个「${cut(name)}」，给其中一个换个名字。`);
    else seats.push(seat);
  }
  if (seats.length > MAX_SEATS) bad(seats[MAX_SEATS].line, `最多 ${MAX_SEATS} 个人，现在有 ${seats.length} 个。`);
  const count = {};
  for (const seat of seats) {
    if (seat.does) {
      const n = (count[seat.does] = (count[seat.does] || 0) + 1);
      seat.key = SEAT_KEY[seat.does] + (n > 1 ? n : '');
    }
    if (!seat.differs) continue;
    if (seat.differs === seat.name) bad(seat.line, `「最好和${cut(seat.name)}不同家」写的是自己，要换成另一个人的名字。`);
    else if (!vague && !seats.some((s) => s.name === seat.differs)) {
      bad(seat.line, `「谁上」里没有「${cut(seat.differs)}」。「最好和谁不同家」只能写这里有的人：${seats.map((s) => cut(s.name)).join('、')}。`);
    }
  }
  return { seats, vague: vague || !seats.length };
}

// 一步写的是什么。看不懂返回 null
function readAction(body, known) {
  const check = body.match(CHECK_RE);
  if (check) return { do: 'check', to: Number(check[1]) };
  const each = body.match(EACH_RE);
  if (each) return { do: 'each', from: Number(each[1]), to: Number(each[2]) };
  for (const action of LONGEST_FIRST) {
    const m = body.match(action.re);
    const who = m ? m[1].split(/[、，,]/).map((s) => s.trim()).filter(Boolean) : [];
    if (!who.length) continue;
    // 人名和动作之间没空格的（「甲写」），人名都对得上才算
    if (who.every(known) || (m[2] && !who.some((name) => name.includes(' ')))) return { do: action.do, who };
  }
  return null;
}

function unknownStep(body) {
  if (/^验收/.test(body)) return `看不懂「${cut(body)}」。验收这一步要整行写成「验收，没过就回第 1 步」。`;
  if (/^每一件/.test(body)) return `看不懂「${cut(body)}」。这一步要整行写成「每一件都走第 2 到 4 步」，数字换成「拆单」后面的那几步。`;
  return `不认得「${cut(body)}」。一步要写「谁 做什么」，中间空一格，做什么只能是：${ACTIONS.map((a) => a.words).join('、')}。不写谁的只有两种：「验收，没过就回第 1 步」「每一件都走第 2 到 4 步」。`;
}

// loose：没看懂的那些行，连在一起
function readSteps(rows, seats, bad) {
  const steps = [];
  let loose = '';
  let last = null; // > 开头的话跟着哪一步
  const known = (name) => name === '你' || seats.some((s) => s.name === name);
  for (const row of rows) {
    const said = row.text.match(/^[>＞](.*)$/);
    if (said) {
      if (last) last.say.push({ line: row.line, text: said[1].trim() });
      else bad(row.line, '「>」开头的话要写在某一步下面。先写「1. 谁 做什么」，再写它。');
      continue;
    }
    const text = squash(row.text);
    const m = text.match(/^(\d{1,3}) ?[.．、)）] ?(.*)$/);
    const body = (m ? m[2] : text.replace(/^[-*] ?/, '')).replace(/ ?[。.]$/, '');
    const action = readAction(body, known);
    if (!action) loose += body + '\n';
    const n = steps.length + 1;
    if (!m && !action) {
      bad(row.line, `看不懂「${cut(text)}」。一步写成「${n}. 谁 做什么」；想多交代几句，写在那一步下面，每行用「>」开头。`);
      last = { say: [] };
      continue;
    }
    last = { line: row.line, n, do: null, who: [], say: [], ...action };
    steps.push(last);
    if (!m) bad(row.line, `前面少了数字，写成「${n}. ${cut(body, 40)}」。`);
    else if (Number(m[1]) !== n) bad(row.line, `步骤的数字要从 1 连着数，这里应该是 ${n}，现在写的是 ${m[1]}。`);
    if (!action) bad(row.line, unknownStep(body));
  }
  if (steps.length > MAX_STEPS) bad(steps[MAX_STEPS].line, `最多 ${MAX_STEPS} 步，现在有 ${steps.length} 步。`);
  for (const step of steps) {
    const size = step.say.reduce((sum, s) => sum + len(s.text), 0);
    if (size > MAX_SAY) bad(step.say[0].line, `一步下面的话最多 ${MAX_SAY} 个字，现在有 ${size} 个，要去掉 ${size - MAX_SAY} 个。`);
  }
  return { steps, loose };
}

// 这一步交给的人对不对得上「谁上」
function checkWho({ line, do: kind, who }, seats, vague, bad) {
  const action = ACTIONS.find((a) => a.do === kind);
  if (!action) return; // 没看懂的，还有验收、每一件都走：没有人
  const { words, needs, clones } = action;
  if (kind === 'ok') {
    if (who.join() !== '你') bad(line, '只有你自己能点头，写成「你 点头」。');
    return;
  }
  for (const name of new Set(who)) {
    const seat = seats.find((s) => s.name === name);
    if (name === '你') bad(line, `「你」只能点头。「${words}」要交给「谁上」里的人。`);
    else if (!seat) {
      if (!vague) bad(line, `「谁上」里没有「${cut(name)}」，只有：${seats.map((s) => cut(s.name)).join('、')}。几个人之间用顿号隔开。`);
    } else if (needs && seat.does && seat.does !== needs) {
      bad(line, `「${cut(name)}」在「谁上」里是「${doesLabel(seat.does)}」，不能「${words}」。换一个「${doesLabel(needs)}」的人来，没有就在「谁上」里加一个。`);
    } else if (clones && seat.does && !seat.clones) {
      bad(line, `「${cut(name)}」没有带分身，不能「${words}」。在「谁上」里写成「- ${cut(name)}：写代码，带分身」。`);
    }
  }
  if (kind === 'race') {
    if (who.length < 2 || new Set(who).size < who.length) bad(line, '「各写一份」要两个以上不同的人，比如「甲、乙 各写一份」。');
  } else if (who.length > 1) {
    bad(line, SOLO_WRITES.includes(kind)
      ? `「${words}」只能交给一个人。想让几个人都写，写成「甲、乙 各写一份」，下一步「挑一份」。`
      : `「${words}」只能交给一个人。`);
  }
}

// 哪一步前面要有哪一步
function checkOrder(steps, seats, sectionLine, bad) {
  const clear = (list) => list.every((s) => s.do);
  const at = (kind) => steps.findIndex((s) => s.do === kind);
  const [split, each, check] = [at('split'), at('each'), at('check')];
  const seatOf = (name) => seats.find((s) => s.name === name);
  let writer = null;
  steps.forEach((s, i) => {
    const before = steps.slice(0, i);
    if (before.some((b) => b.do === 'pick')) return; // 挑完就结束，后面的已经叫人删掉了
    const [prev, next] = [steps[i - 1], steps[i + 1]];
    const had = (...kinds) => !clear(before) || before.some((b) => kinds.includes(b.do));
    if (SOLO_WRITES.includes(s.do) && seatOf(s.who[0])?.does === 'write') {
      writer ??= s.who[0];
      if (s.who[0] !== writer) bad(s.line, `一个阵型里只能有一个人写，前面已经是「${cut(writer)}」在写。想让几个人都写，写成「甲、乙 各写一份」，下一步「挑一份」。`);
    }
    if (s.do === 'review' && !had(...WRITES)) bad(s.line, '「审」前面要先有人写。把「写」的那一步放到它前面。');
    if (s.do === 'fix' && !had('review')) bad(s.line, '「改」前面要先有人审。在它前面加一步「审」。');
    else if (s.do === 'fix' && writer && s.who.length === 1 && seatOf(s.who[0]) && s.who[0] !== writer) bad(s.line, `谁写的谁来改，这里写成「${cut(writer)} 改」。`);
    if (['race', 'split'].includes(s.do) && before.some((b) => SOLO_WRITES.includes(b.do))) bad(s.line, `「${s.do === 'race' ? '各写一份' : '拆单'}」前面不能先有人写。把它放到「写」的前面。`);
    if (s.do === 'race' && (!next || (next.do && next.do !== 'pick'))) bad(s.line, '「各写一份」后面要紧跟着一步「挑一份」，比如「裁判 挑一份」。');
    if (s.do === 'pick') {
      if (!had('race')) bad(s.line, '「挑一份」前面要先有一步「各写一份」，比如「甲、乙 各写一份」。');
      if (next) bad(next.line, '挑完就结束了，「挑一份」后面的步骤要删掉。');
    }
    if (s.do === 'ok' && (!prev || (prev.do && prev.do !== 'plan'))) bad(s.line, '「点头」要紧跟在「出图纸」后面，先有图纸才有东西可点头。');
    if (s.do === 'split' && i !== split) bad(s.line, '「拆单」只能有一次，这一步要删掉。');
  });

  const first = steps[split + 1];
  if (split >= 0 && first?.do && !['write', 'each', 'split'].includes(first.do)) bad(first.line, '拆出来的每一件，第一步必须是「写」，比如「甲 写」。');
  if (split >= 0 && each < 0 && clear(steps)) {
    bad(steps[split].line, first
      ? `有「拆单」，最后就要加一行「${steps.length + 1}. 每一件都走第 ${split + 2} 到 ${steps.length} 步」。`
      : '「拆单」后面要写每一件走的几步，第一步是「写」，最后一行写「每一件都走第几到几步」。');
  }
  if (each >= 0) {
    const { line, from, to } = steps[each];
    if (split < 0 || split > each) {
      if (clear(steps.slice(0, each))) bad(line, '「每一件都走」前面要先有一步「拆单」。');
    } else if (each === split + 1) bad(line, '「拆单」和这一行中间，要写每一件走的几步，第一步是「写」。');
    else if (from !== split + 2 || to !== each) bad(line, `这里应该写「每一件都走第 ${split + 2} 到 ${each} 步」，就是「拆单」和这一行中间的那几步。`);
    if (each < steps.length - 1) bad(line, '「每一件都走第几到几步」要放在最后，后面不能再有步骤。');
  }

  if (check >= 0 && clear(steps)) {
    if (steps.length !== 2 || check !== 1 || steps[0].do !== 'write') {
      bad(steps[check].line, '「验收，没过就回第 1 步」现在只能和一个人写搭配，整个阵型就两步：「1. 甲 写」「2. 验收，没过就回第 1 步」。');
    } else if (steps[1].to !== 1) bad(steps[1].line, '没过只能回第 1 步，写成「验收，没过就回第 1 步」。');
  }
  // 有审、挑一份、验收、拆单却没人写的，上面已经报过了
  if (clear(steps) && !steps.some((s) => [...WRITES, 'review', 'pick', 'check', 'split'].includes(s.do))) {
    bad(sectionLine, `至少要有一步是写的，不然什么也做不出来。写法有：${ACTIONS.filter((a) => WRITES.includes(a.do)).map((a) => `「${a.words}」`).join('')}。`);
  }
}

function readStops(rows, steps, loose, bad) {
  const has = (kind) => steps.some((s) => s.do === kind);
  const found = {};
  const seen = new Set();
  const lines = [];
  for (const row of rows) {
    const line = row.text.replace(/^[-*]\s*/, '');
    lines.push(line);
    const text = tight(line).replace(/。$/, '');
    const stop = STOPS.find((s) => (s.re ? s.re.test(text) : s.words === text));
    if (!stop) {
      bad(row.line, `不认得「${cut(line)}」。什么时候停只能写这几种：${STOPS.map((s) => s.words).join('、')}。数字可以换。`);
      continue;
    }
    if (seen.has(stop)) bad(row.line, `「${cut(line)}」和前面写过的重复了，留一行就行。`);
    seen.add(stop);
    const need = STOP_NEEDS[stop.needs];
    if (need && steps.length && !has(stop.needs) && !loose.includes(need.hint)) {
      bad(row.line, `这个阵型里没有「${need.words}」这一步，用不上「${cut(line)}」。把这一行删掉，或者在「怎么配合」里加上那一步。`);
    }
    if (!stop.re) continue;
    const n = Number(text.match(stop.re)[1]);
    if (n < stop.min || n > stop.max) bad(row.line, `「${cut(line)}」里的数只能是 ${stop.min} 到 ${stop.max}。`);
    found[stop.key] = n * (stop.unit || 1);
  }
  return {
    rounds: has('check') ? found.rounds ?? 4 : null,
    stale: found.stale ?? 2,
    items: has('split') ? found.items ?? 5 : null,
    budget: found.budget ?? null,
    lines,
  };
}

// ---------- 自带的和自己加的 ----------
const cache = new Map(); // 文件 → { mtimeMs, size, result }。页面几秒读一次，没变就不重读

function namesIn(dir) {
  try {
    return fs.readdirSync(dir).filter((name) => name.endsWith('.md') && !name.startsWith('.'));
  } catch {
    return []; // state/formations 不在是正常的
  }
}

// 用 lstat：快捷方式不跟过去，只认这一层里的普通文件
function filesIn(dir) {
  return namesIn(dir).flatMap((name) => {
    const file = path.join(dir, name);
    try {
      const st = fs.lstatSync(file);
      return st.isFile() ? [{ file, name, base: name.slice(0, -3), mtimeMs: st.mtimeMs, size: st.size }] : [];
    } catch {
      return [];
    }
  });
}

function readFile({ file, base, mtimeMs, size }) {
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === mtimeMs && hit.size === size) return hit.result;
  let result;
  if (size > READ_CAP) result = { errors: [{ line: 1, text: tooBig(size) }], plan: null };
  else {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return { errors: [{ line: 1, text: '这个文件打不开。看看是不是正被别的软件占着，或者没有权限读。' }], plan: null }; // 不记住，下次再试
    }
    result = parse(text);
    if (result.name && result.name !== base) {
      const mismatch = { line: result.nameLine, text: `文件名是「${cut(base)}」，「阵型」写的是「${cut(result.name)}」，两个要一样，改其中一个。` };
      result = { ...result, plan: null, errors: byLine([...result.errors, mismatch]) };
    }
  }
  cache.set(file, { mtimeMs, size, result });
  return result;
}

function readAll() {
  const plans = [];
  const broken = [];
  for (const [dir, mine] of [[builtinDir(), false], [mineDir(), true]]) {
    for (const f of filesIn(dir)) {
      const { plan, errors, nameLine } = readFile(f);
      if (!plan) broken.push({ file: f.name, errors });
      // 自己先加了，后来更新带来一个同名的：用自带的
      else if (plans.some((p) => p.name === plan.name)) broken.push({ file: f.name, errors: [{ line: nameLine, text: `自带的阵型里也有「${plan.name}」。把你这份去掉，或者换个名字。` }] });
      else plans.push({ ...structuredClone(plan), mine }); // 给一份新的，别人往上加东西不会改到记住的那份
    }
  }
  plans.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.mine - b.mine || (a.name < b.name ? -1 : 1));
  return { plans, broken };
}

export const listFormations = () => readAll().plans;
export const brokenFormations = () => readAll().broken;
export const formationNames = () => listFormations().map((p) => p.name);

export function getFormation(name) {
  const hit = listFormations().find((p) => p.name === name);
  if (!hit) return null;
  const { mine, ...plan } = hit;
  return plan;
}

export function readFormationText(name) {
  const hit = [...filesIn(builtinDir()), ...filesIn(mineDir())].find((f) => f.base === name && f.size <= READ_CAP);
  try {
    return hit ? fs.readFileSync(hit.file, 'utf8') : null;
  } catch {
    return null;
  }
}

const BUSY = { busy: '阵型正在改，稍后再试' };

export function addFormation(text) {
  const { errors, name, nameLine } = parse(text);
  if (!name) return { ok: false, errors };
  return C.withLock(mineDir(), () => {
    // Windows 和 Mac 的文件名不分大小写
    const taken = (dir) => namesIn(dir).some((n) => n.toLowerCase() === `${name}.md`.toLowerCase());
    const clash = taken(builtinDir()) ? `自带的阵型里已经有「${cut(name)}」了，换个名字。`
      : taken(mineDir()) ? `你已经加过「${cut(name)}」了。换个名字，或者先把原来那个去掉。` : null;
    const all = clash ? byLine([...errors, { line: nameLine, text: clash }]) : errors;
    if (all.length) return { ok: false, errors: all };
    const file = path.join(mineDir(), `${name}.md`);
    fs.mkdirSync(mineDir(), { recursive: true });
    C.writeTextAtomic(file, String(text));
    cache.delete(file);
    return { ok: true, name };
  }, BUSY);
}

// 按文件名找，读不懂的也能去掉
export function removeFormation(name) {
  return C.withLock(mineDir(), () => {
    const hit = filesIn(mineDir()).find((f) => f.base === name);
    if (!hit) return false;
    fs.mkdirSync(removedDir(), { recursive: true });
    const to = path.join(removedDir(), hit.name);
    renameRetry(hit.file, fs.existsSync(to) ? path.join(removedDir(), `${C.newId(name)}.md`) : to);
    cache.delete(hit.file);
    return true;
  }, BUSY);
}
