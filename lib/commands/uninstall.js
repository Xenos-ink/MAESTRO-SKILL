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
//     describes the RUNNING folder (F-011: the path the lock file names, else
//     the global ~/.agents/skills/maestro; <npx> = env MAESTRO_NPX or npx);
//     otherwise delete the skill folder of the RUNNING bin/maestro.js — after
//     removing the host `maestro` links that resolve to it (F-024) — only
//     when it holds SKILL.md with `name: maestro` and bin/maestro.js (else
//     NOT_A_MAESTRO_FOLDER) and is neither the home directory nor a
//     filesystem root
//   4 config — delete MAESTRO_HOME (skipped with --keep-config)
//   5 project data — delete the current project's .maestro/ (--project-data
//     only; otherwise kept)
// Before anything changes the run refuses and deletes nothing when the folder
// it would delete holds the project data it promises to keep, a registered
// project root or a .git checkout (F-010), or when any deletion tree would
// remove or lie inside a path the plan promises kept (MAESTRO_HOME, the
// current project's data or either learning store), compared lexically and by
// real path; a dry run changes nothing anyway and shows that refusal in the
// plan.
// F-020: an unreadable or malformed project registry is warned about (the
// projects it holds cannot be checked) and is left unchanged; MAESTRO_HOME,
// which holds it, is kept in that state so the owner can still recover it.
// Every deleted directory is resolved with fs.realpathSync.native first.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const installer = require('../../hooks/install.js');
const { gateError } = require('../core/history.js');
const { requireOwnerTerminal } = require('../core/owner.js');
const paths = require('../core/paths.js');
const { runProgram } = require('../core/run.js');
const { registryState, forgetProject } = require('./hooks.js');
const { SKILL_DIR, unlink } = require('./link.js');
const { skillsCliOwns, hostsWithEntries } = require('./update.js');
const cli = require('./shared/cli.js');

const NPX_ARGS = ['-y', 'skills', 'remove', 'maestro', '-g', '-y'];
const OPTIONS = ['dry-run', 'yes', 'keep-config', 'project-data'];
const USAGE = 'Usage: maestro uninstall [--dry-run] [--yes] [--keep-config] [--project-data]';
const isWindows = process.platform === 'win32';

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

// True when child lies inside folder (or is folder itself), compared by
// resolved identity so a symlinked path counts as inside.
function isInside(child, folder) {
  const c = fold(realOrResolved(child));
  const f = fold(folder);
  return c === f || c.startsWith(f.endsWith(path.sep) ? f : f + path.sep);
}

// Lexical and canonical comparison forms of a path: the resolved path and
// the path with its existing prefix resolved through links (remaining
// segments appended), each case-folded on Windows.
function pathForms(p) {
  const lexical = fold(path.resolve(p));
  const resolved = path.resolve(p);
  let current = resolved;
  const tail = [];
  let canonical = lexical;
  for (;;) {
    try {
      const real = fs.realpathSync.native(current);
      canonical = fold(tail.length ? path.join(real, ...tail.reverse()) : real);
      break;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) break;
      tail.push(path.basename(current));
      current = parent;
    }
  }
  return lexical === canonical ? [lexical] : [lexical, canonical];
}

// True when a comparable form of outer is inner or one of its ancestors.
function formContains(outer, inner) {
  if (inner === outer) return true;
  const prefix = outer.endsWith(path.sep) ? outer : `${outer}${path.sep}`;
  return inner.startsWith(prefix);
}

