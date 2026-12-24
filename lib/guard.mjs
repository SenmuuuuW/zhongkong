// 只读命令行文本，不执行展开、别名或脚本。
import path from 'node:path';
import { insidePath, pathKey, platformName } from './platform.mjs';

const MAX_SCAN_DEPTH = 8;

function readCmdSubst(line, start, win) {
  const n = line.length;
  let depth = 1, q = '', i = start;
  for (; i < n; i++) {
    const ch = line[i], next = line[i + 1];
    if (q !== "'" && next && ((ch === '\\' && (!win || next === '"')) || (win && ch === '`'))) {
      i++;
      continue;
    }
    if (q) {
      if (ch === q) q = '';
    } else if (ch === '"' || ch === "'") {
      q = ch;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) return { body: line.slice(start, i), end: i };
    }
  }
  return { body: line.slice(start), end: n - 1 };
}

function readBacktick(line, start, inDoubleQuote) {
  const n = line.length;
  let body = '', i = start;
  for (; i < n; i++) {
    const ch = line[i], next = line[i + 1];
    if (ch === '\\' && next && (next === '`' || next === '\\' || next === '$' || (inDoubleQuote && next === '"'))) {
      body += next;
      i++;
    } else if (ch === '`') {
      return { body, end: i };
    } else {
      body += ch;
    }
  }
  return { body, end: n - 1 };
}

function readHereString(line, start, q) {
  const n = line.length;
  let p = start + 2;
  while (p < n && (line[p] === ' ' || line[p] === '\t')) p++;
  if (p >= n || (line[p] !== '\n' && !(line[p] === '\r' && line[p + 1] === '\n'))) return null;
  const bodyStart = line[p] === '\r' ? p + 2 : p + 1;
  let pos = bodyStart;
  while (pos <= n) {
    const nl = line.indexOf('\n', pos);
    const rawEnd = nl < 0 ? n : nl;
    const lineEnd = rawEnd > pos && line[rawEnd - 1] === '\r' ? rawEnd - 1 : rawEnd;
    if (pos + 2 <= lineEnd && line[pos] === q && line[pos + 1] === '@'
        && (pos + 2 === lineEnd || /[\s;|),]/.test(line[pos + 2]))) {
      const contentEnd = pos > bodyStart
        ? (line[pos - 1] === '\n' ? (pos - 2 >= bodyStart && line[pos - 2] === '\r' ? pos - 2 : pos - 1) : pos)
        : bodyStart;
      return { text: line.slice(bodyStart, contentEnd), end: pos + 1 };
    }
    if (nl < 0) break;
    pos = nl + 1;
  }
  return { text: line.slice(bodyStart), end: n - 1 };
}

function readHeredocDelim(line, start) {
  const n = line.length;
  let i = start;
  const stripTab = line[i] === '-';
  if (stripTab) i++;
  while (i < n && (line[i] === ' ' || line[i] === '\t')) i++;
  let delim = '', quoted = false;
  while (i < n) {
    const ch = line[i];
    if (ch === '\n' || ch === '\r' || ch === ' ' || ch === '\t' || ';|&<>()'.includes(ch)) break;
    if (ch === "'" || ch === '"') {
      quoted = true;
      const q = ch;
      i++;
      while (i < n && line[i] !== q && line[i] !== '\n' && line[i] !== '\r') {
        if (q === '"' && line[i] === '\\' && i + 1 < n && line[i + 1] !== '\n' && line[i + 1] !== '\r') i++;
        delim += line[i++];
      }
      if (i < n && line[i] === q) i++;
    } else if (ch === '\\') {
      quoted = true;
      i++;
      if (i < n && line[i] !== '\n' && line[i] !== '\r') delim += line[i++];
    } else {
      delim += ch;
      i++;
    }
  }
  return { delim, stripTab, quoted, nextIndex: i };
}

function consumeHeredocs(line, start, entries) {
  const n = line.length;
  let pos = start;
  for (const entry of entries) {
    const bodyStart = pos;
    let bodyEnd = n;
    while (pos <= n) {
      const nl = line.indexOf('\n', pos);
      const rawEnd = nl < 0 ? n : nl;
      const lineEnd = rawEnd > pos && line[rawEnd - 1] === '\r' ? rawEnd - 1 : rawEnd;
      let cmpStart = pos;
      if (entry.stripTab) while (cmpStart < lineEnd && line[cmpStart] === '\t') cmpStart++;
      if (lineEnd - cmpStart === entry.delim.length && line.startsWith(entry.delim, cmpStart)) {
        bodyEnd = pos > bodyStart
          ? (line[pos - 1] === '\n' ? (pos - 2 >= bodyStart && line[pos - 2] === '\r' ? pos - 2 : pos - 1) : pos)
          : bodyStart;
        pos = nl < 0 ? n : nl + 1;
        break;
      }
      if (nl < 0) {
        pos = n;
        break;
      }
      pos = nl + 1;
    }
    entry.body = line.slice(bodyStart, bodyEnd);
  }
  return pos;
}

