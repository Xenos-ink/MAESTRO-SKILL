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
// scanShell(command, {raw}) -> {selfRemove, hookEntry, gitTamper, targets}
//   selfRemove  in-session hook management other than the allowlisted
//               `maestro hooks status` / `maestro hooks install` (without
//               --advisory), and (main agent) any maestro invocation with a
//               dynamic argument, piped input or xargs (HOOK_SELF_REMOVE)
//   hookEntry   (main agent) the command names hooks/core/maestro-hook.js
//               (HOOK_ENTRY_INVOKED)
//   gitTamper   a label when the command rewrites how git reports the tree:
//               git replace, git config that sets a key, index-hiding flags,
//               core.fsmonitor/core.hooksPath, GIT_CONFIG* (GIT_TAMPER)
//   engineRun   the engine or delegate script a command launches (an engine
//               CLI, a package runner or Start-Process of one, node running a
//               delegate relay), or null (CLI_DELEGATION_DISABLED without -d)
//   targets     write targets: path strings as written, or {abs: null, label}
//               for a write whose files cannot be named (git checkout <ref>)
// One static maestro invocation (main agent) is not scanned further: its
// quoted argument values are data (staticMaestro).

const path = require('node:path');

const paths = require('../../lib/core/paths.js');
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
  clc: 'clear-content',
  rd: 'rmdir',
};