// F1: a deletion tree (the skill folder, MAESTRO_HOME or the project data)
// must never hold a path the plan promises kept (MAESTRO_HOME, the current
// project's data or either learning store), nor lie inside one, compared
// lexically and through real-path aliases. Returns {code, target, what} for
// the first overlap, or null.
function overlapViolation(plan) {
  const deletions = [];
  if (!plan.refusal) {
    deletions.push({ target: 'skill', label: 'the skill folder', paths: [SKILL_DIR, plan.skillReal] });
  }
  if (plan.homeReal) {
    deletions.push({ target: 'home', label: 'MAESTRO_HOME', paths: [plan.home, plan.homeReal] });
  }
  if (plan.dataReal) {
    deletions.push({ target: 'data', label: 'the project data', paths: [plan.data, plan.dataReal] });
  }
  const kept = [];
  if (!plan.homeReal) {
    kept.push({ label: 'MAESTRO_HOME', path: plan.home });
    kept.push({ label: 'global learning store', path: paths.globalLearningDir(plan.home) });
  }
  if (!plan.dataReal) {
    kept.push({ label: 'project data', path: plan.data });
    kept.push({ label: 'project learning store', path: paths.learningDir(plan.root) });
  }
  for (const deletion of deletions) {
    const delForms = deletion.paths.flatMap(pathForms);
    const target = deletion.paths[deletion.paths.length - 1];
    for (const keep of kept) {
      const keepForms = pathForms(keep.path);
      if (delForms.some((d) => keepForms.some((k) => formContains(d, k)))) {
        return {
          code: 'OVERLAPPING_PATHS',
          target: deletion.target,
          what: `deleting ${deletion.label} ${target} would remove the kept ${keep.label} ${keep.path}`,
        };
      }
      if (delForms.some((d) => keepForms.some((k) => formContains(k, d)))) {
        return {
          code: 'OVERLAPPING_PATHS',
          target: deletion.target,
          what: `deleting ${deletion.label} ${target} would remove part of the kept ${keep.label} ${keep.path}`,
        };
      }
    }
  }
  return null;
}

// F-010 — what the folder this command deletes holds that must survive: the
// project data the plan promises to keep, a registered project root or a git
// checkout. Returns {code, what} for the first violation, or null.
function containmentViolation(plan) {
  const tree = plan.skillReal;
  if (fs.existsSync(path.join(tree, '.git'))) {
    return { code: 'GIT_CHECKOUT_IN_SKILL_FOLDER', what: 'it holds a .git checkout' };
  }
  if (!plan.opts['project-data'] && isInside(plan.data, tree)) {
    return { code: 'PROJECT_DATA_INSIDE_SKILL_FOLDER', what: `the project data ${plan.data} lies inside it` };
  }
  for (const entry of plan.registry.entries) {
    if (isInside(entry.root, tree)) {
      return { code: 'PROJECT_ROOT_INSIDE_SKILL_FOLDER', what: `the registered project root ${entry.root} lies inside it` };
    }
  }
  return null;
}

// The host skills folders a `maestro` entry may live in (the same host list
// lib/commands/link.js uses).
const HOST_CONFIG_DIRS = ['.claude', '.agents', '.codex', '.kimi-code', '.zcode', '.opencode', '.cursor'];

