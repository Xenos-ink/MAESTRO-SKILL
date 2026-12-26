'use strict';

// P25 — `maestro update [--dry-run]`: update MAESTRO in one command. The
// owner's act: inside an agent session it refuses OWNER_TERMINAL_REQUIRED
// (the same rule as `maestro hooks remove`). Five steps, one line each,
// `step N: <name>: ok|skipped|failed (<detail>)`; a failed step stops the run
// with exit 1:
//   1 update the skill — `git -C <skill> pull --ff-only` in a git checkout,
//     else `<npx> -y skills update maestro -g -y` when the skills lock file
//     describes THIS folder (F-011: the running copy must be the install the
//     lock file names, else the skills CLI would update another install;
//     <npx> = env MAESTRO_NPX or npx), else failed with the reinstall command
//   2 link — exactly `maestro link`
//   3 verify — `node <skill>/bin/maestro.js --help` and
//     `node <skill>/scripts/verify-delegates.js` both exit 0
//   4 refresh hooks — only when the current project has .maestro/: re-run the
//     UPDATED skill's `hooks install` for every host whose config already
//     carries MAESTRO entries (keeping --advisory where it was recorded)
//   5 report — `maestro <old> -> <new>` from <skill>/VERSION
// `--dry-run` prints the same steps with "would" and changes nothing.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const installer = require('../../hooks/install.js');
const paths = require('../core/paths.js');
const { requireOwnerTerminal } = require('../core/owner.js');
const { runProgram } = require('../core/run.js');
const { SKILL_DIR, readVersion, link } = require('./link.js');
const cli = require('./shared/cli.js');

const NPX_ARGS = ['-y', 'skills', 'update', 'maestro', '-g', '-y'];
const REINSTALL = 'npx skills add Xenos-ink/MAESTRO-SKILL -g';
const USAGE = 'Usage: maestro update [--dry-run]';
const isWindows = process.platform === 'win32';

// Comparable form of a path: real path when it exists, case-folded on Windows.
const foldPath = (p) => (isWindows ? p.toLowerCase() : p);

function realOrNull(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
}

// The skills CLI lock file: <HOME>/.agents/.skill-lock.json (skill-lock.json
// is read too). "Lists maestro": a `skills` object with that key, or an array
// naming it.
//
// F-011: the name alone does not say WHICH install the skills CLI owns. The
// lock file may name the folder it installed (`skills.maestro.path`); an
// entry that names none is the skills CLI's global install.
function globalSkillFolder(env) {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  return path.join(home, '.agents', 'skills', 'maestro');
}

// The folder the lock file describes for maestro, or null when no lock file
// lists maestro.
function lockMaestroPath(env) {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  for (const name of ['.skill-lock.json', 'skill-lock.json']) {
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(path.join(home, '.agents', name), 'utf8'));
    } catch {
      continue;
    }
    const skills = doc && doc.skills;
    let entry = null;
    if (Array.isArray(skills)) {
      const hit = skills.find((s) => s === 'maestro' || (s && s.name === 'maestro'));
      if (hit === undefined) continue;
      entry = hit && typeof hit === 'object' ? hit : {};
    } else if (skills && typeof skills === 'object' && Object.prototype.hasOwnProperty.call(skills, 'maestro')) {
      entry = skills.maestro && typeof skills.maestro === 'object' ? skills.maestro : {};
    } else {
      continue;
    }
    const declared = typeof entry.path === 'string' && entry.path.trim() ? entry.path.trim() : null;
    return declared ? path.resolve(home, declared) : globalSkillFolder(env);
  }
  return null;
}

// "The lock file lists maestro" — the name-only rule, kept for callers that
// only ask whether maestro is registered at all.
function lockListsMaestro(env) {
  return lockMaestroPath(env) !== null;
}

// True when both paths name the same folder (resolved identity, so a
// symlinked path to that folder counts).
function sameFolder(a, b) {
  const ra = realOrNull(a);
  const rb = realOrNull(b);
  if (ra && rb) return foldPath(ra) === foldPath(rb);
  return foldPath(path.resolve(a)) === foldPath(path.resolve(b));
}

// F-011: the skills CLI may act only on the install the lock file
// describes. The RUNNING skill folder must be that folder — from any other
// copy (a clone, a project-scoped skill) the skills CLI would act on a
// different install than the plan names.
function skillsCliOwns(skill, env) {
  const locked = lockMaestroPath(env);
  if (!locked) return false;
  return sameFolder(skill, locked);
}

// Hosts whose project config already carries MAESTRO entries.
function hostsWithEntries(root) {
  return installer.HOSTS.filter((host) => {
    const buf = installer.readBuffer(installer.targetFile(root, host));
    if (!buf) return false;
    try {
      return installer.ourEntries(host, buf.toString('utf8'), installer.rel(root, installer.targetFile(root, host))).length > 0;
    } catch {
      return false; // an unparsable config is not ours to rewrite
    }
  });
}

