'use strict';

// P27 — `maestro uninstall [--dry-run] [--yes] [--keep-config] [--project-data]`:
// remove the skill and everything related to it. The owner's act: inside an
// agent session it refuses OWNER_TERMINAL_REQUIRED (the `hooks remove` rule).
// Everything is checked and the plan (every path to delete) printed before
// anything changes; without --yes a terminal is asked, no terminal refuses
// CONFIRMATION_REQUIRED. Five steps, one line each,
// `step N: <name>: ok|skipped|failed (<detail>)`; a failed step stops the run:
//   1 hooks — remove our hooks (hooks/install.js remove) from every registry
//     project still on disk plus the current project, for the hosts recorded
//     (current project: also every host whose config carries our entries)
//   2 unlink — exactly `maestro unlink`
//   3 skill — `<npx> -y skills remove maestro -g -y` when the skills lock file
//     lists maestro (<npx> = env MAESTRO_NPX or npx); otherwise delete the
//     skill folder of the RUNNING bin/maestro.js, only when it holds SKILL.md
//     with `name: maestro` and bin/maestro.js (else NOT_A_MAESTRO_FOLDER) and
//     is neither the home directory nor a filesystem root
//   4 config — delete MAESTRO_HOME (skipped with --keep-config)
//   5 project data — delete the current project's .maestro/ (--project-data
//     only; otherwise kept)
// Every deleted directory is resolved with fs.realpathSync.native first.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const wizard = require('../cli/wizard.js');
const installer = require('../../hooks/install.js');
const { gateError } = require('../core/history.js');
const { requireOwnerTerminal } = require('../core/owner.js');
const paths = require('../core/paths.js');
const { runProgram } = require('../core/run.js');
const { readRegistry, forgetProject } = require('./hooks.js');
const { SKILL_DIR, unlink } = require('./link.js');
const { lockListsMaestro, hostsWithEntries } = require('./update.js');

const NPX_ARGS = ['-y', 'skills', 'remove', 'maestro', '-g', '-y'];
const OPTIONS = ['--dry-run', '--yes', '--keep-config', '--project-data'];
const USAGE = 'Usage: maestro uninstall [--dry-run] [--yes] [--keep-config] [--project-data]';
const isWindows = process.platform === 'win32';

function usageError(message) {
  const err = new Error(message);
  err.code = 'USAGE';
  return err;
}

function out(text) {
  process.stdout.write(`${text}\n`);
}

const fold = (p) => (isWindows ? p.toLowerCase() : p);

