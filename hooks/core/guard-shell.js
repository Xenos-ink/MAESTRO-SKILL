'use strict';

// P14g/P17g — the shell side of the product-code guard (hooks/core/guard.js).
// A HEURISTIC, not a parser of every shell language (master mission §6.9
// honest limits). It protects the MAIN agent, so it over-approximates: a
// false denial of an unusual harmless command is preferred to a missed write.
//
// Two passes read the same tables (command aliases, per-command argument
// rules, git subcommands that rewrite tracked files, wrappers whose inner
// command is scanned again):
//   segment pass  lexes the command line (quotes, separators, redirects,
//                 heredocs) and reads each simple command;
//   raw pass      (main agent only) first deletes every quote, backtick and
//                 caret, then lexes with heredoc bodies NOT skipped, so no
//                 lexer state (quotes, comments, heredocs, escapes) can hide
//                 a redirect or a write command from the scan.
// Interpreters such as `node -e` or `python -c` stay opaque.
//
// scanShell(command, {raw}) -> {selfRemove, targets}
//   selfRemove  in-session hook management other than the allowlisted
//               `maestro hooks status` / `maestro hooks install` (without
//               --advisory) (HOOK_SELF_REMOVE)
//   targets     write targets: path strings as written, or {abs: null, label}
//               for a write whose files cannot be named (git checkout <ref>)

const { patchPaths } = require('./guard-paths.js');