// Each step returns {status: 'ok'|'skipped'|'failed'|'would', detail}.
function stepUpdateSkill(skill, env, dry) {
  if (fs.existsSync(path.join(skill, '.git'))) {
    if (dry) return { status: 'would', detail: `run git -C ${skill} pull --ff-only` };
    const res = runProgram(paths.gitExecutable(), ['-C', skill, 'pull', '--ff-only'], { env: { ...env, GIT_TERMINAL_PROMPT: '0' } });
    return res.ok ? { status: 'ok', detail: 'git pull --ff-only' } : { status: 'failed', detail: res.detail };
  }
  if (skillsCliOwns(skill, env)) {
    const npx = env.MAESTRO_NPX || 'npx';
    if (dry) return { status: 'would', detail: `run ${npx} ${NPX_ARGS.join(' ')}` };
    const res = runProgram(npx, NPX_ARGS, { env });
    return res.ok ? { status: 'ok', detail: 'skills update maestro' } : { status: 'failed', detail: res.detail };
  }
  return {
    status: dry ? 'would fail' : 'failed',
    detail: `not a git checkout and not the install the skills lock file describes; reinstall with: ${REINSTALL}`,
  };
}

function stepLink(skill, env, dry) {
  if (dry) return { status: 'would', detail: `run npm link in ${skill}` };
  const res = link(skill, env);
  return { status: res.ok ? 'ok' : 'failed', detail: res.warning ? `${res.detail}; warning: ${res.warning}` : res.detail };
}

function stepVerify(skill, env, dry) {
  const checks = [
    [path.join(skill, 'bin', 'maestro.js'), '--help'],
    [path.join(skill, 'scripts', 'verify-delegates.js')],
  ];
  if (dry) return { status: 'would', detail: 'run maestro --help and scripts/verify-delegates.js' };
  for (const args of checks) {
    const res = runProgram(process.execPath, args, { env });
    if (!res.ok) return { status: 'failed', detail: res.detail };
  }
  return { status: 'ok', detail: '--help and verify-delegates passed' };
}

function stepHooks(skill, env, dry) {
  const root = paths.projectRoot();
  if (!fs.existsSync(paths.maestroDir(root))) return { status: 'skipped', detail: 'no .maestro/ in this project' };
  const hosts = hostsWithEntries(root);
  if (hosts.length === 0) return { status: 'skipped', detail: 'no host carries MAESTRO hooks here' };
  if (dry) return { status: 'would', detail: `re-run hooks install for ${hosts.join(', ')}` };
  const bin = path.join(skill, 'bin', 'maestro.js');
  for (const host of hosts) {
    const record = installer.readRecord(root, host);
    const args = [bin, 'hooks', 'install', '--host', host, ...(record && record.advisory ? ['--advisory'] : [])];
    const res = runProgram(process.execPath, args, { cwd: root, env });
    if (!res.ok) return { status: 'failed', detail: `${host}: ${res.detail}` };
  }
  return { status: 'ok', detail: hosts.join(', ') };
}

function run(ctx) {
  const { opts, positional } = cli.parseOptions(ctx.rest || [], {
    flags: ['dry-run'],
    command: 'update',
    usage: USAGE,
  });
  if (positional.length) throw cli.usageError('update', `unexpected argument "${positional[0]}"`, USAGE);
  const dry = Boolean(opts['dry-run']);
  requireOwnerTerminal('maestro update');

  const env = process.env;
  const skill = SKILL_DIR;
  const oldVersion = readVersion(skill);
  const steps = [
    ['update the skill', () => stepUpdateSkill(skill, env, dry)],
    ['link', () => stepLink(skill, env, dry)],
    ['verify', () => stepVerify(skill, env, dry)],
    ['refresh hooks', () => stepHooks(skill, env, dry)],
    [
      'report',
      () =>
        dry
          ? { status: 'would', detail: `report maestro ${oldVersion} -> <pulled VERSION>` }
          : { status: 'ok', detail: `maestro ${oldVersion} -> ${readVersion(skill)}` },
    ],
  ];
  for (let i = 0; i < steps.length; i += 1) {
    const [name, fn] = steps[i];
    const res = fn();
    process.stdout.write(`step ${i + 1}: ${name}: ${res.status} (${res.detail})\n`);
    if (res.status === 'failed' || res.status === 'would fail') {
      process.stderr.write(`maestro: update stopped: step ${i + 1} (${name}) failed\n`);
      return 1;
    }
  }
  return 0;
}

module.exports = { name: 'update', run, usage: USAGE, lockListsMaestro, lockMaestroPath, skillsCliOwns, hostsWithEntries };
