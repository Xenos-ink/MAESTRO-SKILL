'use strict';

// P2 — `maestro init`: create .maestro/{project,session,evidence,archive,audit,
// host} in the project root (paths.projectRoot(): the nearest ancestor with a
// project .maestro/, else the git toplevel, else the current directory), the
// initial state and the genesis history
// line, and list the private .maestro dirs in .git/info/exclude once.
// state.json records audit_baseline {head, ts} (git HEAD at init, or null):
// `maestro audit verify` checks every change since it.
// Idempotent: on an initialized project it verifies the chain and only fills
// in missing dirs / exclude lines. Refused (exit 2) in the home directory or a
// filesystem root. Takes no arguments: an extra one is a usage error (exit 2).

const fs = require('node:fs');
const path = require('node:path');

const audit = require('../core/audit.js');
const effort = require('../core/effort.js');
const history = require('../core/history.js');
const paths = require('../core/paths.js');
const state = require('../core/state.js');
const cli = require('./shared/cli.js');

function ensureExcludeLines(root) {
  const file = paths.gitExcludePath(root);
  if (!file) return;
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const present = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
  const missing = paths.EXCLUDED_DIRS.map((dir) => `.maestro/${dir}/`).filter((line) => !present.has(line));
  if (missing.length === 0) return;
  const sep = existing === '' || existing.endsWith('\n') ? '' : '\n';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${sep}${missing.join('\n')}\n`);
}

// The init steps, factored out so `maestro mission shelve` can start a fresh
// mission exactly like `maestro init` does.
//   writeState  false keeps the state that is already there (the idempotent
//               path of `maestro init`); true writes the initial state with a
//               new audit baseline (git HEAD and a content snapshot)
//   carry       files written before the baseline is taken: the owner's
//               audit-ignore must be in place when the snapshot is written,
//               so that its paths are skipped by the snapshot
function initialize(root, { writeState = true, carry = [], effortLevel } = {}) {
  for (const dir of paths.LAYOUT_DIRS) {
    fs.mkdirSync(path.join(paths.maestroDir(root), dir), { recursive: true });
  }
  for (const item of carry) {
    fs.mkdirSync(path.dirname(item.file), { recursive: true });
    fs.writeFileSync(item.file, item.content);
  }
  if (writeState) {
    state.init(root, undefined, { audit_baseline: audit.baselineNow(root) });
    const level = effortLevel || effort.readGlobalEffort() || effort.DEFAULT_EFFORT;
    effort.setProjectEffort(root, level, { setBy: 'owner-terminal' });
  }
  ensureExcludeLines(root);
}

function run(ctx) {
  // F-023: `maestro init` initializes the project root and takes no
  // arguments. An extra one (a path, a trailing --help) would be silently
  // ignored, so it is refused before anything is written.
  const rest = (ctx && ctx.rest) || [];
  if (rest.length > 0) {
    throw cli.usageError('init', `no arguments expected; "${rest[0]}" is not one`, 'Usage: maestro init');
  }
  const root = paths.projectRoot();
  if (paths.isHomeOrRoot(root)) {
    throw cli.usageError(
      'init',
      `refusing to initialize in the home directory or a filesystem root (${root}); run it inside a project directory`,
    );
  }

  const existing = history.readStateFile(root);
  if (existing) {
    state.load(root); // TAMPER_DETECTED before anything else
  } else if (history.readHistory(root).length > 0) {
    throw history.gateError('TAMPER_DETECTED', 'history.jsonl exists but state.json is missing');
  }

  initialize(root, { writeState: !existing });

  process.stdout.write(
    existing
      ? `maestro: already initialized at ${root} (state: ${existing.state})\n`
      : `maestro: initialized ${paths.maestroDir(root)} (state: ${state.INITIAL})\n`,
  );
  return 0;
}

module.exports = { name: 'init', run, initialize, usage: 'Usage: maestro init' };