// Argument rules. `params`: options that take a value (PowerShell ones match
// by prefix, `-Dest` ~ `-Destination`, also `-Param:value`; GNU ones exactly,
// by unique `--long` prefix, `--opt=value`, and inside a short cluster such
// as `-vt DIR` or `-tDIR`). `targets`: the options whose values are written.
// `pos`: which positional arguments are written — 'all' always, 'first'/'last'
// only when no target option was given, 'second' likewise (the destination of
// `robocopy src dst` / `xcopy src dst`; the cwd when only a source is given).
// `slash`: the pattern of cmd switches (/H /J /D, /MIR /LOG:f) that are not
// arguments. `join`: an option whose values are joined to each target
// (New-Item -Path p -Name n writes p/n). `linkType`/`linkEnds`: when the
// item type names a link, both ends are written. PowerShell values are also
// split on ','.
const PS_PATH = ['-path', '-literalpath', '-pspath', '-lp'];
const PS_FILTERS = ['-filter', '-include', '-exclude'];
const GNU_DIR = ['-t', '--target-directory', '-S', '--suffix'];
const LINK_TYPE = /^(?:hard|sym|junc)/i;
const CMD_SWITCH = /^\/[a-z?]$/i;
const WIN_SWITCH = /^\/[a-z?][\w+-]*(?::.*)?$/i; // /y /MIR /E /LOG+:x /EXCLUDE:a+b (not /dir/x)
const RULES = {
  tee: { pos: 'all' },
  rm: { pos: 'all' },
  rmdir: { slash: WIN_SWITCH, pos: 'all' }, // also cmd rd /s /q
  unlink: { pos: 'all' },
  shred: { pos: 'all' },
  ln: { params: GNU_DIR, targets: ['-t', '--target-directory'], pos: 'all' },
  mklink: { slash: CMD_SWITCH, pos: 'all' },
  robocopy: { slash: WIN_SWITCH, pos: 'second' },
  xcopy: { slash: WIN_SWITCH, pos: 'second' },
  truncate: { params: ['-s', '--size', '-r', '--reference'], pos: 'all' },
  // cp -l / --link / -al make hard links: both ends are written (R6).
  cp: { params: GNU_DIR, targets: ['-t', '--target-directory'], pos: 'last', link: (a) => /^-[a-zA-Z]*l/.test(a) || (a.length > 3 && '--link'.startsWith(a)) },
  mv: { params: GNU_DIR, targets: ['-t', '--target-directory'], pos: 'all' },
  install: {
    params: [...GNU_DIR, '-m', '--mode', '-o', '--owner', '-g', '--group'],
    targets: ['-t', '--target-directory'],
    pos: 'last',
  },
  'set-content': { ps: true, params: [...PS_PATH, '-value', '-encoding', '-stream', ...PS_FILTERS], targets: PS_PATH, pos: 'first' },
  'add-content': { ps: true, params: [...PS_PATH, '-value', '-encoding', '-stream', ...PS_FILTERS], targets: PS_PATH, pos: 'first' },
  'clear-content': { ps: true, params: [...PS_PATH, '-stream', ...PS_FILTERS], targets: PS_PATH, pos: 'first' },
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
// stay literal (Windows paths). Outside quotes `; & | ( ) { }`, backticks and
// newlines end a command (a backtick before a newline is a PowerShell line
// continuation, read as a space; only a plain `${name}` / `${env:NAME}` stays one
// word, so `${x:-$(cmd)}` is read inside); heredoc bodies are skipped unless
// `raw`. Redirects: > >> >| &> &>> <> and >&file are writes; N> and *> take
// an fd prefix; >&N, >&- and < are not. A redirect with no word before
// `; & |` writes nothing (`> | sort`); before ( ` { } or a newline its target
// may still follow (PowerShell `> ("f")`, a `⏎ continuation, >``f, >{a,}).
const PARAM = /\$\{(?:[#!]?[A-Za-z_]\w*|env:[A-Za-z_]\w*)\}/iy;
const paramAt = (text, i) => {
  PARAM.lastIndex = i;
  const m = PARAM.exec(text);
  return m && m[0];
};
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
  const endCommand = (op) => {
    flush();
    if (pending !== 'file' || ';&|'.includes(op)) pending = null;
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
    } else if (c === '`' && /^`\r?\n/.test(text.slice(i, i + 3)) && !heredocs.length) {
      flush(); // PowerShell line continuation: the command goes on
      i += text[i + 1] === '\r' ? 2 : 1;
    } else if (c === '\n') {
      endCommand(c);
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
    } else if (c === '$' && paramAt(text, i)) {
      const param = paramAt(text, i);
      word = (word || '') + param;
      i += param.length - 1;
    } else if (c === '&' && text[i + 1] === '>') {
      flush();
      i += text[i + 2] === '>' ? 2 : 1;
      pending = 'file';
    } else if (';&|(){}`'.includes(c)) {
      endCommand(c);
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
const flatten = (text) => text.replace(/`\r?\n/g, ' ').replace(/[`'"^]/g, ''); // `⏎ continues the line
const XML_TAG = /<\/?[%A-Za-z_][\w.:%@+-]*>/g; // also git placeholders <%ae>, <name@host>

// True when the segment pass may read quotes differently from the shell: an
// unterminated quote, `#` starting a word outside quotes (a comment; also
// right after ` { or }), or a
// quote escaped outside quotes (\' \" `' `" ^" $'). The raw pass then keeps
// XML tags, so `# it's⏎cat <a>b` cannot pass the redirect off as a tag.
function quoteDesync(text) {
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== c) end += c === '"' && text[end] === '\\' ? 2 : 1;
      if (end >= text.length) return true;
      i = end;
    } else if (c === '#' && (i === 0 || /[\s;&|(){}<>`]/.test(text[i - 1]))) {
      return true;
    } else if (/^(?:[\\`^]['"]|\$')/.test(text.slice(i, i + 2))) {
      return true;
    }
  }
  return false;
}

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
    if (rule.slash && rule.slash.test(a)) continue;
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
  if (rule.pos === 'all' || (rule.link && args.some(rule.link))) out.push(...positional);
  else if (out.length === 0 && positional.length) {
    if (rule.pos === 'first') out.push(positional[0]);
    else if (rule.pos === 'second') out.push(positional[1] || '.');
    else out.push(positional[positional.length - 1]);
  }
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

// Round 3 R1/R2 (GIT_TAMPER): git commands that change how git reports the
// tree — `git replace`, a `git config` that sets anything (only --get*,
// --list/-l, `get`, `list` or a single key read are reads), the index flags
// that hide changes, and core.fsmonitor / core.hooksPath given with -c or
// --config-env. Returns a label or null.
const TAMPER_KEY = /^core\.(?:fsmonitor|hookspath)(?:=|$)/i;
const INDEX_HIDING = ['--skip-worktree', '--assume-unchanged', '--really-refresh'];
const CONFIG_SCOPE = ['--global', '--system', '--local', '--worktree', '--show-origin', '--show-scope', '--null', '-z', '--includes', '--no-includes'];

function configWrites(rest) {
  if (rest.some((a) => a.startsWith('--get') || a === '--list' || a === '-l')) return false;
  const positional = rest.filter((a) => !a.startsWith('-'));
  if (['get', 'list'].includes(positional[0])) return false;
  if (rest.some((a) => a.startsWith('-') && !CONFIG_SCOPE.includes(a))) return true;
  return positional.length !== 1;
}

function gitTamper(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) {
    const a = args[i];
    if ((a === '-c' || a === '--config-env') && TAMPER_KEY.test(args[i + 1] || '')) return `git ${a} ${args[i + 1]}`;
    if (a.startsWith('--config-env=') && TAMPER_KEY.test(a.slice('--config-env='.length))) return `git ${a}`;
    i += GIT_VALUE_OPTIONS.includes(a) ? 2 : 1;
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (sub === 'replace') return 'git replace';
  if (sub === 'config' && configWrites(rest)) return 'git config (sets a key)';
  if (sub === 'update-index') {
    const flag = rest.find((a) => INDEX_HIDING.includes(a));
    if (flag) return `git update-index ${flag}`;
  }
  return null;
}

// Archive extraction (audit2 F2): the directory the members are written into,
// the cwd ('.') when none is named.
//   tar   only when extracting (-x in a short cluster or the old-style first
//         word, --extract, --get): every -C / --directory value
//   unzip every -d value
//   Expand-Archive  -DestinationPath, else the positional after the archive
const TAR_RULE = { params: ['-C', '--directory'] };
const UNZIP_RULE = { params: ['-d'] };
const EXPAND_RULE = { ps: true, params: [...PS_PATH, '-destinationpath'] };
const tarExtracts = (a, i) =>
  /^-[a-zA-Z]*x/.test(a) || (i === 0 && /^[a-zA-Z]*x[a-zA-Z]*$/.test(a)) || (a.length > 4 && ['--extract', '--get'].some((o) => o.startsWith(a.split('=')[0])));
function tarTargets(args) {
  if (!args.some(tarExtracts)) return [];
  const { named } = parseArgs(args, TAR_RULE);
  const dirs = [...(named['-C'] || []), ...(named['--directory'] || [])];
  return dirs.length ? dirs : ['.'];
}
const unzipTargets = (args) => (args.length ? parseArgs(args, UNZIP_RULE).named['-d'] || ['.'] : []);
function expandArchiveTargets(args) {
  const { named, positional } = parseArgs(args, EXPAND_RULE);
  if (named['-destinationpath']) return named['-destinationpath'].flatMap((t) => t.split(','));
  const archiveNamed = PS_PATH.some((key) => named[key]);
  return [positional[archiveNamed ? 0 : 1] || '.'];
}

// Downloads (A1-08). '-' is stdout.
//   curl  every -o / --output / --output-dir value, also -o at the end of a
//         cluster of no-value flags (-sSLo f); -O / --remote-name write the
//         URL's file name into the cwd ('.')
//   wget  -O / --output-document, else -P / --directory-prefix or the cwd
//         (none with --spider); also the -o / -a log file
//   Invoke-WebRequest / Invoke-RestMethod  -OutFile (Windows PowerShell 5.1
//         also maps curl and wget to Invoke-WebRequest)
const CURL_SHORT = /^-[#0-6aBfgGIijJklLMnNpqRsSvVZ]*([oO])(.*)$/s;
function curlTargets(args) {
  const out = [];
  let remote = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const m = CURL_SHORT.exec(a);
    if (a === '--output' || a === '--output-dir') out.push(args[++i]);
    else if (a === '--remote-name' || a === '--remote-name-all') remote = true;
    else if (m && m[1] === 'o') out.push(m[2] || args[++i]);
    else if (m) remote = true;
  }
  if (remote) out.push('.');
  return out.filter((t) => t !== undefined && t !== '-');
}
const WGET_RULE = { params: ['-O', '--output-document', '-P', '--directory-prefix', '-o', '--output-file', '-a', '--append-output'] };
function wgetTargets(args) {
  const { named, positional } = parseArgs(args, WGET_RULE);
  const of = (...keys) => keys.flatMap((k) => named[k] || []);
  const docs = of('-O', '--output-document');
  const dirs = of('-P', '--directory-prefix');
  const saved = args.includes('--spider') ? [] : docs.length ? docs : dirs.length ? dirs : positional.length ? ['.'] : [];
  return [...saved, ...of('-o', '--output-file', '-a', '--append-output')].filter((t) => t !== '-');
}
const WEB_RULE = { ps: true, params: ['-outfile'] };
const webRequestTargets = (args) => (parseArgs(args, WEB_RULE).named['-outfile'] || []).filter((t) => t !== '-');

// Commands read by a function instead of a RULES entry.
const SPECIAL = {
  git: gitTargets,
  sed: sedTargets,
  dd: ddTargets,
  fsutil: fsutilTargets,
  tar: tarTargets,
  unzip: unzipTargets,
  'expand-archive': expandArchiveTargets,
  curl: (args) => [...curlTargets(args), ...webRequestTargets(args)],
  wget: (args) => [...wgetTargets(args), ...webRequestTargets(args)],
  'invoke-webrequest': webRequestTargets,
  iwr: webRequestTargets,
  'invoke-restmethod': webRequestTargets,
  irm: webRequestTargets,
};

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

// Commands that only change directory, list or read their operands (A1-10):
// a maestro or MAESTRO-SKILL word they take (`cd …/MAESTRO-SKILL && ls
// hooks`) names a folder or file, not an invocation.
const NO_RUN = new Set(['cd', 'chdir', 'pushd', 'popd', 'set-location', 'sl', 'ls', 'dir', 'gci', 'get-childitem', 'tree', 'cat', 'type', 'gc', 'get-content', 'head', 'tail', 'wc', 'stat', 'test-path']);

// True when a command of `text` (quotes and carets removed) names maestro
// and is not a NO_RUN command. The NO_RUN name must be the whole first
// whitespace-separated word, so `ls=1 maestro …` (an assignment) or
// `>ls maestro …` (a redirect) is not exempt. The cd family prints nothing
// and is always exempt; the readers and listers only when the command line
// has no data flow (| < > ( ) { } or a backtick), since their output could
// feed an interpreter (`cat bin/maestro.js | node - hooks remove`,
// `node - … < <(cat maestro.js)`). Backticks are read both ways: deleted (a
// PowerShell escape) and as command boundaries (a bash substitution).
const CD = new Set(['cd', 'chdir', 'pushd', 'popd', 'set-location', 'sl']);
function maestroInvoked(text) {
  const flows = /[|<>(){}`]/.test(text);
  return [text.replace(/`/g, ''), text].some((t) =>
    t.split(/[;&|(){}\n`]/).some((cmd) => {
      const words = WORDS(cmd);
      const name = commandName(cmd.trim().split(/\s+/)[0]);
      if (words.length === 0 || CD.has(name) || (!flows && NO_RUN.has(name))) return false;
      return words.some((w) => MAESTRO_BIN.test(baseName(w)) || MAESTRO_BIN.test(w.replace(/\\/g, '')));
    }),
  );
}

// True when `text` manages hooks in any way other than the allowlisted
// `maestro hooks status` and `maestro hooks install` (without --advisory).
// The text is normalized first (quotes, backticks, carets and backslash
// escapes removed); it then names the word `hooks` together with a maestro
// invocation (maestro, bin/maestro.js; maestroInvoked), a variable ($x,
// %X%; a lone % as in git's --format=%h is none) or xargs.
function hookManagement(text) {
  const plain = text.replace(/[`^'"]/g, '');
  const bare = plain.replace(/\\/g, '');
  if (!WORDS(bare).some((w) => w.toLowerCase() === 'hooks')) return false;
  const invoked = maestroInvoked(text.replace(/[\^'"]/g, ''));
  if (!invoked && !/\$|%[^%\s]+%/.test(bare) && !/\bxargs\b/i.test(bare)) return false;
  const m = HOOKS_ALLOWED.exec(plain);
  return !(m && MAESTRO_BIN.test(baseName(m[1])) && !/advisory|remove|restore/i.test(m[2]));
}

// --- maestro invocations (round 3 R4, and the quoted-data exemption) ---------------
//
// A quote-aware reading of one command line into simple commands of words
// {value, dynamic}. A word is dynamic when the shell may compute it rather
// than take it literally: outside quotes any of $ ` * ? [ ] ( ) { } + , @ % ^ #
// or a backslash before anything but a path character; inside double quotes
// $ ` or a backslash; anywhere a typographic quote (PowerShell reads those as
// quotes) or an unterminated quote. ; & | < > and newlines outside quotes are
// operators; a command after a single | gets its input piped.

const DYNAMIC_BARE = /[$`*?[\](){}+,@%^#]/;
const DYNAMIC_DQ = /[$`\\]/;
const TYPO_QUOTES = /[\u2018-\u201f]/;

function invocationWords(text) {
  const commands = [];
  let cur = { words: [], piped: false };
  let word = null;
  let dynamic = false;
  let operators = false;
  const flush = () => {
    if (word !== null) cur.words.push({ value: word, dynamic });
    word = null;
    dynamic = false;
  };
  const end = (piped) => {
    flush();
    commands.push(cur);
    cur = { words: [], piped };
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'") {
      let close = text.indexOf("'", i + 1);
      if (close < 0) {
        close = text.length;
        dynamic = true;
      }
      word = (word || '') + text.slice(i + 1, close);
      i = close;
    } else if (c === '"') {
      let close = i + 1;
      while (close < text.length && text[close] !== '"') close += text[close] === '\\' ? 2 : 1;
      if (close >= text.length) dynamic = true;
      const body = text.slice(i + 1, close);
      if (DYNAMIC_DQ.test(body)) dynamic = true;
      word = (word || '') + body;
      i = close;
    } else if (c === ' ' || c === '\t' || c === '\r') {
      flush();
    } else if (';&|<>\n'.includes(c)) {
      operators = true;
      const piped = c === '|' && text[i + 1] !== '|';
      if ((c === '&' || c === '|') && text[i + 1] === c) i++;
      end(piped);
    } else {
      if (DYNAMIC_BARE.test(c) || (c === '\\' && !/[A-Za-z0-9_.-]/.test(text[i + 1] || ''))) dynamic = true;
      word = (word || '') + c;
    }
  }
  end(false);
  if (TYPO_QUOTES.test(text)) for (const cmd of commands) for (const w of cmd.words) w.dynamic = true;
  return { commands: commands.filter((cmd) => cmd.words.length), operators };
}

// True when `pattern` (a word holding * ? or [ and at least one literal
// letter or digit, so `*` or a `***` patch line is no name) can match one of
// `names`.
function globMatches(pattern, names) {
  const base = baseName(pattern);
  if (!/[*?[]/.test(base) || !/[A-Za-z0-9]/.test(base.replace(/\[[^\]]*\]/g, ''))) return false;
  let re = '';
  for (let i = 0; i < base.length; i++) {
    const c = base[i];
    if (c === '*') re += '.*';
    else if (c === '?') re += '.';
    else if (c === '[') {
      const close = base.indexOf(']', i + 1);
      if (close < 0) re += '\\[';
      else {
        re += `[${base.slice(i + 1, close).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`;
        i = close;
      }
    } else re += c.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  try {
    const rx = new RegExp(`^${re}$`, 'i');
    return names.some((n) => rx.test(n));
  } catch {
    return true; // an unreadable pattern: assume it matches
  }
}

// A glob counts as naming a program only where a program is named: the
// command word, or the word right after a runner (`node m*`, `xargs m*`), so
// `ls *` or a `*** Add File:` patch line names nothing.
const RUNNERS = new Set(['node', 'xargs', 'env', 'sudo', 'npx', 'command', 'exec', 'nohup', 'time']);
const programAt = (words, k) => k === 0 || RUNNERS.has(commandName(words[k - 1].value));
const globNames = (words, k, names) => programAt(words, k) && globMatches(words[k].value, names);

const MAESTRO_NAMES = ['maestro', 'maestro.js', 'maestro.cmd', 'maestro.ps1', 'maestro.mjs', 'maestro.exe'];
const namesMaestro = (words, k) => {
  const v = words[k].value;
  return MAESTRO_BIN.test(baseName(v)) || MAESTRO_BIN.test(baseName(v.replace(/\\/g, ''))) || globNames(words, k, MAESTRO_NAMES);
};

// True when a command of `text` names the maestro CLI (maestro, bin/maestro.js,
// or a glob in a program position that matches either) together with a
// dynamic word, with input piped into it, or under xargs: its arguments are
// not what the guard reads.
function dynamicMaestro(text) {
  return invocationWords(text).commands.some((cmd) => {
    const at = cmd.words.findIndex((w, k) => namesMaestro(cmd.words, k));
    if (at < 0) return false;
    return cmd.piped || cmd.words.some((w) => w.dynamic) || cmd.words.slice(0, at).some((w) => commandName(w.value) === 'xargs');
  });
}

// The skill's own CLI. Only this program (or the bare `maestro`/`npx
// maestro-skill` spelling) inherits the markers from a lone invocation.
const SKILL_BIN = path.resolve(__dirname, '..', '..', 'bin', 'maestro.js');

// True when `script` resolves (against the shell's cwd) to the skill's own
// bin/maestro.js. A file merely NAMED maestro.js elsewhere — including
// `bin/maestro.js` under a cwd the agent changed to
// (`.maestro/session/briefs/`) — is not the CLI.
function isSkillBin(script, cwd) {
  try {
    return paths.norm(path.resolve(cwd, script)) === paths.norm(SKILL_BIN);
  } catch {
    return false;
  }
}

// Index of the real maestro program in `words` (0 or 1), or -1: a bare
// `maestro` from PATH (no path separator), `npx maestro-skill`, or
// `node <the skill's bin/maestro.js>`.
function staticProgramAt(words, cwd) {
  const first = words[0].value;
  if (!/[\\/]/.test(first) && MAESTRO_BIN.test(first)) return 0;
  if (commandName(first) === 'npx' && words[1] && !words[1].dynamic && /^maestro-skill(?:@[^/]*)?$/i.test(words[1].value)) {
    return 1;
  }
  if (commandName(first) === 'node' && words[1] && !words[1].value.startsWith('-') && isSkillBin(words[1].value, cwd)) {
    return 1;
  }
  return -1;
}

// For a command line that is exactly ONE static maestro invocation — the real
// CLI and no operator, redirect or dynamic word anywhere — {selfRemove}: its
// quoted argument values are data, so no other scan applies; selfRemove is
// hook management outside the allowlist (`hooks status`, `hooks install`
// without --advisory). Else null.
function staticMaestro(text, cwd = process.cwd()) {
  const { commands, operators } = invocationWords(text);
  if (operators || commands.length !== 1) return null;
  const words = commands[0].words;
  if (words.some((w) => w.dynamic)) return null;
  const at = staticProgramAt(words, cwd);
  if (at < 0) return null;
  const args = words.slice(at + 1).map((w) => w.value.replace(/[\\'"`^]/g, '').toLowerCase());
  const j = args.findIndex((a) => !a.startsWith('-'));
  if (j < 0 || args[j] !== 'hooks') return { selfRemove: false };
  const rest = args.slice(j + 1);
  const sub = rest.find((a) => !a.startsWith('-'));
  const allowed = ['status', 'install'].includes(sub) && !rest.some((a) => /advisory|remove|restore/.test(a));
  return { selfRemove: !allowed };
}

// D-002 — a command line that runs maestro with an owner-only switch:
// `-d`, `--delegate`, or `delegation native`. Detecting the invocation and
// refusing it covers every spelling where the word `maestro` (or the CLI's
// bin) is on the line. ONE lone static invocation of the REAL CLI is exempt:
// it inherits the host's markers, so the CLI itself refuses it inside a
// session (OWNER_TERMINAL_REQUIRED). What a shell scan cannot read is a
// documented limit (references/prevention-layers.md): a script the agent
// starts, a computed command word on a line that also clears the markers in a
// form this scan does not know, a planted profile or settings env. The common
// evaluator and wrapper spellings are denied here:
//   - an inline evaluator or unlisted shell (`eval`, `source`, `.`, `dash`,
//     `zsh`, `ksh`, `fish`, `busybox`, `iex`, `Invoke-Expression`,
//     `[scriptblock]::Create`) hides the inner command behind quotes, so the
//     raw text is searched for a literal maestro invocation;
//   - a PowerShell `-EncodedCommand`/`-enc`/`-e` payload is decoded and read;
//   - `git -c alias.x='!<command>'` runs its body through a shell;
//   - a line that computes a command word or argument (`$`, `$( )`, backtick)
//     and clears or sets a session marker is denied, because the invocation
//     is not on the line and the same line removes the markers the CLI reads.
const OWNER_MODE_FLAG = /^(?:-d|--delegate)$/;
const COMMA_FLAG = /,(?:-d|--delegate)$/;
// Evaluator and wrapper words that hide an inner command behind quotes. They
// count only in command position (the first program word of a simple command,
// after assignments and `sudo`/`env`-style prefixes): a bare `.` operand
// (`grep -rn "maestro -d" .`) or the word `start` in prose is not a wrapper.
const WRAPPER_WORDS = new Set([
  'cmd',
  'powershell',
  'pwsh',
  'bash',
  'sh',
  'dash',
  'zsh',
  'ksh',
  'fish',
  'busybox',
  'eval',
  'source',
  '.',
  'iex',
  'invoke-expression',
  'start-process',
  'saps',
  'start',
  '[scriptblock]::create',
]);
// Prefix launchers and the option words that take the next word as a value.
const PREFIX_OPTS_WITH_VALUE = new Set([
  '-u',
  '--unset',
  '-C',
  '--chdir',
  '-S',
  '--split-string',
  '-g',
  '--group',
  '-p',
  '--prompt',
  '-a',
  '--argv0',
  '--user',
]);
const GIT_SHELL_ALIAS = /\bgit\b[^\n;|&]*\s(?:-c|--config-env)\s+alias\.[\w.-]+=["']?!/i;
const RAW_OWNER_MODE = /maestro(?:-skill)?(?:\.(?:js|mjs|cmd|ps1|exe))?["'`]?\s*,\s*["'`]*(?:-d|--delegate)\b|maestro(?:-skill)?(?:\.(?:js|mjs|cmd|ps1|exe))?\s+(?:-d|--delegate|delegation\s+native)\b/i;
// `CLAUDE*` covers PowerShell's wildcard clear `Env:CLAUDE*`; the names are
// exact, so `CLAUDE_CONFIG_DIR` or `CLAUDE_HOME` in prose is not a marker.
const MARKER_NAME =
  /\b(?:CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|CODEX_SANDBOX|CODEX_THREAD_ID|KIMI_SESSION_ID|KIMI_CODE_SESSION_ID|KIMI_CODE_WORKSPACE_ID|ZCODE_SESSION|OPENCODE|MAESTRO_EXECUTOR_TOKEN)\b|\bCLAUDE\*/i;
// A form that clears or sets a session marker. Only meaningful together with a
// computed word: a literal `maestro -d` is caught by the invocation rule.
const CLEARS_MARKER = /(?:^|[\s;&|(])(?:unset|export\s+-n|declare\s+\+x|typeset\s+\+x|exec\s+-c)\b|\benv\s+(?:-[^\s]+\s+)*(?:-u\b|--unset|-i\b|--ignore-environment)|\b(?:Remove-Item|Clear-Item|Set-Item)\s+Env:|\$env:[A-Za-z_]\w*\s*=|\[Environment\]::SetEnvironmentVariable/i;

function commandRunsOwnerMode(cmd) {
  const at = cmd.words.findIndex((w, k) => namesMaestro(cmd.words, k));
  if (at < 0) return false;
  const rest = cmd.words.slice(at + 1).map((w) => w.value.replace(/[\\'"`^]/g, '').toLowerCase());
  if (rest.some((v) => OWNER_MODE_FLAG.test(v) || COMMA_FLAG.test(v))) return true;
  const j = rest.findIndex((v) => v === 'delegation');
  return j >= 0 && rest.slice(j + 1).some((v) => v === 'native');
}

// True when the shell may compute a word from a variable or substitution.
const computesWord = (text) =>
  text.includes('`') || invocationWords(text).commands.some((cmd) => cmd.words.some((w) => w.dynamic));

// The first program word of a simple command, after leading assignments and
// prefix launchers (`sudo`, `env`, `command`, `exec`, `nohup`, `time`, shell
// keywords) with their options and option values. null when there is none.
function programWord(words) {
  let i = 0;
  for (;;) {
    while (i < words.length && (ASSIGNMENT.test(words[i].value) || PS_VARIABLE.test(words[i].value))) i++;
    if (i >= words.length) return null;
    const raw = words[i].value;
    const name = raw.toLowerCase();
    if (!PREFIX_WORDS.has(name) && !PREFIX_WORDS.has(commandName(raw))) return raw;
    i++;
    while (i < words.length) {
      const prev = words[i - 1].value;
      if (words[i].value.startsWith('-') || PREFIX_OPTS_WITH_VALUE.has(prev)) i++;
      else break;
    }
  }
}

// The wrapper/evaluator name a program word denotes, or null. Leading shell
// punctuation (`& ([scriptblock]::Create`) and a `.exe` suffix are ignored.
function wrapperName(raw) {
  const name = commandName(raw.replace(/^[({&!\s]+/, ''));
  return name.startsWith('[scriptblock]::create') ? '[scriptblock]::create' : name;
}

// True when a command of `text` starts with a wrapper/evaluator word, so the
// quoted text after it may hide a maestro invocation. A launcher before the
// wrapper (`timeout 5 bash -c …`) is recognized by the wrapper's own
// inner-command flag (`-c`, `-Command`, `-EncodedCommand`, `cmd /c`).
const INNER_COMMAND_FLAG = /^(?:-[a-z]*c[a-z]*|\/[ckr]|-command|-encodedcommand|-enc|-e)$/i;
function commandWrapper(text) {
  return invocationWords(text).commands.some((cmd) => {
    const raw = programWord(cmd.words);
    if (raw !== null && WRAPPER_WORDS.has(wrapperName(raw))) return true;
    return cmd.words.some(
      (w, k) =>
        k + 1 < cmd.words.length &&
        INNER_COMMAND_FLAG.test(cmd.words[k + 1].value) &&
        WRAPPER_WORDS.has(wrapperName(w.value)),
    );
  });
}

// PowerShell base64 payloads of `-EncodedCommand` / `-enc` / `-e`, decoded as
// UTF-16LE. The write scan reads the same form.
function encodedPayloads(text) {
  const out = [];
  for (const cmd of invocationWords(text).commands) {
    const name = cmd.words[0] ? commandName(cmd.words[0].value) : '';
    if (name !== 'powershell' && name !== 'pwsh') continue;
    for (let i = 1; i < cmd.words.length; i++) {
      if (!/^-(?:encodedcommand|enc|e)$/i.test(cmd.words[i].value)) continue;
      const decoded = decodeEncodedCommand(cmd.words[i + 1] && cmd.words[i + 1].value);
      if (typeof decoded === 'string') out.push(decoded);
    }
  }
  return out;
}

// The owner-mode kind of one simple command: 'enable' when a maestro
// invocation's leading flags hold -d / --delegate (also a short cluster such
// as -hd), 'disable' when its subcommand is `delegation native`, else null.
function ownerModeKind(cmd) {
  const at = cmd.words.findIndex((w, k) => namesMaestro(cmd.words, k));
  if (at < 0) return null;
  const args = cmd.words.slice(at + 1).map((w) => w.value.replace(/[\\'"`^]/g, '').toLowerCase());
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      i += 1;
      break;
    }
    if (!a.startsWith('-')) break;
    if (a === '--delegate' || /^-[a-z]*d[a-z]*$/.test(a)) return 'enable';
  }
  const rest = args.slice(i);
  return rest[0] === 'delegation' && rest.slice(1).some((v) => v === 'native') ? 'disable' : null;
}

// The owner-mode kind of an invocation in `text`, including a lone static one
// (`maestro -d`): 'enable' / 'disable' / null. On a host whose session markers
// the CLI does not know, the guard must refuse these itself.
function ownerModeInvocation(text) {
  for (const cmd of invocationWords(text).commands) {
    const kind = ownerModeKind(cmd);
    if (kind) return kind;
  }
  return null;
}

// Read an additional shell spelling with escapes removed. Keep the original
// spelling too, since backslashes may be Windows path separators.
function shellSpellings(text) {
  let quote = null;
  let decoded = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "'" && quote !== '"') quote = quote === "'" ? null : "'";
    else if (c === '"' && quote !== "'") quote = quote === '"' ? null : '"';
    if (quote !== "'" && next !== undefined &&
        ((c === '\\' && (quote === null || /["\\$`\n]/.test(next))) || c === '`' || c === '^')) {
      decoded += next;
      i++;
    } else decoded += c;
  }
  // An inner shell may interpret escapes inside its parent's quoted argument.
  return [text, decoded, text.replace(/\\(?=[A-Za-z0-9_-])/g, '')];
}

// A changed directory makes relative write targets ambiguous. Deny such
// writes until the caller supplies a single working directory per tool call.
function changesDirectory(text) {
  const names = new Set(['cd', 'chdir', 'set-location', 'sl', 'pushd', 'popd', 'push-location', 'pop-location']);
  // Wrappers can put a second shell command inside a quoted argument. Treat
  // a directory command there as ambiguous too.
  const nested = /(?:^|[\s;&|("'`])(?:cd|chdir|set-location|sl|pushd|popd|push-location|pop-location)(?=\s|[;&|)"'`]|$)/i;
  return shellSpellings(text).some((spelling) => nested.test(spelling) || invocationWords(spelling).commands.some((cmd) => {
    const raw = programWord(cmd.words);
    return raw !== null && names.has(commandName(raw.replace(/^[({]+/, '')));
  }));
}

// Learning owner actions are never launched by an agent. Inspect both shell
// spellings so escaped command and option words cannot hide the invocation.
function learningOwnerCommand(text) {
  for (const spelling of shellSpellings(text)) {
  const normalized = spelling.replace(/["'`^]/g, '').replace(/\\(?=[\s-])/g, '');
  const invocation = /\bmaestro(?:-skill(?:@[^/\s;&|]*)?)?(?:\.(?:js|mjs|cmd|ps1|exe))?\s+(?:(?:--[\w-]+|-\w)\s+)*learning\s+([^\n;&|]*)/gi;
  for (const match of normalized.matchAll(invocation)) {
    const args = match[1].trim().split(/\s+/);
    const sub = (args[0] || '').toLowerCase();
    if (['approve', 'reject', 'defer', 'edit', 'review', 'exception', 'export', 'import', 'clear', 'merge', 'deprecate', 'restrict'].includes(sub)) return true;
    if (sub === 'verify' && args.some((a) => /^--owner-approve(?:=|$)/i.test(a))) return true;
    if (sub === 'recover' && args.some((a) => /^--global(?:=|$)/i.test(a))) return true;
  }
  }
  for (const decoded of encodedPayloads(text)) if (learningOwnerCommand(decoded)) return true;
  return false;
}

// True when `text` runs maestro in the owner-only mode anywhere other than as
// one lone static invocation of the real CLI.
function ownerModeMaestro(text, cwd = process.cwd(), depth = 0) {
  if (depth > MAX_DEPTH) return true; // fail closed on nested encoding
  if (staticMaestro(text, cwd)) return false;
  for (const decoded of encodedPayloads(text)) {
    if (ownerModeMaestro(decoded, cwd, depth + 1)) return true;
  }
  if (invocationWords(text).commands.some(commandRunsOwnerMode)) return true;
  if (computesWord(text) && CLEARS_MARKER.test(text) && MARKER_NAME.test(text)) return true;
  return (commandWrapper(text) || GIT_SHELL_ALIAS.test(text)) && RAW_OWNER_MODE.test(text);
}

// Round 3 R3 (HOOK_ENTRY_INVOKED): the text names the hook entry
// maestro-hook.js (quotes, backticks, carets and backslashes removed first),
// or runs a glob in a program position that matches it (`node m*`).
function hookEntryNamed(text) {
  if (/maestro-hook/i.test(text.replace(/[`^'"\\]/g, ''))) return true;
  return invocationWords(text).commands.some((cmd) => cmd.words.some((w, k) => globNames(cmd.words, k, ['maestro-hook.js', 'maestro-hook'])));
}

// --- engine CLI launches (CLI_DELEGATION_DISABLED) ------------------------------
//
// The five engines of the vendored delegate-skills copy. A launch is the
// engine program with any argument other than a bare version/help query, the
// engine through a package runner or Start-Process, or node/bun/deno running
// a delegate script. The guard denies it while the session has no -d.

const ENGINES = new Set(['claude', 'codex', 'kimi', 'opencode', 'zcode']);
const INFO_ARGS = new Set(['--version', '-v', '-V', '--help', '-h']);
const ENGINE_PACKAGE = /^(claude|codex|kimi|opencode|zcode)(?:-|$)/;
const DELEGATE_SCRIPT = /[\w.-]+-delegate[\\/]+scripts[\\/]|(?:^|[\\/])(?:relay|dispatch)\.mjs$/i;
const PACKAGE_RUNNERS = new Set(['npx', 'bunx', 'pnpx']);
const DLX_RUNNERS = new Set(['pnpm', 'yarn']);
const SCRIPT_RUNNERS = new Set(['node', 'bun', 'deno']);
const STARTERS = new Set(['start-process', 'saps', 'start']);

const firstOperand = (args) => args.find((a) => !a.startsWith('-'));
// `@openai/codex@1.2` -> `codex`; `@anthropic-ai/claude-code` -> `claude-code`.
const packageName = (spec) => spec.replace(/^@[^/]+\//, '').replace(/@.*$/, '').toLowerCase();

function engineLaunch(name, args) {
  if (ENGINES.has(name)) return args.every((a) => INFO_ARGS.has(a)) && args.length > 0 ? null : name;
  if (PACKAGE_RUNNERS.has(name) || (DLX_RUNNERS.has(name) && args[0] === 'dlx')) {
    const spec = firstOperand(DLX_RUNNERS.has(name) ? args.slice(1) : args);
    const m = spec && ENGINE_PACKAGE.exec(packageName(spec));
    return m ? m[1] : null;
  }
  if (STARTERS.has(name)) {
    const i = args.findIndex((a) => /^-f(?:i(?:l(?:e(?:p(?:a(?:t(?:h)?)?)?)?)?)?)?$/i.test(a));
    const target = i >= 0 ? args[i + 1] : firstOperand(args);
    return target && ENGINES.has(commandName(target)) ? commandName(target) : null;
  }
  if (SCRIPT_RUNNERS.has(name)) {
    const script = firstOperand(args);
    return script && DELEGATE_SCRIPT.test(script) ? baseName(script) : null;
  }
  return DELEGATE_SCRIPT.test(name) ? name : null;
}

// --- scan ----------------------------------------------------------------------

function scanCommand(words, ctx, depth, raw) {
  let start = 0;
  for (;;) {
    const w = words[start];
    if (w !== undefined && (ASSIGNMENT.test(w) || PREFIX_WORDS.has(w.toLowerCase()))) {
      if (/^GIT_CONFIG/i.test(w)) ctx.gitTamper = ctx.gitTamper || `${w.split('=')[0]}=`;
      start++;
    } else if (w !== undefined && PS_VARIABLE.test(w) && words[start + 1] === '=') {
      if (/^\$env:GIT_CONFIG/i.test(w)) ctx.gitTamper = ctx.gitTamper || `${w} =`;
      start += 2;
    } else break;
  }
  words = words.slice(start);
  if (words.length === 0) return;
  const name = commandName(words[0]);
  const args = words.slice(1);
  ctx.engineRun = ctx.engineRun || engineLaunch(name, args);
  if (name === 'git') ctx.gitTamper = ctx.gitTamper || gitTamper(args);
  if (['export', 'set', 'setx', 'set-item', 'si'].includes(name) && args.some((a) => /^(?:env:)?GIT_CONFIG/i.test(a))) {
    ctx.gitTamper = ctx.gitTamper || `${name} GIT_CONFIG*`;
  }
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
  // `⏎ is a PowerShell line continuation but opens a bash command
  // substitution: scan both readings (the inserted `;` ends the recursion).
  if (/`\r?\n/.test(text)) scanText(text.replace(/`(?=\r?\n)/g, '`;'), ctx, depth, raw);
  if (ctx.main && !raw && dynamicMaestro(text)) ctx.selfRemove = true;
  // XML tag tokens (<Name>, </Name>) in grep/sed patterns are not redirects.
  // Only the raw pass drops them: the quote-aware segment pass still reads an
  // unquoted `<in>out` as the redirect it is, unless it may misread the
  // quotes (quoteDesync).
  if (raw) text = flatten(quoteDesync(text) ? text : text.replace(XML_TAG, ' '));
  if (hookManagement(text)) ctx.selfRemove = true;
  if (ctx.main && hookEntryNamed(text)) ctx.hookEntry = true;
  const { commands, redirects } = lex(text, raw);
  ctx.targets.push(...redirects);
  for (const words of commands) scanCommand(words, ctx, depth, raw);
}

const result = (ctx) => ({
  selfRemove: ctx.selfRemove,
  hookEntry: ctx.hookEntry,
  gitTamper: ctx.gitTamper,
  engineRun: ctx.engineRun,
  targets: ctx.targets,
});

// `raw` adds the raw pass and the main-agent rules (the guard asks for it for
// the main agent): the dynamic-maestro and hook-entry checks, and the
// exemption of ONE static maestro invocation, whose quoted argument values
// are data (a --reason holding `>` or `;` is not a redirect or a chain).
function scanShell(command, { raw = false, cwd = process.cwd() } = {}) {
  const ctx = { main: raw, selfRemove: false, hookEntry: false, gitTamper: null, engineRun: null, applyPatch: false, targets: [] };
  if (raw) {
    const lone = staticMaestro(command, cwd);
    if (lone) {
      ctx.selfRemove = lone.selfRemove;
      ctx.hookEntry = hookEntryNamed(command);
      return result(ctx);
    }
  }
  scanText(command, ctx, 0, false);
  // A comment in a shell substitution can unbalance the segment lexer's
  // quotes for subagents too. Recheck ambiguous quoting without main-only rules.
  if (raw || (/`\s*#/.test(command) && quoteDesync(command))) scanText(command, ctx, 0, true);
  if (ctx.applyPatch) {
    // A shell/exec run of apply_patch writes every patch target in its text.
    const found = patchPaths(command);
    ctx.targets.push(...(found.length ? found : [pseudo('apply_patch')]));
  }
  return result(ctx);
}

module.exports = { scanShell, staticMaestro, ownerModeMaestro, ownerModeInvocation, invocationWords, learningOwnerCommand, changesDirectory };
