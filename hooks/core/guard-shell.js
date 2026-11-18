'use strict';

// P14g — the shell side of the product-code guard (hooks/core/guard.js).
// A HEURISTIC, not a parser of every shell language (master mission §6.9
// honest limits): it lexes one command line (quotes, separators, redirects,
// heredocs), then reads each simple command through small tables — command
// aliases, per-command argument rules, git subcommands that rewrite tracked
// files, and wrappers whose inner command is scanned again
// (`sh|bash -c`, `cmd /c`, `powershell|pwsh -c`). Interpreters such as
// `node -e` or `python -c` stay opaque.
//
// scanShell(command) -> {selfRemove, targets}
//   selfRemove  the command runs `maestro hooks remove|restore` or
//               `hooks install --advisory` (HOOK_SELF_REMOVE)
//   targets     write targets: path strings as written, or {abs: null, label}
//               for a write whose files cannot be named (git checkout <ref>)

const { patchPaths } = require('./guard-paths.js');

const PREFIX_WORDS = new Set(['sudo', 'env', 'command', 'exec', 'nohup', 'time', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const MAESTRO_BIN = /^maestro(?:-skill)?(?:\.js|\.mjs|\.cmd|\.ps1|\.exe)?$/i;
const MAX_DEPTH = 8;

// PowerShell and cmd aliases resolved to the command whose rule applies.
const ALIASES = {
  sc: 'set-content',
  ac: 'add-content',
  copy: 'copy-item',
  cpi: 'copy-item',
  del: 'remove-item',
  erase: 'remove-item',
  ren: 'rename-item',
  mi: 'move-item',
  move: 'move-item',
  ni: 'new-item',
  si: 'set-item',
};

// Argument rules. `params`: options that take a value (PowerShell ones match
// by prefix, `-Dest` ~ `-Destination`; GNU ones exactly, also `-tDIR` and
// `--opt=value`). `targets`: the options whose values are written. `pos`:
// which positional arguments are written — 'all' always, 'first'/'last' only
// when no target option was given. PowerShell values are also split on ','.
const PS_FILTERS = ['-filter', '-include', '-exclude'];
const RULES = {
  tee: { pos: 'all' },
  rm: { pos: 'all' },
  truncate: { params: ['-s', '--size', '-r', '--reference'], pos: 'all' },
  cp: { params: ['-t', '--target-directory', '-S', '--suffix'], targets: ['-t', '--target-directory'], pos: 'last' },
  mv: { params: ['-t', '--target-directory', '-S', '--suffix'], targets: ['-t', '--target-directory'], pos: 'all' },
  install: {
    params: ['-t', '--target-directory', '-m', '--mode', '-o', '--owner', '-g', '--group', '-S', '--suffix'],
    targets: ['-t', '--target-directory'],
    pos: 'last',
  },
  'set-content': { ps: true, params: ['-path', '-literalpath', '-value', '-encoding', '-stream', ...PS_FILTERS], targets: ['-path', '-literalpath'], pos: 'first' },
  'add-content': { ps: true, params: ['-path', '-literalpath', '-value', '-encoding', '-stream', ...PS_FILTERS], targets: ['-path', '-literalpath'], pos: 'first' },
  'out-file': { ps: true, params: ['-filepath', '-literalpath', '-encoding', '-inputobject', '-width'], targets: ['-filepath', '-literalpath'], pos: 'first' },
  'set-item': { ps: true, params: ['-path', '-literalpath', '-value', ...PS_FILTERS], targets: ['-path', '-literalpath'], pos: 'first' },
  'new-item': { ps: true, params: ['-path', '-name', '-itemtype', '-type', '-value'], targets: ['-path'], pos: 'first' },
  'remove-item': { ps: true, params: ['-path', '-literalpath', ...PS_FILTERS], targets: ['-path', '-literalpath'], pos: 'all' },
  'copy-item': { ps: true, params: ['-path', '-literalpath', '-destination', ...PS_FILTERS], targets: ['-destination'], pos: 'last' },
  'move-item': { ps: true, params: ['-path', '-literalpath', '-destination', ...PS_FILTERS], targets: ['-path', '-literalpath', '-destination'], pos: 'all' },
  'rename-item': { ps: true, params: ['-path', '-literalpath', '-newname'], targets: ['-path', '-literalpath', '-newname'], pos: 'all' },
};

const pseudo = (label) => ({ abs: null, label });

// --- lexer -------------------------------------------------------------------

// Simple commands (arrays of words) and redirect targets of `text`. Quotes
// group and are removed ("a b" -> one word, re''move -> remove); backslashes
// stay literal (Windows paths). Outside quotes `; & | ( )` and newlines end a
// command; heredoc bodies are skipped. Redirects: > >> >| &> &>> <> and
// >&file are writes; N> and *> take an fd prefix; >&N, >&- and < are not.
function lex(text) {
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
    } else if (c === '&' && text[i + 1] === '>') {
      flush();
      i += text[i + 2] === '>' ? 2 : 1;
      pending = 'file';
    } else if (';&|()'.includes(c)) {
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

// --- per-command rules ---------------------------------------------------------

const baseName = (w) => w.split(/[\\/]/).pop();
const commandName = (w) => baseName(w).toLowerCase().replace(/\.(?:exe|cmd|bat|com|ps1)$/, '');

// {named: {param: [values]}, positional: [...]} under `rule`.
function parseArgs(args, rule) {
  const params = rule.params || [];
  const named = {};
  const positional = [];
  const add = (key, value) => value !== undefined && (named[key] = named[key] || []).push(value);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--' && !rule.ps) {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (a.length < 2 || a[0] !== '-') {
      positional.push(a);
      continue;
    }
    const [, flag, inline] = /^(-[^:=]*)(?:[:=](.*))?$/s.exec(a);
    const key = rule.ps
      ? params.find((p) => p.startsWith(flag.toLowerCase()))
      : params.find((p) => p === flag);
    if (key) add(key, inline !== undefined ? inline : args[++i]);
    else if (!rule.ps && a[1] !== '-' && params.includes(a.slice(0, 2))) add(a.slice(0, 2), a.slice(2)); // -tDIR
  }
  return { named, positional };
}

function ruleTargets(rule, args) {
  const { named, positional } = parseArgs(args, rule);
  const out = (rule.targets || []).flatMap((key) => named[key] || []);
  if (rule.pos === 'all') out.push(...positional);
  else if (out.length === 0 && positional.length) out.push(rule.pos === 'first' ? positional[0] : positional[positional.length - 1]);
  return rule.ps ? out.flatMap((t) => t.split(',')) : out;
}

function sedTargets(args) {
  if (!args.some((t) => /^-[a-zA-Z]*i/.test(t) || t.startsWith('--in-place'))) return [];
  const positional = args.filter((t) => !t.startsWith('-'));
  const files = positional.slice(1);
  return files.length ? files : positional.slice(-1);
}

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
const GIT_VALUE_OPTIONS = ['-C', '-c', '--git-dir', '--work-tree', '--namespace'];

function gitTargets(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) i += GIT_VALUE_OPTIONS.includes(args[i]) ? 2 : 1;
  const sub = args[i];
  return GIT_WRITES[sub] && GIT_WRITES[sub](args.slice(i + 1)) ? [pseudo(`git ${sub}`)] : [];
}

