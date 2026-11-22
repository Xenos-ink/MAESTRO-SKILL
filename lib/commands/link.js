'use strict';

// P25 — `maestro link`: put the `maestro` command on PATH the orvex way —
// `npm link` inside the skill folder (the folder holding the RUNNING
// bin/maestro.js, never the cwd), so the global command is a symlink that
// always points at the skill folder. Then it checks that the global package
// resolves to this folder and prints the npm prefix bin directory (the one
// that receives the shim: <prefix> on Windows, <prefix>/bin elsewhere).
// npm's own environment (npm_config_prefix, npm_config_cache, ...) is
// honoured. Also exports the helpers `maestro unlink` and `maestro update`
// reuse.

const fs = require('node:fs');
const path = require('node:path');

const { runProgram } = require('../core/run.js');

const SKILL_DIR = path.resolve(__dirname, '..', '..');
const isWindows = process.platform === 'win32';

function packageName(skill = SKILL_DIR) {
  return JSON.parse(fs.readFileSync(path.join(skill, 'package.json'), 'utf8')).name;
}

function readVersion(skill = SKILL_DIR) {
  return fs.readFileSync(path.join(skill, 'VERSION'), 'utf8').trim();
}

function realpath(p) {
  const real = fs.realpathSync.native(p);
  return isWindows ? real.toLowerCase() : real;
}

// P26 — the npm global prefix, never trusting redacted text. npm prints any
// UUID- or token-shaped path segment of its own output as `***`, so the
// caller's npm_config_prefix (which npm honours verbatim) wins; otherwise
// `npm prefix -g` is used and flagged `redacted` when it contains `***`.
// Returns {ok, prefix, fromEnv, redacted, detail}.
function globalPrefix(skill, env) {
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'npm_config_prefix');
  if (key && env[key]) return { ok: true, prefix: path.resolve(env[key]), fromEnv: true, redacted: false };
  const res = runProgram('npm', ['prefix', '-g'], { cwd: skill, env });
  if (!res.ok) return { ok: false, detail: `npm prefix -g: ${res.detail}` };
  const prefix = res.stdout.trim().split('\n').pop().trim();
  return { ok: true, prefix, fromEnv: false, redacted: prefix.includes('***') };
}

// Returns {ok, binDir, detail, warning?}. Never throws for an npm failure.
function link(skill = SKILL_DIR, env = process.env) {
  const linked = runProgram('npm', ['link'], { cwd: skill, env });
  if (!linked.ok) return { ok: false, detail: `npm link: ${linked.detail}` };
  const pre = globalPrefix(skill, env);
  if (!pre.ok) return { ok: false, detail: pre.detail };
  const { prefix } = pre;
  const binDir = isWindows ? prefix : path.join(prefix, 'bin');
  const globalPkg = path.join(prefix, ...(isWindows ? [] : ['lib']), 'node_modules', packageName(skill));
  if (!pre.fromEnv && (pre.redacted || !fs.existsSync(globalPkg))) {
    return {
      ok: true,
      binDir: null,
      detail: `maestro -> ${skill}; command in npm's global bin directory`,
      warning: `npm link succeeded, but the link could not be verified because npm redacted the global prefix path in its output (${prefix})`,
    };
  }
  let points = false;
  try {
    points = realpath(globalPkg) === realpath(skill);
  } catch {
    points = false;
  }
  if (!points) return { ok: false, binDir, detail: `the global ${globalPkg} does not resolve to ${skill}` };
  return { ok: true, binDir, detail: `maestro -> ${skill}; command in ${binDir}` };
}

function unlink(skill = SKILL_DIR, env = process.env) {
  const name = packageName(skill);
  const res = runProgram('npm', ['unlink', '-g', name], { cwd: skill, env });
  return res.ok ? { ok: true, detail: `${name} removed from the global npm prefix` } : { ok: false, detail: `npm unlink: ${res.detail}` };
}

function usageError(message) {
  const err = new Error(message);
  err.code = 'USAGE';
  return err;
}

function run(ctx) {
  if ((ctx.rest || []).length > 0) throw usageError('Usage: maestro link');
  const res = link();
  if (!res.ok) throw new Error(`link failed: ${res.detail}`);
  process.stdout.write(`maestro: linked ${res.detail} (make sure that directory is on PATH)\n`);
  if (res.warning) process.stderr.write(`maestro: warning: ${res.warning}\n`);
  return 0;
}

module.exports = { name: 'link', run, SKILL_DIR, packageName, readVersion, link, unlink };