function hostSkillDirs(skill, env, cwd) {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const dirs = [];
  const add = (dir) => {
    if (dir && !dirs.some((d) => fold(d) === fold(dir))) dirs.push(dir);
  };
  // The skill's parent only when it is a host skills folder.
  if (path.basename(path.dirname(skill)) === 'skills') add(path.dirname(skill));
  for (const config of HOST_CONFIG_DIRS) {
    add(path.join(home, config, 'skills'));
    add(path.join(cwd, config, 'skills'));
  }
  if (env.CLAUDE_CONFIG_DIR) add(path.join(env.CLAUDE_CONFIG_DIR, 'skills'));
  if (env.CODEX_HOME) add(path.join(env.CODEX_HOME, 'skills'));
  return dirs.filter((dir) => {
    try {
      return fs.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  });
}

// F-024 — the host `maestro` entries that are LINKS to the folder we are
// about to delete. A real folder is never touched. Returns the removed
// entries.
function removeHostSkillLinks(skillReal, env, cwd) {
  const removed = [];
  for (const dir of hostSkillDirs(skillReal, env, cwd)) {
    const entry = path.join(dir, 'maestro');
    let stat;
    try {
      stat = fs.lstatSync(entry);
    } catch {
      continue;
    }
    if (!stat.isSymbolicLink()) continue;
    if (fold(realOrResolved(entry)) !== fold(skillReal)) continue;
    try {
      fs.unlinkSync(entry);
    } catch {
      fs.rmdirSync(entry); // a Windows junction
    }
    removed.push(entry);
  }
  return removed;
}

// [{root, hosts}] whose hooks step 1 removes, and how many registry projects
// are gone from disk.
function hookTargets(root, entries) {
  const list = [];
  let missing = 0;
  for (const entry of entries) {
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
  const skillReal = skillFolder();
  const data = paths.maestroDir(root);
  // F-020: an unreadable or malformed registry is reported and left
  // unchanged; the projects it holds cannot be checked, so the plan says so.
  const registry = registryState();
  const registryBroken = registry.state !== 'absent' && registry.state !== 'ok';
  if (registryBroken) {
    process.stderr.write(
      `maestro: warning: the project registry ${registry.file} is ${registry.state} (${registry.reason}); the projects it holds cannot be checked, and it was left unchanged\n`,
    );
  }
  const plan = {
    opts,
    env,
    root,
    home,
    skillReal,
    data,
    cwd: process.cwd(),
    registry,
    registryBroken,
    // F-011: the skills CLI route is taken only when the RUNNING folder is
    // the install the lock file describes; from any other copy this command
    // treats the running copy as the manual install it is.
    viaSkills: skillsCliOwns(skillReal, env),
    targets: hookTargets(root, registry.entries),
  };
  // F-010: a real run refuses and deletes nothing; a dry run changes nothing
  // either way, so it shows the refusal in the plan instead.
  plan.refusal = containmentViolation(plan);
  if (plan.refusal && !opts['dry-run']) {
    throw gateError(
      plan.refusal.code,
      `refusing to delete ${plan.skillReal}: ${plan.refusal.what} (nothing changed)`,
    );
  }
  // F-020: MAESTRO_HOME holds the registry and its backup; when the registry
  // cannot be read it is kept, so the owner can still recover it.
  if (!opts['keep-config'] && !registryBroken && fs.existsSync(home)) {
    plan.homeReal = deletable(home, 'MAESTRO_HOME');
  }
  if (opts['project-data'] && fs.existsSync(data)) {
    if (paths.isHomeOrRoot(root) || paths.norm(data) === paths.norm(home)) {
      throw new Error(`refusing to delete ${data}: it is not a project's .maestro/; nothing changed`);
    }
    plan.dataReal = deletable(data, 'the project data');
  }
  // F1: refuse overlapping delete/keep plans before anything changes; a dry
  // run changes nothing either way, so it shows the refusal in the plan.
  plan.overlap = overlapViolation(plan);
  if (plan.overlap && !opts['dry-run']) {
    throw gateError(plan.overlap.code, `refusing to run uninstall: ${plan.overlap.what} (nothing changed)`);
  }
  return plan;
}

const withReal = (p, real) => (real && fold(real) !== fold(path.resolve(p)) ? `${p} (real path ${real})` : p);

function printPlan(plan) {
  const verb = plan.opts['dry-run'] ? 'would' : 'will';
  const globalLearning = paths.globalLearningDir(plan.home);
  const projectLearning = paths.learningDir(plan.root);
  const overlap = plan.overlap || null;
  out(`maestro uninstall plan${plan.opts['dry-run'] ? ' (dry run: nothing changes)' : ''}:`);
  for (const t of plan.targets.list) out(`  - ${verb} remove the MAESTRO hooks (${t.hosts.join(', ')}) of ${t.root}`);
  if (plan.targets.list.length === 0) out(`  - ${verb} find no project with MAESTRO hooks`);
  out(`  - ${verb} unlink the global maestro command and the bundled-skill links (npm unlink -g)`);
  if (plan.refusal) {
    out(`  - ${verb} refuse to delete the skill folder ${plan.skillReal} (${plan.refusal.what})`);
  } else if (overlap && overlap.target === 'skill') {
    out(`  - ${verb} refuse to delete the skill folder ${plan.skillReal} (${overlap.what})`);
  } else if (plan.viaSkills) {
    out(`  - ${verb} remove the skill folder ${withReal(SKILL_DIR, plan.skillReal)} with ${plan.env.MAESTRO_NPX || 'npx'} ${NPX_ARGS.join(' ')}`);
  } else {
    out(`  - ${verb} delete the skill folder ${withReal(SKILL_DIR, plan.skillReal)}`);
  }
  if (plan.homeReal) {
    if (overlap && overlap.target === 'home') {
      out(`  - ${verb} refuse to delete MAESTRO_HOME ${withReal(plan.home, plan.homeReal)} (${overlap.what})`);
      out(`  - ${verb} refuse to delete the global learning store ${globalLearning} (${overlap.what})`);
    } else {
      out(`  - ${verb} delete MAESTRO_HOME ${withReal(plan.home, plan.homeReal)}`);
      out(`  - ${verb} delete the global learning store ${globalLearning} (inside MAESTRO_HOME)`);
    }
  } else {
    const why = plan.opts['keep-config']
      ? ' (--keep-config)'
      : plan.registryBroken
        ? ' (the project registry there is unreadable or malformed)'
        : ' (not present)';
    out(`  - ${verb} keep MAESTRO_HOME ${plan.home}${why}`);
    out(`  - ${verb} keep the global learning store ${globalLearning}${why}`);
  }
  if (plan.dataReal) {
    if (overlap && overlap.target === 'data') {
      out(`  - ${verb} refuse to delete the project data ${withReal(plan.data, plan.dataReal)} (${overlap.what})`);
      out(`  - ${verb} refuse to delete the project learning store ${projectLearning} (${overlap.what})`);
    } else {
      out(`  - ${verb} delete the project data ${withReal(plan.data, plan.dataReal)}`);
      out(`  - ${verb} delete the project learning store ${projectLearning} (inside the project data)`);
    }
  } else {
    out(`  - ${verb} keep the project data (.maestro/ of every project)${plan.opts['project-data'] ? '' : '; --project-data deletes this project\'s'}`);
    out(
      `  - ${verb} keep the project learning store ${projectLearning} (${
        plan.opts['project-data'] ? 'not present' : 'inside the kept project data; --project-data deletes it'
      })`,
    );
  }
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
  const refusal = plan.refusal || (plan.overlap && plan.overlap.target === 'skill' ? plan.overlap : null);
  if (refusal) {
    return { status: 'would', detail: `refuse to delete ${plan.skillReal} (${refusal.what})` };
  }
  if (plan.viaSkills) {
    const npx = plan.env.MAESTRO_NPX || 'npx';
    if (dry) return { status: 'would', detail: `run ${npx} ${NPX_ARGS.join(' ')}` };
    const res = runProgram(npx, NPX_ARGS, { env: plan.env });
    return res.ok ? { status: 'ok', detail: 'skills remove maestro' } : { status: 'failed', detail: res.detail };
  }
  if (dry) return { status: 'would', detail: `delete ${plan.skillReal}` };
  if (!isMaestroFolder(plan.skillReal)) return { status: 'failed', detail: `${plan.skillReal} is no longer the maestro skill folder` };
  // F-024: the host links to this folder go first, so no host keeps a
  // `maestro` entry pointing at a folder that is about to disappear.
  const links = removeHostSkillLinks(plan.skillReal, plan.env, plan.cwd);
  fs.rmSync(plan.skillReal, { recursive: true, force: true });
  if (fs.existsSync(plan.skillReal)) return { status: 'failed', detail: `${plan.skillReal} still exists` };
  const detail = links.length
    ? `deleted ${plan.skillReal}; removed the host maestro link(s) ${links.join(', ')}`
    : `deleted ${plan.skillReal}`;
  return { status: 'ok', detail };
}

function stepConfig(plan, dry) {
  if (plan.opts['keep-config']) return { status: 'skipped', detail: `MAESTRO_HOME kept (--keep-config): ${plan.home}` };
  if (plan.registryBroken) {
    return {
      status: 'skipped',
      detail: `MAESTRO_HOME kept (the project registry ${plan.registry.file} is ${plan.registry.state}): ${plan.home}`,
    };
  }
  if (!plan.homeReal) return { status: 'skipped', detail: `no MAESTRO_HOME at ${plan.home}` };
  if (plan.overlap && plan.overlap.target === 'home') {
    return { status: 'would', detail: `refuse to delete ${plan.homeReal} (${plan.overlap.what})` };
  }
  if (dry) return { status: 'would', detail: `delete ${plan.homeReal}` };
  fs.rmSync(plan.homeReal, { recursive: true, force: true });
  return { status: 'ok', detail: `deleted ${plan.homeReal}` };
}

function stepProjectData(plan, dry) {
  if (!plan.opts['project-data']) {
    return { status: 'skipped', detail: `project data kept (${plan.data}); --project-data deletes it` };
  }
  if (!plan.dataReal) return { status: 'skipped', detail: `no .maestro/ at ${plan.data}` };
  if (plan.overlap && plan.overlap.target === 'data') {
    return { status: 'would', detail: `refuse to delete ${plan.dataReal} (${plan.overlap.what})` };
  }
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
    return 0;
  });
}

function run(ctx) {
  const { opts, positional } = cli.parseOptions(ctx.rest || [], {
    flags: OPTIONS,
    command: 'uninstall',
    usage: USAGE,
  });
  if (positional.length) throw cli.usageError('uninstall', `unexpected argument "${positional[0]}"`, USAGE);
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
  return confirm(plan);
}

module.exports = { name: 'uninstall', run, usage: USAGE };