function* segments(line, win) {
  const n = line.length;
  let words = [], word = '', quoted = '', started = false, wordQuoted = false;
  let heredocs = [], substs = [], openSubshell = 0, closeSubshell = 0, subshellDepth = 0;
  let skipNextWord = false;
  let lineSegs = [], pendingHeredocs = [];

  const finish = () => {
    if (started) {
      if (skipNextWord) skipNextWord = false;
      else words.push(word);
    }
    word = '';
    started = false;
    wordQuoted = false;
  };
  const pushSeg = (op) => {
    finish();
    if (words.length || heredocs.length || substs.length || openSubshell || closeSubshell) {
      lineSegs.push({ words, op, heredocs, substs, openSubshell, closeSubshell });
    }
    words = [];
    heredocs = [];
    substs = [];
    openSubshell = 0;
    closeSubshell = 0;
    skipNextWord = false;
  };
  const flushLine = () => {
    const out = lineSegs;
    lineSegs = [];
    return out;
  };

  for (let i = 0; i < n; i++) {
    const ch = line[i], next = line[i + 1];

    // 引号内部：批量跳过普通字符，确保长文本 O(n) 且极快
    if (quoted) {
      if (quoted === "'") {
        const end = line.indexOf("'", i);
        if (end < 0) {
          word += line.slice(i);
          break;
        }
        word += line.slice(i, end);
        quoted = '';
        i = end;
        continue;
      }
      // 双引号内部：处理转义、$(...)、反引号（非 win）和闭合 "
      if (next && ((ch === '\\' && (!win || next === '"') && /["\\$`\n]/.test(next)) || (win && ch === '`'))) {
        if (next !== '\n') word += next;
        i++;
      } else if (ch === '"') {
        quoted = '';
      } else if (ch === '$' && next === '(') {
        const sub = readCmdSubst(line, i + 2, win);
        substs.push(sub.body);
        word += line.slice(i, sub.end + 1);
        i = sub.end;
      } else if (!win && ch === '`') {
        const bt = readBacktick(line, i + 1, true);
        substs.push(bt.body);
        word += line.slice(i, bt.end + 1);
        i = bt.end;
      } else {
        const start = i;
        while (i + 1 < n) {
          const c = line[i + 1];
          if (c === '"' || c === '\\' || c === '$' || c === '`') break;
          i++;
        }
        word += line.slice(start, i + 1);
      }
      continue;
    }

    // 未引号：PowerShell here-string (@' ... '@ 或 @" ... "@)
    if (ch === '@' && (next === "'" || next === '"') && (!started || word.endsWith('='))) {
      const hs = readHereString(line, i, next);
      if (hs) {
        word += hs.text;
        started = true;
        wordQuoted = true;
        i = hs.end;
        continue;
      }
    }

    // 未引号：转义
    if (next && ((ch === '\\' && (!win || next === '"')) || (win && ch === '`'))) {
      if (next !== '\n') {
        word += next;
        started = true;
      }
      i++;
      continue;
    }

    // 未引号：引号开始
    if (ch === '"' || ch === "'") {
      quoted = ch;
      started = true;
      wordQuoted = true;
      continue;
    }

    // 未引号：命令替换 $(...) 与反引号 `...`
    if (ch === '$' && next === '(') {
      const sub = readCmdSubst(line, i + 2, win);
      substs.push(sub.body);
      word += line.slice(i, sub.end + 1);
      started = true;
      i = sub.end;
      continue;
    }
    if (!win && ch === '`') {
      const bt = readBacktick(line, i + 1, false);
      substs.push(bt.body);
      word += line.slice(i, bt.end + 1);
      started = true;
      i = bt.end;
      continue;
    }

    // 未引号：注释
    if (ch === '#' && !started && !win) {
      const nl = line.indexOf('\n', i + 1);
      if (nl < 0) break;
      i = nl - 1;
      continue;
    }

    // 未引号：进程替换 <(...) / >(...)
    if ((ch === '<' || ch === '>') && next === '(') {
      const sub = readCmdSubst(line, i + 2, win);
      substs.push(sub.body);
      word += line.slice(i, sub.end + 1);
      started = true;
      i = sub.end;
      continue;
    }

    // 未引号：heredoc << / <<- 与 here-string <<<
    if (ch === '<' && next === '<') {
      finish();
      if (line[i + 2] === '<') {
        i += 2;
        continue;
      }
      const { delim, stripTab, quoted: hdQuoted, nextIndex } = readHeredocDelim(line, i + 2);
      if (delim) {
        const entry = { delim, stripTab, quoted: hdQuoted, body: '' };
        heredocs.push(entry);
        pendingHeredocs.push(entry);
      }
      i = nextIndex - 1;
      continue;
    }

    // 未引号：重定向 > / >> / < / 2>&1 / &>（跳过重定向目标词，但不吞里面的 $(...)）
    if (ch === '>' || ch === '<' || (ch === '&' && next === '>')) {
      if (started && !wordQuoted && (/^\d+$/.test(word) || (win && word === '*'))) {
        word = '';
        started = false;
      } else {
        finish();
      }
      let p = i;
      if (ch === '&' && next === '>') {
        p += 2;
        if (line[p] === '>') p++;
      } else {
        p++;
        if (line[p] === ch || line[p] === '&' || (ch === '<' && line[p] === '>')) p++;
      }
      if (line[p - 1] === '&' && (line[p] === '-' || /\d/.test(line[p] || ''))) {
        if (line[p] === '-') p++;
        else while (p < n && /\d/.test(line[p])) p++;
      } else {
        skipNextWord = true;
      }
      i = p - 1;
      continue;
    }

    // 未引号：子 shell 括号（段首或关键字后的 ( 开启子 shell；Unix 未引号 ) 或已开启子 shell 的 ) 结束段）
    if (ch === '(' && !started && words.every((w) => SHELL_KEYWORDS.has(w))) {
      openSubshell++;
      subshellDepth++;
      continue;
    }
    if (ch === ')' && (!win || subshellDepth > 0)) {
      if (subshellDepth > 0) {
        closeSubshell++;
        subshellDepth--;
      }
      pushSeg(')');
      continue;
    }

    // 未引号：命令分隔符
    if (ch === ';' || ch === '\n' || ch === '|' || ch === '&') {
      const op = (ch === '|' || ch === '&') && ch === next ? ch + line[++i] : ch;
      pushSeg(op);
      if (ch === '\n') {
        if (pendingHeredocs.length) {
          const nextPos = consumeHeredocs(line, i + 1, pendingHeredocs);
          pendingHeredocs = [];
          i = nextPos - 1;
        }
        for (const seg of flushLine()) yield seg;
      } else if (!pendingHeredocs.length) {
        for (const seg of flushLine()) yield seg;
      }
      continue;
    }

    if (/\s/.test(ch)) {
      finish();
      continue;
    }

    // 普通未引号字符：批量读取加速
    const start = i;
    while (i + 1 < n) {
      const c = line[i + 1];
      if (c === '"' || c === "'" || c === '\\' || c === '$' || c === '`' || c === '@' || c === ';' || c === '\n' || c === '|' || c === '&' || c === '<' || c === '>' || c === ')' || /\s/.test(c)) break;
      i++;
    }
    word += line.slice(start, i + 1);
    started = true;
  }

  pushSeg('');
  for (const seg of flushLine()) yield seg;
}

const executable = (s) => path.win32.basename(s || '').toLowerCase().replace(/\.(exe|cmd|bat|ps1|com)$/, '');
const shell = /^(?:bash|sh|zsh|dash|ksh|pwsh|powershell|cmd)$/;
const download = /^(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)$/;
const risk = (kind, reason) => ({ kind, reason });

const SHELL_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'while', 'until', 'do', '!', '{']);
const ASSIGN_DECLS = new Set(['export', 'local', 'declare', 'typeset', 'readonly']);
const PS_DEL_SKIP_VALUE = new Set(['-erroraction', '-ea', '-warningaction', '-wa', '-informationaction', '-include', '-exclude', '-filter', '-stream', '-credential']);
const XARGS_VALUE_OPTS = new Set(['-n', '-L', '-l', '-P', '-I', '-i', '-J', '-d', '-s', '-E', '-e', '-a', '--max-args', '--max-lines', '--max-procs', '--replace', '--delimiter', '--max-chars', '--eof', '--arg-file']);
const FIND_VALUE_TESTS = new Set(['-name', '-iname', '-lname', '-ilname', '-path', '-ipath', '-wholename', '-iwholename', '-regex', '-iregex', '-type', '-xtype', '-user', '-uid', '-group', '-gid', '-perm', '-size', '-mtime', '-mmin', '-ctime', '-cmin', '-atime', '-amin', '-maxdepth', '-mindepth', '-newer', '-anewer', '-cnewer', '-fstype', '-inum', '-links', '-printf', '-fprint', '-fprint0', '-fls']);

function hasUnresolvedVar(s, win) {
  return /[$`]/.test(s) || (win && /%[^%]+%/.test(s));
}

function tryAssignment(words, startIdx, win, vars) {
  const rest = words.slice(startIdx);
  if (!rest.length) return false;

  // PowerShell：$name = 'literal' 或 $name='literal'
  if (win) {
    const first = rest[0];
    const eqInline = /^\$([a-zA-Z_]\w*)=(.*)$/s.exec(first);
    if (eqInline && rest.length === 1) {
      const key = eqInline[1].toLowerCase();
      const val = eqInline[2];
      if (hasUnresolvedVar(val, true)) vars.delete(key);
      else vars.set(key, val);
      return true;
    }
    const varOnly = /^\$([a-zA-Z_]\w*)$/.exec(first);
    if (varOnly && rest[1] === '=') {
      const key = varOnly[1].toLowerCase();
      if (rest.length === 3 && !hasUnresolvedVar(rest[2], true)) vars.set(key, rest[2]);
      else vars.delete(key);
      return true;
    }
  }

  let i = 0;
  let declared = false;
  if (ASSIGN_DECLS.has(rest[0])) {
    declared = true;
    i = 1;
    while (i < rest.length && /^-[a-zA-Z-]+$/.test(rest[i])) i++;
    if (i >= rest.length) return true;
  }

  const pairs = [];
  for (; i < rest.length; i++) {
    const m = /^([a-zA-Z_]\w*)=(.*)$/s.exec(rest[i]);
    if (m) {
      pairs.push([m[1], m[2]]);
    } else if (declared && /^[a-zA-Z_]\w*$/.test(rest[i])) {
      continue;
    } else {
      return false;
    }
  }
  if (!pairs.length && !declared) return false;
  for (const [name, val] of pairs) {
    if (hasUnresolvedVar(val, win)) vars.delete(name);
    else vars.set(name, val);
  }
  return true;
}

function stripShellPrefixes(words, win, current, resolve) {
  let i = 0;
  let cwd = current;
  while (i < words.length) {
    const before = i;
    const raw = words[i];
    if (SHELL_KEYWORDS.has(raw)) { i++; continue; }
    if (win && raw === '&' && i + 1 < words.length) { i++; continue; }
    if (/^[a-zA-Z_]\w*=/.test(raw) && i + 1 < words.length) { i++; continue; }
    const w = executable(raw);
    if (w === 'env') {
      i++;
      while (i < words.length && (words[i].startsWith('-') || /^[a-zA-Z_]\w*=/.test(words[i]))) {
        const opt = words[i++];
        if (opt === '--') break;
        if (['-C', '--chdir'].includes(opt) && i < words.length) cwd = resolve(cwd, words[i++]);
        else if (['-u', '--unset', '-S', '--split-string'].includes(opt) && i < words.length) i++;
      }
      continue;
    }
    if (w === 'time') {
      i++;
      while (i < words.length && words[i].startsWith('-')) {
        const opt = words[i++];
        if (opt === '--') break;
      }
      continue;
    }
    if (w === 'nohup' || w === 'builtin') {
      i++;
      if (words[i] === '--') i++;
      continue;
    }
    if (w === 'command') {
      i++;
      let queryOnly = false;
      while (i < words.length && words[i].startsWith('-')) {
        const opt = words[i++];
        if (opt === '--') break;
        if (/^-[a-zA-Z]*[vV][a-zA-Z]*$/.test(opt)) queryOnly = true;
      }
      if (queryOnly) return { skip: true, cwd };
      continue;
    }
    if (w === 'exec') {
      i++;
      while (i < words.length && words[i].startsWith('-')) {
        const opt = words[i++];
        if (opt === '--') break;
        if (opt === '-a' && i < words.length) i++;
      }
      continue;
    }
    if (w === 'nice') {
      i++;
      while (i < words.length && words[i].startsWith('-')) {
        const opt = words[i++];
        if (opt === '--') break;
        if ((opt === '-n' || opt === '--adjustment') && i < words.length) i++;
      }
      continue;
    }
    if (w === 'timeout') {
      i++;
      while (i < words.length && words[i].startsWith('-')) {
        const opt = words[i++];
        if (opt === '--') break;
        if (['-k', '--kill-after', '-s', '--signal'].includes(opt) && i < words.length) i++;
      }
      if (i < words.length) i++; // 跳过时长参数 N
      continue;
    }
    if (w === 'caffeinate') {
      i++;
      while (i < words.length && words[i].startsWith('-')) {
        const opt = words[i++];
        if (opt === '--') break;
        if ((opt === '-t' || opt === '-w') && i < words.length) i++;
      }
      continue;
    }
    if (w === 'zk-check') {
      // 和 zk-check 自己的读法一致：单号、可选的 --timeout、可省的「--」，剩下的是真命令；--seen 后面只是说明
      let j = i + 2;
      if (words[i + 1]?.startsWith('--')) {
        // 登记验收命令（zk-check --allow 名字 … <命令>）：选项都在命令前面，先后不限，带值的可以写成 --名=值。
        // --unprotected、--list 不带值，后面跟着的「--」或者程序名不能当成它的值跳过去
        for (j = i + 1; words[j]?.startsWith('--') && words[j] !== '--'; j++) {
          if (['--allow', '--disallow', '--auto', '--self', '--project', '--timeout'].includes(words[j])) j++;
        }
      } else if (words[j] === '--timeout') j += 2;
      else if (words[j]?.startsWith('--timeout=')) j++;
      if (words[j] === '--') j++;
      if (j < words.length && !words[j].startsWith('--')) {
        i = j;
        continue;
      }
      break;
    }
    if (i === before) break;
  }
  return { skip: false, index: i, cwd };
}

function gitRisk(args, cwd, resolve) {
  let i = 0;
  while (args[i]?.startsWith('-')) {
    const opt = args[i++];
    if (opt === '-C') cwd = resolve(cwd, args[i++]);
    else if (opt.startsWith('-C')) cwd = resolve(cwd, opt.slice(2));
    else if (['-c', '--git-dir', '--work-tree', '--namespace', '--config-env'].includes(opt)) i++;
  }
  const verb = args[i++];
  const rest = args.slice(i);
  const end = rest.indexOf('--');
  const flags = end < 0 ? rest : rest.slice(0, end);
  const short = (flag) => flags.some((a) => /^-[a-zA-Z]+$/.test(a) && a.includes(flag));
  const force = short('f') || flags.includes('--force');
  const copy = cwd && /(?:^|[\\/])\.zk-worktrees[\\/][^\\/]+(?:[\\/]|$)/.test(cwd);
  let reason;
  if (verb === 'push') {
    if (flags.includes('--mirror')) reason = '镜像推送可能覆盖或删除远端分支';
    else if (short('d') || flags.includes('--delete') || rest.some((a) => /^:[^:]/.test(a))) reason = '会删除远端分支';
    else if (force || flags.some((a) => /^--force-with-lease(?:=|$)/.test(a)) || rest.some((a) => a.startsWith('+'))) reason = '强制推送可能覆盖远端提交';
  } else if (verb === 'reset' && !copy && flags.includes('--hard')) reason = '硬重置会丢弃本地改动';
  else if (verb === 'clean' && !copy && force && !short('n') && !flags.includes('--dry-run')) reason = '会清除未跟踪的文件';
  else if (verb === 'branch' && (short('D') || (force && (short('d') || flags.includes('--delete'))))) reason = '会强制删除本地分支';
  else if (verb === 'stash' && ['clear', 'drop'].includes(rest[0])) reason = '会删除暂存的工作进度';
  else if (verb === 'restore' || verb === 'checkout') {
    const stagedOnly = verb === 'restore' && (flags.includes('--staged') || short('S')) && !flags.includes('--worktree') && !short('W');
    const paths = end < 0 ? rest : rest.slice(end + 1);
    if (!stagedOnly && paths.some((s) => ['.', './', '.\\', ':/'].includes(s))) reason = '会放弃整目录的改动';
  }
  return reason ? risk('git', reason) : null;
}

function isRecursiveDelete(cmd, args, win) {
  if (!(cmd === 'rm' || (win && ['remove-item', 'ri', 'rmdir', 'rd', 'del', 'erase'].includes(cmd)))) return false;
  const ps = win && ['remove-item', 'ri'].includes(cmd);
  const end = args.indexOf('--');
  const opts = end < 0 ? args : args.slice(0, end);
  return opts.some((a) => a === '--recursive'
    || (cmd === 'rm' && /^-[a-zA-Z]*[rR][a-zA-Z]*$/.test(a))
    || (ps && /^-r(?:ecurse)?(?::\$true)?$/i.test(a))
    || (win && !ps && /^\/[sqafp](?:\/[sqafp])*$/i.test(a) && /(?:^|\/)s(?:\/|$)/i.test(a)));
}

function deletionTargets(cmd, args, win) {
  if (!isRecursiveDelete(cmd, args, win)) return [];
  const ps = win && ['remove-item', 'ri'].includes(cmd);
  const end = args.indexOf('--');
  const targets = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (end >= 0 && i === end) continue;
    if (end >= 0 && i > end) { targets.push(a); continue; }
    if (ps) {
      const m = /^-(?:literal)?path:(.+)$/i.exec(a);
      if (m) { targets.push(m[1]); continue; }
      if (/^-(?:literal)?path$/i.test(a)) {
        if (args[i + 1] !== undefined) targets.push(args[++i]);
        continue;
      }
      if (PS_DEL_SKIP_VALUE.has(a.toLowerCase())) { i++; continue; }
    }
    if (a.startsWith('-') || (win && /^\/[sqafp](?:\/[sqafp])*$/i.test(a))) continue;
    targets.push(a);
  }
  return targets;
}

export function risky(command, { cwd, project, home, platform } = {}) {
  if (typeof command !== 'string' || !command.trim()) return null;
  const win = platformName(platform) === 'win';
  const p = win ? path.win32 : path.posix;
  const normal = (s) => pathKey(p.resolve(s), platform);
  const baseProject = typeof project === 'string' && project ? project : (typeof cwd === 'string' && cwd ? cwd : (win ? 'C:\\' : '/'));
  const root = normal(baseProject);
  const user = home && normal(home);
  const temp = win ? ['C:\\Windows\\Temp', user && p.join(user, 'AppData', 'Local', 'Temp')].filter(Boolean)
    : ['/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp'];

  function expandVars(raw, vars) {
    if (!vars || !vars.size || !raw.includes('$')) return raw;
    if (win) {
      return raw.replace(/\$(?:\{([a-zA-Z_]\w*)\}|([a-zA-Z_]\w*)(?![a-zA-Z0-9_:]))/g, (m, a, b) => {
        const key = (a || b).toLowerCase();
        return vars.has(key) ? vars.get(key) : m;
      });
    }
    return raw.replace(/\$(?:\{([a-zA-Z_]\w*)\}|([a-zA-Z_]\w*)(?![a-zA-Z0-9_]))/g, (m, a, b) => {
      const name = a || b;
      return vars.has(name) ? vars.get(name) : m;
    });
  }

  function resolve(base, raw, vars) {
    if (!raw) return null;
    let s = expandVars(raw, vars);
    s = s.replace(/^(?:~|\$HOME|\$\{HOME\})(?=[\\/]|$)/, () => user || '$HOME');
    if (win) {
      s = s.replace(/^(?:%USERPROFILE%|\$env:USERPROFILE)(?=[\\/]|$)/i, () => user || '$HOME')
        .replace(/^(?:%CD%|\$PWD)(?=[\\/]|$)/i, () => base || '$PWD')
        .replace(/^(?:%TE?MP%|\$env:TE?MP)(?=[\\/]|$)/i, () => user ? p.join(user, 'AppData', 'Local', 'Temp') : '$TEMP')
        .replace(/^\/([a-z])\//i, '$1:/');
    } else {
      s = s.replace(/^(?:\$PWD|\$\{PWD\})(?=\/|$)/, () => base || '$PWD')
        .replace(/^(?:\$TMPDIR|\$\{TMPDIR\})(?=\/|$)/, '/tmp');
    }
    if (/[$`]|^~|%[^%]+%/.test(s) || (!base && !p.isAbsolute(s))) return null;
    return normal(p.resolve(base || root, s));
  }

  const inTemp = (target) => temp.some((dir) => insidePath(target, dir, platform))
    || (!win && /^\/(?:private\/)?var\/folders\/[^/]+\/[^/]+\/T\/./.test(target));

  function deletion(base, raw, vars) {
    const target = resolve(base, raw, vars);
    if (!target) return risk('delete', '递归删除的路径含有无法确定的变量');
    if (target === p.parse(target).root || target === user || target === root || insidePath(root, target, platform)
        || (p.dirname(target) === root && ['*', '*.*'].includes(p.basename(target)))) {
      return risk('delete', '会递归删除根目录、用户文件夹或整个项目');
    }
    if (target.split(p.sep).includes('.git')) return risk('delete', '会递归删除 Git 的版本记录');
    if (insidePath(target, root, platform) || inTemp(target)) return null;
    return risk('delete', '会递归删除项目以外的文件');
  }

  // find 起点：在项目内（含项目根本身，但排除 .git）或系统临时目录子目录内不问；其余（含 /、~、项目外、未知变量）都问
  function findRootRisk(base, raw, vars) {
    const target = resolve(base, raw, vars);
    if (!target) return risk('delete', '删除的起点路径含有无法确定的变量');
    if (target === p.parse(target).root || target === user || insidePath(root, target, platform)) {
      return risk('delete', '会删除根目录、用户文件夹或项目以外的文件');
    }
    if (target.split(p.sep).includes('.git')) return risk('delete', '会删除 Git 的版本记录');
    if (target === root || insidePath(target, root, platform) || inTemp(target)) return null;
    return risk('delete', '会删除项目以外的文件');
  }

  function scan(line, initialCwd, initialVars, depth = 0) {
    if (depth > MAX_SCAN_DEPTH || !line) return null;
    let current = initialCwd;
    const cwdStack = [];
    const vars = new Map(initialVars);
    let pipedDownload = false;

    function checkCommand(words, op, segHeredocs, cmdBaseCwd) {
      const bindResolve = (b, r) => resolve(b, r, vars);
      const stripped = stripShellPrefixes(words, win, cmdBaseCwd, bindResolve);
      if (stripped.skip) return { hit: null, nextCwd: cmdBaseCwd, downloaded: false };
      const cmdCwd = stripped.cwd;
      const cmd = executable(words[stripped.index]);
      const args = words.slice(stripped.index + 1);
      if (!cmd) return { hit: null, nextCwd: cmdCwd, downloaded: false };

      if (pipedDownload && (shell.test(cmd) || ['iex', 'invoke-expression'].includes(cmd))) {
        return { hit: risk('system', '会直接执行从网上下载的内容') };
      }
      const downloaded = download.test(cmd);
      if (cmd === 'sudo') return { hit: risk('system', '会以管理员权限执行命令') };

      if (cmd === 'cd' || (win && ['set-location', 'chdir'].includes(cmd))) {
        const to = args.find((a) => !/^(?:--|-[PL]|\/d|-path|-literalpath)$/i.test(a));
        let nextCwd = cmdCwd;
        if (op === '&&' || op === ';' || op === '\n' || (win && op === '&')) {
          nextCwd = to === '-' && !win ? null : resolve(cmdCwd, to || home, vars);
        }
        return { hit: null, nextCwd, downloaded: false };
      }

      if (['iex', 'invoke-expression'].includes(cmd)
          && args.some((a) => /\b(?:irm|iwr|invoke-webrequest|invoke-restmethod|downloadstring|curl|wget)\b/i.test(a))) {
        return { hit: risk('system', '会直接执行从网上下载的内容') };
      }
      if ((cmd === 'eval' || cmd === 'source' || cmd === '.')
          && args.some((a) => /(?:\$\(|`|<\()\s*(?:curl|wget)\b/i.test(a))) {
        return { hit: risk('system', '会直接执行从网上下载的内容') };
      }

      if (shell.test(cmd)) {
        const isWinShell = ['cmd', 'pwsh', 'powershell'].includes(cmd);
        const opt = args.findIndex((s) => (isWinShell ? /^(?:-[a-z]*c|-command|\/c)$/i.test(s) : /^-[a-z]*c$/.test(s)));
        if (args.some((a) => /(?:\$\(|`|<\()\s*(?:curl|wget)\b/i.test(a))) {
          return { hit: risk('system', '会直接执行从网上下载的内容') };
        }
        if (opt >= 0 && args[opt + 1]) {
          const body = isWinShell ? args.slice(opt + 1).join(' ') : args[opt + 1];
          const nested = scan(body, cmdCwd, vars, depth + 1);
          if (nested) return { hit: nested };
        }
        for (const h of segHeredocs) {
          if (h.body) {
            const nested = scan(h.body, cmdCwd, vars, depth + 1);
            if (nested) return { hit: nested };
          }
        }
      }

      if (cmd === 'xargs') {
        let j = 0;
        while (j < args.length && args[j].startsWith('-')) {
          const opt = args[j++];
          if (opt === '--') break;
          if (XARGS_VALUE_OPTS.has(opt) && j < args.length) j++;
        }
        const subWords = args.slice(j);
        if (subWords.length) {
          const subStripped = stripShellPrefixes(subWords, win, cmdCwd, bindResolve);
          if (!subStripped.skip) {
            const subCmd = executable(subWords[subStripped.index]);
            const subArgs = subWords.slice(subStripped.index + 1);
            if (isRecursiveDelete(subCmd, subArgs, win)) {
              return { hit: risk('delete', '通过 xargs 递归删除，目标路径无法确定') };
            }
          }
          const subRes = checkCommand(subWords, '', [], cmdCwd);
          if (subRes.hit) return { hit: subRes.hit };
        }
      }

      if (cmd === 'find') {
        let j = 0;
        while (j < args.length && /^-(?:[HLPE]|O\d*|D)$/.test(args[j])) {
          const opt = args[j++];
          if (opt === '-D' && j < args.length) j++;
        }
        const roots = [];
        while (j < args.length && !args[j].startsWith('-') && args[j] !== '!' && args[j] !== '(') {
          roots.push(args[j++]);
        }
        if (!roots.length) roots.push('.');
        for (; j < args.length; j++) {
          const tok = args[j];
          if (FIND_VALUE_TESTS.has(tok)) { j++; continue; }
          if (tok === '-delete') {
            for (const r of roots) {
              const hit = findRootRisk(cmdCwd, r, vars);
              if (hit) return { hit };
            }
          } else if (['-exec', '-execdir', '-ok', '-okdir'].includes(tok)) {
            const execWords = [];
            j++;
            while (j < args.length && args[j] !== ';' && args[j] !== '+') execWords.push(args[j++]);
            if (execWords.length) {
              const subStripped = stripShellPrefixes(execWords, win, cmdCwd, bindResolve);
              if (!subStripped.skip) {
                const subCmd = executable(execWords[subStripped.index]);
                const subArgs = execWords.slice(subStripped.index + 1);
                if (isRecursiveDelete(subCmd, subArgs, win)) {
                  const targets = deletionTargets(subCmd, subArgs, win);
                  for (const t of targets) {
                    if (t.includes('{}')) {
                      for (const r of roots) {
                        const hit = findRootRisk(cmdCwd, r, vars);
                        if (hit) return { hit };
                      }
                    } else {
                      const hit = deletion(cmdCwd, t, vars);
                      if (hit) return { hit };
                    }
                  }
                } else {
                  const subRes = checkCommand(execWords, '', [], cmdCwd);
                  if (subRes.hit) return { hit: subRes.hit };
                }
              }
            }
          }
        }
      }

      if (cmd === 'git') {
        const git = gitRisk(args, cmdCwd, bindResolve);
        if (git) return { hit: git };
      }
      for (const target of deletionTargets(cmd, args, win)) {
        const hit = deletion(cmdCwd, target, vars);
        if (hit) return { hit };
      }
      if (cmd === 'npm' && args[0] === 'publish' && !args.includes('--dry-run')) {
        return { hit: risk('publish', '会发布 npm 包') };
      }
      if (cmd === 'gh') {
        if (args[0] === 'repo' && args[1] === 'delete') return { hit: risk('publish', '会删除远端仓库') };
        if (args[0] === 'release' && args[1] === 'delete') return { hit: risk('publish', '会删除已发布的版本') };
        if (args[0] === 'repo' && args[1] === 'edit' && args.some((s) => /^--visibility(?:=|$)/.test(s))) {
          return { hit: risk('publish', '会更改仓库的可见性') };
        }
      }
      if ((cmd === 'diskutil' && /^erase/i.test(args[0])) || /^mkfs(?:\.|$)/.test(cmd)
          || (cmd === 'dd' && args.some((a) => a.startsWith('of=/dev/')))
          || (win && ['format', 'diskpart'].includes(cmd))) {
        return { hit: risk('system', '可能擦除或覆盖磁盘数据') };
      }
      return { hit: null, nextCwd: cmdCwd, downloaded };
    }

    for (const seg of segments(line, win)) {
      for (let k = 0; k < seg.openSubshell; k++) cwdStack.push(current);

      for (const sub of seg.substs) {
        const hit = scan(sub, current, vars, depth + 1);
        if (hit) return hit;
      }

      if (seg.words.length) {
        let kwIdx = 0;
        while (kwIdx < seg.words.length && SHELL_KEYWORDS.has(seg.words[kwIdx])) kwIdx++;
        if (tryAssignment(seg.words, kwIdx, win, vars)) {
          pipedDownload = seg.op === '|' && pipedDownload;
        } else {
          const res = checkCommand(seg.words, seg.op, seg.heredocs, current);
          if (res.hit) return res.hit;
          current = res.nextCwd;
          pipedDownload = seg.op === '|' && (pipedDownload || res.downloaded);
        }
      } else {
        pipedDownload = seg.op === '|' && pipedDownload;
      }

      for (let k = 0; k < seg.closeSubshell; k++) {
        if (cwdStack.length) current = cwdStack.pop();
      }
    }
    return null;
  }

  return scan(command, normal(typeof cwd === 'string' && cwd ? cwd : baseProject), new Map(), 0);
}
