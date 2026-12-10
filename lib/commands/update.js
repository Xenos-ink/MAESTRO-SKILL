'use strict';

// P25 — `maestro update [--dry-run]`: update MAESTRO in one command. The
// owner's act: inside an agent session it refuses OWNER_TERMINAL_REQUIRED
// (the same rule as `maestro hooks remove`). Five steps, one line each,
// `step N: <name>: ok|skipped|failed (<detail>)`; a failed step stops the run
// with exit 1:
//   1 update the skill — `git -C <skill> pull --ff-only` in a git checkout,
//     else `<npx> -y skills update maestro -g -y` when the skills lock file
//     lists maestro (<npx> = env MAESTRO_NPX or npx), else failed with the
//     reinstall command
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

const NPX_ARGS = ['-y', 'skills', 'update', 'maestro', '-g', '-y'];
const REINSTALL = 'npx skills add Xenos-ink/MAESTRO-SKILL -g';
const USAGE = 'Usage: maestro update [--dry-run]';

function usageError(message) {
  const err = new Error(message);
  err.code = 'USAGE';
  return err;
}

// The skills CLI lock file: <HOME>/.agents/.skill-lock.json (skill-lock.json
// is read too). "Lists maestro": a `skills` object with that key, or an array
// naming it.
function lockListsMaestro(env) {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  for (const name of ['.skill-lock.json', 'skill-lock.json']) {
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(path.join(home, '.agents', name), 'utf8'));
    } catch {
      continue;
    }
    const skills = doc && doc.skills;
    if (Array.isArray(skills) && skills.some((s) => s === 'maestro' || (s && s.name === 'maestro'))) return true;
    if (skills && typeof skills === 'object' && Object.prototype.hasOwnProperty.call(skills, 'maestro')) return true;
  }
  return false;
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
    const res = runProgram('git', ['-C', skill, 'pull', '--ff-only'], { env: { ...env, GIT_TERMINAL_PROMPT: '0' } });
    return res.ok ? { status: 'ok', detail: 'git pull --ff-only' } : { status: 'failed', detail: res.detail };
  }
  if (lockListsMaestro(env)) {
    const npx = env.MAESTRO_NPX || 'npx';
    if (dry) return { status: 'would', detail: `run ${npx} ${NPX_ARGS.join(' ')}` };
    const res = runProgram(npx, NPX_ARGS, { env });
    return res.ok ? { status: 'ok', detail: 'skills update maestro' } : { status: 'failed', detail: res.detail };
  }
  return {
    status: dry ? 'would fail' : 'failed',
    detail: `not a git checkout and not in the skills lock file; reinstall with: ${REINSTALL}`,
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
  const rest = ctx.rest || [];
  if (rest.some((a) => a !== '--dry-run')) throw usageError(USAGE);
  const dry = rest.includes('--dry-run');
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

module.exports = { name: 'update', run, lockListsMaestro, hostsWithEntries };