// Wrappers: the inner command line, or null when there is none.
function shInner(args) {
  const i = args.findIndex((a) => /^-[a-z]*c[a-z]*$/i.test(a));
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
}
function psInner(args) {
  const i = args.findIndex((a) => a.length >= 2 && '-command'.startsWith(a.toLowerCase()));
  return i >= 0 && i + 1 < args.length ? args.slice(i + 1).join(' ') : null;
}
function cmdInner(args) {
  const i = args.findIndex((a) => /^\/[ck]$/i.test(a));
  return i >= 0 && i + 1 < args.length ? args.slice(i + 1).join(' ') : null;
}
const WRAPPERS = { sh: shInner, bash: shInner, powershell: psInner, pwsh: psInner, cmd: cmdInner };

// `maestro ... hooks remove|restore|--advisory`, where the invoker is maestro,
// bin/maestro.js, or an unresolved variable ($m, %M%) — failing closed.
function selfManipulation(words) {
  const h = words.findIndex((w, i) => i > 0 && w.toLowerCase() === 'hooks');
  if (h < 0) return false;
  const rest = words.slice(h + 1).map((w) => w.toLowerCase());
  if (!rest.some((w) => w === 'remove' || w === 'restore' || w.startsWith('--advisory'))) return false;
  return words.slice(0, h).some((w) => MAESTRO_BIN.test(baseName(w)) || /[$%]/.test(w));
}

// --- scan ----------------------------------------------------------------------

function scanCommand(words, ctx, depth) {
  let start = 0;
  while (start < words.length && (ASSIGNMENT.test(words[start]) || PREFIX_WORDS.has(words[start].toLowerCase()))) start++;
  words = words.slice(start);
  if (words.length === 0) return;
  if (selfManipulation(words)) ctx.selfRemove = true;
  const name = commandName(words[0]);
  const args = words.slice(1);
  if (WRAPPERS[name]) {
    const inner = WRAPPERS[name](args);
    if (inner !== null) return scanText(inner, ctx, depth + 1);
  }
  if (name === 'apply_patch' || name === 'applypatch') ctx.applyPatch = true;
  else if (name === 'git') ctx.targets.push(...gitTargets(args));
  else if (name === 'sed') ctx.targets.push(...sedTargets(args));
  else if (name === 'dd') ctx.targets.push(...args.filter((a) => /^of=/i.test(a)).map((a) => a.slice(3)));
  else {
    const rule = RULES[ALIASES[name] || name];
    if (rule) ctx.targets.push(...ruleTargets(rule, args));
  }
}

function scanText(text, ctx, depth) {
  if (depth > MAX_DEPTH) {
    ctx.targets.push(pseudo('deeply nested shell wrapper'));
    return;
  }
  const { commands, redirects } = lex(text);
  ctx.targets.push(...redirects);
  for (const words of commands) scanCommand(words, ctx, depth);
}

function scanShell(command) {
  const ctx = { selfRemove: false, applyPatch: false, targets: [] };
  scanText(command, ctx, 0);
  if (ctx.applyPatch) {
    // A shell/exec run of apply_patch writes every patch target in its text.
    const found = patchPaths(command);
    ctx.targets.push(...(found.length ? found : [pseudo('apply_patch')]));
  }
  return { selfRemove: ctx.selfRemove, targets: ctx.targets };
}

module.exports = { scanShell };
