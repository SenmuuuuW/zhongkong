// 一个阵型的每个位置现在由谁上场：哪个职位、哪一家，没按阵型里写的「最好」来时说一句为什么。只看不派。
// 开局（lib/zk.mjs 的 runCmd）、重放（lib/replay-launch.mjs）、页面（lib/formation-run.mjs、lib/run-page.mjs）都用这一份。
import * as C from './core.mjs';
import * as P from './pause.mjs';
import * as R from './relay.mjs';
import * as Runs from './runs.mjs';
import { getPack, needText } from './packs.mjs';
import { commandAvailable } from './platform.mjs';
import * as Dsh from './deepseek.mjs';
import { leadBlocked, seatNow } from './zk.mjs';

// 阵型里的「做什么」→ 位置的叫法、哪几种干活方式的职位站得上、一个都没有时怎么说
const DOES = {
  write: { kind: 'writer', modes: ['write'], missing: '职位表里没有写代码的职位，去「团队」页加一个再来。' },
  review: { kind: 'reviewer', modes: ['review'], missing: '职位表里没有审查的职位，去「团队」页加一个再来。' },
  read: { kind: 'reader', modes: ['plan', 'read', 'consult'], missing: '职位表里没有出方案、做调研的职位，去「团队」页加一个再来。' },
};

// 没点名时谁站：约定的那个职位；它删掉了、改了干活方式，就找第一个站得上的
function defaultRole({ kind, modes }) {
  const fits = (role) => modes.includes(role?.mode);
  const role = C.findRole(Runs.DEFAULT_SEATS[kind]);
  return fits(role) ? role : C.loadRoles().find(fits) || null;
}
// 比试的裁判：默认审查的那个职位，没有就是 null
export const judgeRole = () => defaultRole(DOES.review);

// 这一家现在为什么派不了，能派就是空的
export function cannot(engine) {
  const pause = P.pauseState(engine);
  if (pause.window === 'off') return '它停用着';
  const down = R.cooldowns()[engine];
  if (down) return `它${down.reason}`;
  return pause.paused ? '它的额度快用完，暂停派活了' : '';
}

function installed(engine) {
  try {
    const cmd = C.loadConfig()[engine].command;
    return engine === 'deepseek' ? Dsh.installed(cmd, C.ZK_HOME) : commandAvailable(cmd, C.ZK_HOME);
  } catch {
    return false; // Windows 上找不到会抛错
  }
}

function castOne(plan, seat, role, { others, asked, ask }) {
  const own = role.engine;
  // 换到别家去之前还要看装没装
  const why = (engine) => ask(`cannot ${engine}`, () => cannot(engine)) || (engine === own || ask(`installed ${engine}`, () => installed(engine)) ? '' : '它没装好');
  const pick = (engine, more) => ({
    role, ...(asked ? { engine } : engine !== own ? { engine, auto: true } : {}),
    now: ask(`now ${role.id} ${engine}`, () => seatNow(role, engine)), note: '', blocked: '', ...more,
  });
  if (Runs.needsClaude(plan, seat.key)) {
    // 写的人换哪家由用户点名（--engine），没点名又不是 Claude Code 的不替他换，说清怎么办
    const engine = asked || (seat.key === 'writer' ? own : 'claude');
    if (!seat.pack) return pick(engine, { blocked: leadBlocked(role, engine, plan.name) });
    const hung = ask(`pack ${seat.pack}`, () => getPack(seat.pack));
    if (!hung) return pick(engine, { blocked: needText(seat.pack) });
    return pick(engine, {
      pack: { name: hung.name, version: hung.version },
      blocked: leadBlocked(role, engine, plan.name, Runs.needsClones(plan, seat.key) ? undefined : `挂着 ${hung.name} 写`),
    });
  }
  if (asked) return pick(asked);
  if (seat.prefer) {
    const want = C.ENGINE_NAME[seat.prefer];
    // 阵型可能是别人写的。「最好是」不能替用户同意按量付费。
    const no = seat.prefer === 'deepseek' && own !== 'deepseek' && !Dsh.inOrder(role.mode, C.loadConfig())
      ? '它不在这类活的接替名单里' : why(seat.prefer);
    if (!no) return pick(seat.prefer);
    const cast = pick(own);
    const note = cast.now.engine !== seat.prefer ? `想用 ${want}，${no}，先由 ${C.ENGINE_NAME[cast.now.engine]} 上`
      : cast.now.queued ? `想用 ${want}，${no}，要排队等它` : '';
    return { ...cast, note };
  }
  const cast = pick(own);
  const taken = seat.differs && others[seat.differs]?.now?.engine;
  if (!taken || cast.now.engine !== taken) return cast;
  const free = R.seatOrder(role.mode).find((e) => C.ENGINE_NAME[e] && e !== taken && !why(e));
  if (free) return pick(free);
  const other = plan.seats.find((s) => s.key === seat.differs)?.name;
  return { ...cast, note: `想和${other}不同家，现在只有 ${C.ENGINE_NAME[taken]} 能上` };
}