const PREFIX_WORDS = new Set(['sudo', 'env', 'command', 'exec', 'nohup', 'time', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', '!']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const PS_VARIABLE = /^\$[\w:]+$/; // `$x = <command>`
const MAESTRO_BIN = /^maestro(?:-skill)?(?:\.js|\.mjs|\.cmd|\.ps1|\.exe)?$/i;
const MAX_DEPTH = 8;

const own = (table, key) => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined);

// PowerShell and cmd aliases resolved to the command(s) whose rule applies.
// cp/mv/rm are read under both the GNU and the PowerShell rule (PowerShell
// maps them to Copy-Item, Move-Item, Remove-Item).
const ALIASES = {
  sc: 'set-content',
  ac: 'add-content',
  cp: ['cp', 'copy-item'],
  copy: 'copy-item',
  cpi: 'copy-item',
  rm: ['rm', 'remove-item'],
  del: 'remove-item',
  erase: 'remove-item',
  ri: 'remove-item',
  ren: 'rename-item',
  rni: 'rename-item',
  mv: ['mv', 'move-item'],
  mi: 'move-item',
  move: 'move-item',
  ni: 'new-item',
  si: 'set-item',
};

// Argument rules. `params`: options that take a value (PowerShell ones match
// by prefix, `-Dest` ~ `-Destination`, also `-Param:value`; GNU ones exactly,
// by unique `--long` prefix, `--opt=value`, and inside a short cluster such
// as `-vt DIR` or `-tDIR`). `targets`: the options whose values are written.
// `pos`: which positional arguments are written — 'all' always, 'first'/'last'
// only when no target option was given. `slash`: cmd switches (/H /J /D) are
// not arguments. `join`: an option whose values are joined to each target
// (New-Item -Path p -Name n writes p/n). `linkType`/`linkEnds`: when the
// item type names a link, both ends are written. PowerShell values are also
// split on ','.
const PS_PATH = ['-path', '-literalpath', '-pspath', '-lp'];
const PS_FILTERS = ['-filter', '-include', '-exclude'];
const GNU_DIR = ['-t', '--target-directory', '-S', '--suffix'];
const LINK_TYPE = /^(?:hard|sym|junc)/i;
const RULES = {
  tee: { pos: 'all' },
  rm: { pos: 'all' },
  ln: { params: GNU_DIR, targets: ['-t', '--target-directory'], pos: 'all' },
  mklink: { slash: true, pos: 'all' },
  truncate: { params: ['-s', '--size', '-r', '--reference'], pos: 'all' },
  cp: { params: GNU_DIR, targets: ['-t', '--target-directory'], pos: 'last' },
  mv: { params: GNU_DIR, targets: ['-t', '--target-directory'], pos: 'all' },
  install: {
    params: [...GNU_DIR, '-m', '--mode', '-o', '--owner', '-g', '--group'],
    targets: ['-t', '--target-directory'],
    pos: 'last',
  },
  'set-content': { ps: true, params: [...PS_PATH, '-value', '-encoding', '-stream', ...PS_FILTERS], targets: PS_PATH, pos: 'first' },
  'add-content': { ps: true, params: [...PS_PATH, '-value', '-encoding', '-stream', ...PS_FILTERS], targets: PS_PATH, pos: 'first' },
  'out-file': { ps: true, params: ['-filepath', ...PS_PATH, '-encoding', '-inputobject', '-width'], targets: ['-filepath', ...PS_PATH], pos: 'first' },
  'tee-object': { ps: true, params: ['-filepath', ...PS_PATH, '-variable', '-inputobject', '-encoding'], targets: ['-filepath', ...PS_PATH], pos: 'first' },
  'set-item': { ps: true, params: [...PS_PATH, '-value', ...PS_FILTERS], targets: PS_PATH, pos: 'first' },
  'new-item': {
    ps: true,
    params: [...PS_PATH, '-name', '-itemtype', '-type', '-value', '-target'],
    targets: PS_PATH,
    pos: 'first',
    join: '-name',
    linkType: ['-itemtype', '-type'],
    linkEnds: ['-value', '-target'],
  },
  'remove-item': { ps: true, params: [...PS_PATH, ...PS_FILTERS], targets: PS_PATH, pos: 'all' },
  'copy-item': { ps: true, params: [...PS_PATH, '-destination', ...PS_FILTERS], targets: ['-destination'], pos: 'last' },
  'move-item': { ps: true, params: [...PS_PATH, '-destination', ...PS_FILTERS], targets: [...PS_PATH, '-destination'], pos: 'all' },
  'rename-item': { ps: true, params: [...PS_PATH, '-newname'], targets: [...PS_PATH, '-newname'], pos: 'all' },
};

const pseudo = (label) => ({ abs: null, label });

// --- lexer -------------------------------------------------------------------

// Simple commands (arrays of words) and redirect targets of `text`. Quotes
// group and are removed ("a b" -> one word, re''move -> remove); backslashes
// stay literal (Windows paths). Outside quotes `; & | ( ) { }` and newlines
// end a command (`${name}` stays one word); heredoc bodies are skipped unless
// `raw`. Redirects: > >> >| &> &>> <> and >&file are writes; N> and *> take
// an fd prefix; >&N, >&- and < are not.
function lex(text, raw) {
  const commands = [[]];
  const redirects = [];
  const heredocs = [];
  let word = null;
  let quoted = false;
  let pending = null; // what the next word is: 'file' | 'skip' | 'heredoc'

  const flush = () => {
    if (word === null) return;
    if (pending === 'file') redirects.push(word);
    else if (pending === 'heredoc') heredocs.push(word);
    else if (pending !== 'skip') commands[commands.length - 1].push(word);
    word = null;
    quoted = false;
    pending = null;
  };
  const endCommand = () => {
    flush();
    if (commands[commands.length - 1].length) commands.push([]);
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== c) end += c === '"' && text[end] === '\\' ? 2 : 1;
      const body = text.slice(i + 1, end);
      word = (word || '') + (c === '"' ? body.replace(/\\(["\\$`])/g, '$1') : body);
      quoted = true;
      i = end;
    } else if (c === ' ' || c === '\t' || c === '\r') {
      flush();
    } else if (c === '\n') {
      endCommand();
      if (raw) heredocs.length = 0;
      while (heredocs.length) {
        const delim = heredocs.shift();
        let next = text.indexOf('\n', i + 1);
        for (;;) {
          const line = text.slice(i + 1, next < 0 ? text.length : next);
          i = next < 0 ? text.length : next;
          if (next < 0 || line.replace(/^\t+/, '').trim() === delim) break;
          next = text.indexOf('\n', i + 1);
        }
      }
    } else if (c === '$' && text[i + 1] === '{') {
      const end = text.indexOf('}', i);
      const stop = end < 0 ? text.length - 1 : end;
      word = (word || '') + text.slice(i, stop + 1);
      i = stop;
    } else if (c === '&' && text[i + 1] === '>') {
      flush();
      i += text[i + 2] === '>' ? 2 : 1;
      pending = 'file';
    } else if (';&|(){}'.includes(c)) {
      endCommand();
      if ((c === '&' || c === '|') && text[i + 1] === c) i++;
    } else if (c === '>' || c === '<') {
      if (word !== null && !quoted && /^(?:\d+|\*)$/.test(word)) word = null; // fd prefix
      flush();
      if (c === '<') {
        if (text.startsWith('<<<', i)) {
          pending = 'skip'; // here-string
          i += 2;
        } else if (text[i + 1] === '<') {
          pending = 'heredoc';
          i += text[i + 2] === '-' ? 2 : 1;
        } else if (text[i + 1] === '>') {
          pending = 'file'; // <> opens read-write
          i += 1;
        } else {
          pending = 'skip'; // input file: read only
        }
      } else {
        if (text[i + 1] === '>') i++;
        if (text[i + 1] === '|') i++;
        pending = 'file';
        if (text[i + 1] === '&') {
          i++;
          if (/[\d-]/.test(text[i + 1] || '')) {
            while (/[\d-]/.test(text[i + 1] || '')) i++;
            pending = null; // fd duplication (2>&1, >&-)
          }
        }
      }
    } else {
      word = (word || '') + c;
    }
  }
  flush();
  return { commands: commands.filter((cmd) => cmd.length), redirects };
}

// The text the raw pass reads: quotes, backticks (PowerShell escape) and
// carets (cmd escape) deleted, so `Set-`Content`, `ec^ho`, `it\'s` or an
// apostrophe in a comment cannot open or hide anything.
const flatten = (text) => text.replace(/[`'"^]/g, '');

// --- per-command rules ---------------------------------------------------------

const baseName = (w) => w.split(/[\\/]/).pop();
const commandName = (w) => baseName(w).toLowerCase().replace(/\.(?:exe|cmd|bat|com|ps1)$/, '');

// The params key that option `flag` names under `rule`, or undefined.
function paramKey(rule, flag) {
  const params = rule.params || [];
  if (rule.ps) return params.find((p) => p.startsWith(flag.toLowerCase()));
  if (params.includes(flag)) return flag;
  if (flag.startsWith('--') && flag.length > 2) return params.find((p) => p.startsWith('--') && p.startsWith(flag));
  return undefined;
}

// {named: {param: [values]}, positional: [...]} under `rule`.
function parseArgs(args, rule) {
  const named = {};
  const positional = [];
  const add = (key, value) => value !== undefined && (named[key] = named[key] || []).push(value);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--' && !rule.ps) {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (rule.slash && /^\/[a-z?]$/i.test(a)) continue;
    if (a.length < 2 || a[0] !== '-') {
      positional.push(a);
      continue;
    }
    const [, flag, inline] = /^(-[^:=]*)(?:[:=](.*))?$/s.exec(a);
    const key = paramKey(rule, flag);
    if (key) {
      add(key, inline !== undefined ? inline : args[++i]);
    } else if (!rule.ps && a[1] !== '-') {
      // A short-option cluster: the first value-taking letter takes the rest
      // of the word, or the next word (-vt DIR, -Dt DIR, -tDIR).
      for (let j = 1; j < a.length; j++) {
        if ((rule.params || []).includes(`-${a[j]}`)) {
          add(`-${a[j]}`, j + 1 < a.length ? a.slice(j + 1) : args[++i]);
          break;
        }
      }
    }
  }
  return { named, positional };
}

function ruleTargets(rule, args) {
  const { named, positional } = parseArgs(args, rule);
  const values = (keys) => (keys || []).flatMap((key) => named[key] || []);
  let out = values(rule.targets);
  if (rule.pos === 'all') out.push(...positional);
  else if (out.length === 0 && positional.length) out.push(rule.pos === 'first' ? positional[0] : positional[positional.length - 1]);
  const names = rule.join ? values([rule.join]) : [];
  if (names.length) out = out.length ? out.flatMap((p) => names.map((n) => `${p}/${n}`)) : names;
  if (rule.linkType && values(rule.linkType).some((t) => LINK_TYPE.test(t))) out.push(...values(rule.linkEnds), ...positional);
  return rule.ps ? out.flatMap((t) => t.split(',')) : out;
}

// `--in-place` and any GNU abbreviation of it (`--in-pl`), or `-i` in a cluster.
const sedInPlace = (t) => /^-[a-zA-Z]*i/.test(t) || (t.startsWith('--') && t.split('=')[0].length > 2 && '--in-place'.startsWith(t.split('=')[0]));
function sedTargets(args) {
  if (!args.some(sedInPlace)) return [];
  const positional = args.filter((t) => !t.startsWith('-'));
  const files = positional.slice(1);
  return files.length ? files : positional.slice(-1);
}

const ddTargets = (args) => args.filter((a) => /^of=/i.test(a)).map((a) => a.slice(3));
// `fsutil hardlink create <new> <existing>`: both ends.
const fsutilTargets = (args) => ((args[0] || '').toLowerCase() === 'hardlink' ? args.slice(2) : []);

// git subcommands that rewrite tracked files in the working tree.
function movesWorkTree(rest, createFlags) {
  if (rest.some((a) => a === '--' || a === '-f' || a === '--force' || a === '--discard-changes')) return true;
  for (let i = 0; i < rest.length; i++) {
    if (createFlags.includes(rest[i])) i++; // the new branch's name
    else if (rest[i] === '-' || !rest[i].startsWith('-')) return true; // a ref (or start point) to switch to
  }
  return false;
}
const GIT_WRITES = {
  apply: () => true,
  restore: () => true,
  checkout: (rest) => movesWorkTree(rest, ['-b', '-B', '--orphan']),
  switch: (rest) => movesWorkTree(rest, ['-c', '-C', '--create', '--force-create', '--orphan']),
  reset: (rest) => rest.some((a) => a === '--hard' || a === '--merge' || a === '--keep'),
  stash: (rest) => !['list', 'show'].includes(rest.find((a) => !a.startsWith('-'))),
};
const GIT_VALUE_OPTIONS = ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--attr-source'];

function gitTargets(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) i += GIT_VALUE_OPTIONS.includes(args[i]) ? 2 : 1;
  const sub = args[i];
  const writes = own(GIT_WRITES, sub);
  return writes && writes(args.slice(i + 1)) ? [pseudo(`git ${sub}`)] : [];
}

// Commands read by a function instead of a RULES entry.
const SPECIAL = { git: gitTargets, sed: sedTargets, dd: ddTargets, fsutil: fsutilTargets };

// Wrappers: the inner command line, null when there is none, or a pseudo
// target when the inner command cannot be read (fail closed).
function shInner(args) {
  const i = args.findIndex((a) => /^-[a-z]*c[a-z]*$/i.test(a));
  if (i < 0) return null;
  const rest = args.slice(i + 1);
  const s = rest.findIndex((a) => !/^[-+]/.test(a)); // skips `--` and other options
  return s >= 0 ? rest.slice(s).join(' ') : null;
}
function decodeEncodedCommand(b64) {
  const bad = pseudo('undecodable -EncodedCommand');
  if (typeof b64 !== 'string' || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return bad;
  const buf = Buffer.from(b64, 'base64');
  return buf.length % 2 === 0 ? buf.toString('utf16le') : bad;
}
function psInner(args) {
  for (let i = 0; i < args.length; i++) {
    const m = /^[-/]([a-z]+)$/i.exec(args[i]);
    if (!m) continue;
    const opt = m[1].toLowerCase();
    if ('command'.startsWith(opt)) return i + 1 < args.length ? args.slice(i + 1).join(' ') : null;
    if ('encodedcommand'.startsWith(opt) || opt === 'ec') return decodeEncodedCommand(args[i + 1]);
  }
  return null;
}
function cmdInner(args) {
  const i = args.findIndex((a) => /^\/[ckr]/i.test(a)); // /c, /k, /r, also glued: /c"..."
  if (i < 0) return null;
  const inner = [args[i].slice(2), ...args.slice(i + 1)].join(' ').trim();
  return inner === '' ? null : inner;
}
const WRAPPERS = { sh: shInner, bash: shInner, powershell: psInner, pwsh: psInner, cmd: cmdInner };

// --- hook management (HOOK_SELF_REMOVE) ------------------------------------------

const WORDS = (t) => t.split(/[\s;&|(){}<>=,]+/).filter(Boolean);
const HOOKS_ALLOWED = /^\s*(?:node(?:\.exe)?\s+)?(\S+)(?:\s+-[\w-]+)*\s+hooks\s+(?:status|install)((?:\s+[\w.,:=/+-]+)*)\s*$/i;

// True when `text` manages hooks in any way other than the allowlisted
// `maestro hooks status` and `maestro hooks install` (without --advisory).
// The text is normalized first (quotes, backticks, carets and backslash
// escapes removed); it then names the word `hooks` together with a maestro
// invocation (maestro, bin/maestro.js), a variable ($x, %X%) or xargs.
function hookManagement(text) {
  const plain = text.replace(/[`^'"]/g, '');
  const bare = plain.replace(/\\/g, '');
  if (!WORDS(bare).some((w) => w.toLowerCase() === 'hooks')) return false;
  const invoked = WORDS(plain).some((w) => MAESTRO_BIN.test(baseName(w))) || WORDS(bare).some((w) => MAESTRO_BIN.test(w));
  if (!invoked && !/[$%]/.test(bare) && !/\bxargs\b/i.test(bare)) return false;
  const m = HOOKS_ALLOWED.exec(plain);
  return !(m && MAESTRO_BIN.test(baseName(m[1])) && !/advisory|remove|restore/i.test(m[2]));
}

// --- scan ----------------------------------------------------------------------

function scanCommand(words, ctx, depth, raw) {
  let start = 0;
  for (;;) {
    const w = words[start];
    if (w !== undefined && (ASSIGNMENT.test(w) || PREFIX_WORDS.has(w.toLowerCase()))) start++;
    else if (w !== undefined && PS_VARIABLE.test(w) && words[start + 1] === '=') start += 2;
    else break;
  }
  words = words.slice(start);
  if (words.length === 0) return;
  const name = commandName(words[0]);
  const args = words.slice(1);
  const wrapper = own(WRAPPERS, name);
  if (wrapper) {
    const inner = wrapper(args);
    if (typeof inner === 'string') return scanText(inner, ctx, depth + 1, raw);
    if (inner) return void ctx.targets.push(inner);
  }
  if (name === 'apply_patch' || name === 'applypatch') return void (ctx.applyPatch = true);
  const special = own(SPECIAL, name);
  if (special) return void ctx.targets.push(...special(args));
  const ruleNames = [].concat(own(ALIASES, name) || name);
  for (const ruleName of ruleNames) {
    const rule = own(RULES, ruleName);
    if (rule) ctx.targets.push(...ruleTargets(rule, args));
  }
}

function scanText(text, ctx, depth, raw) {
  if (depth > MAX_DEPTH) {
    ctx.targets.push(pseudo('deeply nested shell wrapper'));
    return;
  }
  if (raw) text = flatten(text);
  if (hookManagement(text)) ctx.selfRemove = true;
  const { commands, redirects } = lex(text, raw);
  ctx.targets.push(...redirects);
  for (const words of commands) scanCommand(words, ctx, depth, raw);
}

// `raw` adds the raw pass (the guard asks for it for the main agent).
function scanShell(command, { raw = false } = {}) {
  const ctx = { selfRemove: false, applyPatch: false, targets: [] };
  scanText(command, ctx, 0, false);
  if (raw) scanText(command, ctx, 0, true);
  if (ctx.applyPatch) {
    // A shell/exec run of apply_patch writes every patch target in its text.
    const found = patchPaths(command);
    ctx.targets.push(...(found.length ? found : [pseudo('apply_patch')]));
  }
  return { selfRemove: ctx.selfRemove, targets: ctx.targets };
}

module.exports = { scanShell };
