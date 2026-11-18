'use strict';

// P2 — `maestro init`: create .maestro/{project,session,evidence,archive,audit,
// host} in the current directory, the initial state and the genesis history
// line, and list the private .maestro dirs in .git/info/exclude once.
// state.json records audit_baseline {head, ts} (git HEAD at init, or null):
// `maestro audit verify` checks every change since it.
// Idempotent: on an initialized project it verifies the chain and only fills
// in missing dirs / exclude lines. Refused (exit 2) in the home directory or a
// filesystem root.

const fs = require('node:fs');
const path = require('node:path');

const audit = require('../core/audit.js');
const history = require('../core/history.js');
const paths = require('../core/paths.js');
const state = require('../core/state.js');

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

function run() {
  const root = process.cwd();
  if (paths.isHomeOrRoot(root)) {
    throw state.usageError(
      `maestro init: refusing to initialize in the home directory or a filesystem root (${root}); run it inside a project directory`,
    );
  }

  const existing = history.readStateFile(root);
  if (existing) {
    state.load(root); // TAMPER_DETECTED before anything else
  } else if (history.readHistory(root).length > 0) {
    throw history.gateError('TAMPER_DETECTED', 'history.jsonl exists but state.json is missing');
  }

  for (const dir of paths.LAYOUT_DIRS) {
    fs.mkdirSync(path.join(paths.maestroDir(root), dir), { recursive: true });
  }
  if (!existing) state.init(root, undefined, { audit_baseline: audit.baselineNow(root) });
  ensureExcludeLines(root);

  process.stdout.write(
    existing
      ? `maestro: already initialized at ${root} (state: ${existing.state})\n`
      : `maestro: initialized ${paths.maestroDir(root)} (state: ${state.INITIAL})\n`,
  );
  return 0;
}

module.exports = { name: 'init', run };
