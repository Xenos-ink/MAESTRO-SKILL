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

// Returns {ok, binDir, detail}. Never throws for an npm failure.
function link(skill = SKILL_DIR, env = process.env) {
  const linked = runProgram('npm', ['link'], { cwd: skill, env });
  if (!linked.ok) return { ok: false, detail: `npm link: ${linked.detail}` };
  const prefixRun = runProgram('npm', ['prefix', '-g'], { cwd: skill, env });
  if (!prefixRun.ok) return { ok: false, detail: `npm prefix -g: ${prefixRun.detail}` };
  const prefix = prefixRun.stdout.trim().split('\n').pop().trim();
  const binDir = isWindows ? prefix : path.join(prefix, 'bin');
  const globalPkg = path.join(prefix, ...(isWindows ? [] : ['lib']), 'node_modules', packageName(skill));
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
  return 0;
}

module.exports = { name: 'link', run, SKILL_DIR, packageName, readVersion, link, unlink };