// 每个位置现在开打会是谁，按阵型里的先后：{ 位置: { role 职位, engine 这一局临时换的那家（没换就没有）, auto 这家是按「最好」挑的,
// now 真派出去会是谁 { engine, model, queued }, note 没按「最好」来的说明, blocked 为什么上不了场,
// pack 挂着的那套外面的 harness { name, version }（没挂、没装就没有）} }。没有职位站得上时 role 是 null。
// roles 是点了名的职位 { writer, reviewer, reader }；engine 是用户给写的人点了名的那家，只管 writer。
// same：比试用的，engine 管每一个写代码的位置，阵型里的「最好是哪家」「和甲不同家」对他们都不算数：比的是阵型，不能一边换了更强的 AI。
// seen 记着问过的，一次看好几个阵型时传同一个，不用每个位置都去翻一遍额度
export function castSeats(plan, { roles = {}, engine = null, same = false, seen = new Map() } = {}) {
  const ask = (key, fn) => {
    if (!seen.has(key)) seen.set(key, fn());
    return seen.get(key);
  };
  const out = {};
  // 要和谁不同家的，等那个人定了再挑
  for (const seat of [...plan.seats].sort((a, b) => !!a.differs - !!b.differs)) {
    const does = DOES[seat.does];
    const role = roles[does.kind] || ask(`role ${does.kind}`, () => defaultRole(does));
    out[seat.key] = role ? castOne(plan, seat, role, { others: out, asked: seat.key === 'writer' || (same && seat.does === 'write') ? engine : null, ask })
      : { role: null, now: null, note: '', blocked: does.missing };
  }
  return Object.fromEntries(plan.seats.map((s) => [s.key, out[s.key]]));
}

// 页面上开局，写的人要带分身、挂着外面的 harness 的，总是点名 Claude Code
export const pageCast = (plan, { roles, seen } = {}) => castSeats(plan, { roles, seen, engine: Runs.needsClaude(plan) ? 'claude' : null });

// 现在为什么开不了，能开就是空的
export const castBlocked = (cast) => Object.values(cast).map((s) => s.blocked).find(Boolean) || '';

// 存进局里的样子，见 lib/runs.mjs 开头
export function seatFields(cast) {
  const rows = Object.entries(cast);
  const notes = rows.filter(([, s]) => s.note).map(([key, s]) => [key, s.note]);
  return {
    seats: Object.fromEntries(rows.map(([key, s]) => [key, { role: s.role.id, ...(s.engine ? { engine: s.engine } : {}), ...(s.auto ? { auto: true } : {}), ...(s.pack ? { pack: s.pack } : {}) }])),
    ...(notes.length ? { seatNotes: Object.fromEntries(notes) } : {}),
  };
}

// 给页面的样子：阵型的每个位置带上 cast 和 note
export const castView = (plan, cast) => plan.seats.map((seat) => {
  const { role, now, note } = cast[seat.key];
  return { ...seat, cast: role ? { role: role.id, name: role.name, engine: now.engine, model: now.model, queued: !!now.queued } : null, note };
});