function realOrResolved(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

// True when dir (a real path) is a filesystem root or the user's home.
function isHomeOrFsRoot(dir) {
  if (path.parse(dir).root === dir) return true;
  const homes = [os.homedir(), process.env.HOME, process.env.USERPROFILE].filter(Boolean);
  return homes.some((h) => fold(realOrResolved(h)) === fold(dir));
}

// The real path of an existing directory we may delete; throws otherwise.
function deletable(dir, what) {
  const real = fs.realpathSync.native(dir);
  if (isHomeOrFsRoot(real)) {
    throw new Error(`refusing to delete ${what} ${dir}: it is the home directory or a filesystem root; nothing changed`);
  }
  return real;
}

// SKILL.md whose frontmatter carries `name: maestro`, and bin/maestro.js.
function isMaestroFolder(dir) {
  let text;
  try {
    text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
    if (!fs.statSync(path.join(dir, 'bin', 'maestro.js')).isFile()) return false;
  } catch {
    return false;
  }
  const lines = text.split(/\r?\n/);
  if (lines[0].trim() !== '---') return false;
  const end = lines.indexOf('---', 1);
  return lines.slice(1, end === -1 ? lines.length : end).some((line) => /^name:\s*maestro\s*$/.test(line));
}

function skillFolder() {
  let real;
  try {
    real = fs.realpathSync.native(SKILL_DIR);
  } catch {
    real = null;
  }
  if (!real || isHomeOrFsRoot(real) || !isMaestroFolder(real)) {
    throw gateError(
      'NOT_A_MAESTRO_FOLDER',
      `${SKILL_DIR} is not the maestro skill folder (it needs SKILL.md with name: maestro and bin/maestro.js, and must not be the home directory or a filesystem root); nothing changed`,
    );
  }
  return real;
}

// [{root, hosts}] whose hooks step 1 removes, and how many registry projects
// are gone from disk.
function hookTargets(root) {
  const list = [];
  let missing = 0;
  for (const entry of readRegistry()) {
    if (!fs.existsSync(entry.root)) {
      missing += 1;
      continue;
    }
    list.push({ root: entry.root, hosts: entry.hosts.filter((h) => installer.HOSTS.includes(h)) });
  }
  if (!paths.isHomeOrRoot(root)) {
    const here = hostsWithEntries(root);
    const found = list.find((p) => paths.norm(p.root) === paths.norm(root));
    if (found) found.hosts = [...new Set([...found.hosts, ...here])];
    else if (here.length > 0) list.push({ root, hosts: here });
  }
  return { list: list.filter((p) => p.hosts.length > 0), missing };
}

// Everything decided (and every deletion validated) before anything changes.
function buildPlan(opts, env) {
  const root = paths.projectRoot();
  const home = paths.globalHome();
  const plan = { opts, env, root, home, viaSkills: lockListsMaestro(env), targets: hookTargets(root) };
  if (!plan.viaSkills) plan.skillReal = skillFolder();
  if (!opts['keep-config'] && fs.existsSync(home)) plan.homeReal = deletable(home, 'MAESTRO_HOME');
  const data = paths.maestroDir(root);
  if (opts['project-data'] && fs.existsSync(data)) {
    if (paths.isHomeOrRoot(root) || paths.norm(data) === paths.norm(home)) {
      throw new Error(`refusing to delete ${data}: it is not a project's .maestro/; nothing changed`);
    }
    plan.dataReal = deletable(data, 'the project data');
  }
  plan.data = data;
  return plan;
}

const withReal = (p, real) => (real && fold(real) !== fold(path.resolve(p)) ? `${p} (real path ${real})` : p);

function printPlan(plan) {
  const verb = plan.opts['dry-run'] ? 'would' : 'will';
  out(`maestro uninstall plan${plan.opts['dry-run'] ? ' (dry run: nothing changes)' : ''}:`);
  for (const t of plan.targets.list) out(`  - ${verb} remove the MAESTRO hooks (${t.hosts.join(', ')}) of ${t.root}`);
  if (plan.targets.list.length === 0) out(`  - ${verb} find no project with MAESTRO hooks`);
  out(`  - ${verb} unlink the global maestro command and the bundled-skill links (npm unlink -g)`);
  if (plan.viaSkills) {
    out(`  - ${verb} remove the skill folder ${SKILL_DIR} with ${plan.env.MAESTRO_NPX || 'npx'} ${NPX_ARGS.join(' ')}`);
  } else {
    out(`  - ${verb} delete the skill folder ${withReal(SKILL_DIR, plan.skillReal)}`);
  }
  if (plan.homeReal) out(`  - ${verb} delete MAESTRO_HOME ${withReal(plan.home, plan.homeReal)}`);
  else out(`  - ${verb} keep MAESTRO_HOME ${plan.home}${plan.opts['keep-config'] ? ' (--keep-config)' : ' (not present)'}`);
  if (plan.dataReal) out(`  - ${verb} delete the project data ${withReal(plan.data, plan.dataReal)}`);
  else out(`  - ${verb} keep the project data (.maestro/ of every project)${plan.opts['project-data'] ? '' : '; --project-data deletes this project\'s'}`);
}

// Each step returns {status: 'ok'|'skipped'|'failed'|'would', detail}.
function stepHooks(plan, dry) {
  const { list, missing } = plan.targets;
  const gone = missing > 0 ? `; ${missing} registry project(s) no longer on disk skipped` : '';
  if (list.length === 0) return { status: 'skipped', detail: `no project carries MAESTRO hooks${gone}` };
  const names = list.map((t) => `${t.root} (${t.hosts.join(', ')})`).join('; ');
  if (dry) return { status: 'would', detail: `remove the MAESTRO hooks of ${names}${gone}` };
  for (const t of list) {
    for (const host of t.hosts) {
      try {
        installer.remove(t.root, host);
      } catch (err) {
        return { status: 'failed', detail: `${t.root} (${host}): ${err.message}` };
      }
      forgetProject(t.root, host);
    }
  }
  return { status: 'ok', detail: `${names}; foreign entries untouched${gone}` };
}

function stepUnlink(plan, dry) {
  if (dry) return { status: 'would', detail: 'run npm unlink -g maestro-skill and remove the bundled-skill links' };
  const res = unlink(SKILL_DIR, plan.env);
  const kept = (res.skills || []).filter((s) => s.state === 'kept');
  const detail = kept.length
    ? `${res.detail}; kept ${kept.map((s) => `${s.name} (${s.detail})`).join('; ')}`
    : res.detail;
  return { status: res.ok ? 'ok' : 'failed', detail };
}

function stepSkill(plan, dry) {
  if (plan.viaSkills) {
    const npx = plan.env.MAESTRO_NPX || 'npx';
    if (dry) return { status: 'would', detail: `run ${npx} ${NPX_ARGS.join(' ')}` };
    const res = runProgram(npx, NPX_ARGS, { env: plan.env });
    return res.ok ? { status: 'ok', detail: 'skills remove maestro' } : { status: 'failed', detail: res.detail };
  }
  if (dry) return { status: 'would', detail: `delete ${plan.skillReal}` };
  if (!isMaestroFolder(plan.skillReal)) return { status: 'failed', detail: `${plan.skillReal} is no longer the maestro skill folder` };
  fs.rmSync(plan.skillReal, { recursive: true, force: true });
  return fs.existsSync(plan.skillReal)
    ? { status: 'failed', detail: `${plan.skillReal} still exists` }
    : { status: 'ok', detail: `deleted ${plan.skillReal}` };
}

function stepConfig(plan, dry) {
  if (plan.opts['keep-config']) return { status: 'skipped', detail: `MAESTRO_HOME kept (--keep-config): ${plan.home}` };
  if (!plan.homeReal) return { status: 'skipped', detail: `no MAESTRO_HOME at ${plan.home}` };
  if (dry) return { status: 'would', detail: `delete ${plan.homeReal}` };
  fs.rmSync(plan.homeReal, { recursive: true, force: true });
  return { status: 'ok', detail: `deleted ${plan.homeReal}` };
}

function stepProjectData(plan, dry) {
  if (!plan.opts['project-data']) {
    return { status: 'skipped', detail: `project data kept (${plan.data}); --project-data deletes it` };
  }
  if (!plan.dataReal) return { status: 'skipped', detail: `no .maestro/ at ${plan.data}` };
  if (dry) return { status: 'would', detail: `delete ${plan.dataReal}` };
  fs.rmSync(plan.dataReal, { recursive: true, force: true });
  return { status: 'ok', detail: `deleted ${plan.dataReal}` };
}

// Never delete the skill folder while the process cwd is inside it.
function leaveSkillFolder(plan) {
  if (!plan.skillReal) return;
  const cwd = fold(realOrResolved(process.cwd()));
  const skill = fold(plan.skillReal);
  if (cwd === skill || cwd.startsWith(skill.endsWith(path.sep) ? skill : skill + path.sep)) {
    process.chdir(path.dirname(plan.skillReal));
  }
}

function runSteps(plan) {
  const dry = plan.opts['dry-run'];
  const steps = [
    ['hooks', () => stepHooks(plan, dry)],
    ['unlink', () => stepUnlink(plan, dry)],
    ['skill', () => stepSkill(plan, dry)],
    ['config', () => stepConfig(plan, dry)],
    ['project data', () => stepProjectData(plan, dry)],
  ];
  if (!dry) leaveSkillFolder(plan);
  for (let i = 0; i < steps.length; i += 1) {
    const [name, fn] = steps[i];
    let res;
    try {
      res = fn();
    } catch (err) {
      res = { status: 'failed', detail: err.message };
    }
    out(`step ${i + 1}: ${name}: ${res.status} (${res.detail})`);
    if (res.status === 'failed') {
      out(`maestro: uninstall stopped at step ${i + 1}`);
      return 1;
    }
  }
  out(dry ? 'maestro: dry run — nothing changed' : 'maestro: uninstalled');
  return 0;
}

function confirm(plan) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) => {
    let answered = false;
    rl.on('close', () => {
      if (!answered) resolve(false);
    });
    rl.question('maestro: remove everything listed above? Type "yes" to continue: ', (reply) => {
      answered = true;
      rl.close();
      resolve(/^y(es)?$/i.test(reply.trim()));
    });
  }).then((yes) => {
    if (yes) return runSteps(plan);
    out('maestro: uninstall cancelled; nothing changed');
    return 1;
  });
}

function run(ctx) {
  const rest = ctx.rest || [];
  const bad = rest.find((a) => !OPTIONS.includes(a));
  if (bad !== undefined) throw usageError(`maestro uninstall: unexpected argument "${bad}"\n${USAGE}`);
  const opts = Object.fromEntries(OPTIONS.map((o) => [o.slice(2), rest.includes(o)]));
  requireOwnerTerminal('maestro uninstall');

  const plan = buildPlan(opts, process.env);
  printPlan(plan);
  if (opts['dry-run'] || opts.yes) return runSteps(plan);
  if (!process.stdin.isTTY) {
    throw gateError(
      'CONFIRMATION_REQUIRED',
      'maestro uninstall asks for confirmation on a terminal and there is none; rerun with --yes to confirm (nothing changed)',
    );
  }
  return wizard.settle(confirm(plan));
}

module.exports = { name: 'uninstall', run };
