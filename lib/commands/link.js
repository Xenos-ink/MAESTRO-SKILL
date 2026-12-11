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
const os = require('node:os');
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

// P29 — the global command's shims. npm writes them only at link/install
// time: from a bin/maestro.js WITHOUT the `#!/usr/bin/env node` line they call
// maestro.js directly (Windows then opens it with its file association), and
// updating the skill folder never rewrites them. The shim files of a prefix:
// <prefix>/maestro.ps1 and <prefix>/maestro.cmd on Windows, <prefix>/bin/maestro
// elsewhere (a symlink to bin/maestro.js there).
const SHEBANG = '#!/usr/bin/env node';
// `node` as a program word, case-sensitive: not the `node` of `node_modules`
// (no word boundary before `_`) and not npm's prose comment "builds of Node".
const RUNS_NODE = /\bnode\b/;

function shimFiles(prefix) {
  return isWindows ? [path.join(prefix, 'maestro.ps1'), path.join(prefix, 'maestro.cmd')] : [path.join(prefix, 'bin', 'maestro')];
}

// Read-only. Returns {file, node} for an existing shim, null when it is absent.
function readShim(file) {
  let st;
  try {
    st = fs.lstatSync(file);
  } catch {
    return null;
  }
  try {
    const text = fs.readFileSync(file, 'utf8');
    // A symlink runs the target itself: ok exactly when it starts with the shebang.
    const node = st.isSymbolicLink() ? text.split('\n')[0].replace(/\r$/, '') === SHEBANG : RUNS_NODE.test(text);
    return { file, node };
  } catch {
    return { file, node: false }; // a dangling or unreadable shim cannot run node
  }
}

// The state of the shims under prefix: {state: 'ok'|'stale'|'not linked', shim}.
function shimState(prefix) {
  const shims = shimFiles(prefix).map(readShim).filter(Boolean);
  if (shims.length === 0) return { state: 'not linked', shim: null };
  const bad = shims.find((s) => !s.node);
  return bad ? { state: 'stale', shim: bad.file } : { state: 'ok', shim: shims[0].file };
}

// Doctor's `command` facts for the global prefix, read-only:
// {state, shim, fix, detail?}; state 'unknown' when the prefix is unknown.
function commandState(skill = SKILL_DIR, env = process.env) {
  const pre = globalPrefix(skill, env);
  if (!pre.ok) return { state: 'unknown', shim: null, fix: null, detail: pre.detail };
  if (pre.redacted) return { state: 'unknown', shim: null, fix: null, detail: `npm redacted the global prefix path in its output (${pre.prefix})` };
  const res = shimState(pre.prefix);
  return { ...res, fix: res.state === 'stale' ? `node ${path.join(skill, 'bin', 'maestro.js')} link` : null };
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
  // P29 — read back the shims npm just wrote; a stale one is a failed link.
  const shims = shimState(prefix);
  if (shims.state === 'stale') {
    return { ok: false, binDir, detail: `the generated shim does not call node (${shims.shim}); ${path.join(skill, 'bin', 'maestro.js')} must start with "${SHEBANG}"` };
  }
  return { ok: true, binDir, detail: `maestro -> ${skill}; command in ${binDir}`, skills: linkSkills(skill, env) };
}

// ---------------------------------------------------------------------------
// Bundled skills (D-004)
//
// `<skill>/skills/<name>/SKILL.md` holds every separately invoked skill (today
// maestro-review, later maestro-test). `maestro link` puts each one in every
// host skills folder that already carries `maestro` as this very folder, so a
// host that finds `/maestro` also finds `/maestro-review`. The list is data:
// scanning skills/*/SKILL.md means a new phase adds a skill without touching
// this file.
//
// A destination is a directory junction on Windows (like the root skill), a
// directory symlink elsewhere; where links are refused it is a copy, marked
// with .maestro-managed so `maestro unlink` can tell it from a user's folder.
// Nothing is ever deleted or replaced unless MAESTRO created it.
// ---------------------------------------------------------------------------

const MARKER = '.maestro-managed';
const HOST_CONFIG_DIRS = ['.claude', '.agents', '.codex', '.kimi-code', '.zcode', '.opencode', '.cursor'];

const fold = (p) => (isWindows ? path.resolve(p).toLowerCase() : path.resolve(p));

function realOrNull(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
}

function samePath(a, b) {
  const ra = realOrNull(a);
  const rb = realOrNull(b);
  if (ra && rb) return fold(ra) === fold(rb);
  return fold(a) === fold(b);
}

// The frontmatter `name` of a skill file, else its folder name.
function skillName(dir) {
  try {
    const text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
    const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    const name = block && /^name:\s*(\S+)\s*$/m.exec(block[1]);
    if (name) return name[1];
  } catch {
    // fall through to the folder name
  }
  return path.basename(dir);
}

// [{name, target}] for every bundled skills/<dir>/SKILL.md, sorted by name.
function bundledSkills(skill = SKILL_DIR) {
  const root = path.join(skill, 'skills');
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(root, e.name, 'SKILL.md')))
    .map((e) => ({ name: skillName(path.join(root, e.name)), target: path.join(root, e.name) }))
    .filter((s) => /^[A-Za-z0-9._-]+$/.test(s.name))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Every existing host skills directory a link may live in: the skill's own
// parent (manual clone or the skills CLI's ~/.agents/skills copy), the known
// host folders under home and the project, and host config overrides.
function hostSkillDirs(skill, env = process.env, cwd = process.cwd()) {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const dirs = [];
  const add = (dir) => {
    if (dir && !dirs.some((d) => fold(d) === fold(dir))) dirs.push(dir);
  };
  add(path.dirname(skill));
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

// Host skills directories whose `maestro` entry resolves to this skill folder.
function hostDirsWithMaestro(skill, env = process.env, cwd = process.cwd()) {
  return hostSkillDirs(skill, env, cwd).filter((dir) => {
    const entry = path.join(dir, 'maestro');
    return fs.existsSync(entry) && samePath(entry, skill);
  });
}

function readMarker(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, MARKER), 'utf8'));
  } catch {
    return null;
  }
}

// {state, path, detail?}; state: linked | copied | exists | failed.
function linkOne(target, dest) {
  let stat = null;
  try {
    stat = fs.lstatSync(dest);
  } catch {
    // absent: create it
  }
  if (stat) {
    if (stat.isSymbolicLink()) {
      return samePath(dest, target) ? { state: 'linked', path: dest } : { state: 'exists', path: dest };
    }
    if (stat.isDirectory()) {
      const marker = readMarker(dest);
      if (marker && typeof marker.source === 'string' && samePath(marker.source, target)) {
        fs.rmSync(dest, { recursive: true, force: true });
        stat = null;
      } else {
        return { state: 'exists', path: dest };
      }
    }
    if (stat) return { state: 'exists', path: dest };
  }
  try {
    fs.symlinkSync(target, dest, isWindows ? 'junction' : 'dir');
    return { state: 'linked', path: dest };
  } catch (linkError) {
    try {
      fs.cpSync(target, dest, { recursive: true });
      fs.writeFileSync(path.join(dest, MARKER), `${JSON.stringify({ source: target }, null, 2)}\n`);
      return { state: 'copied', path: dest, detail: linkError.message };
    } catch (copyError) {
      return { state: 'failed', path: dest, detail: copyError.message };
    }
  }
}

// Link every bundled skill next to maestro in every host skills folder that
// carries it. Returns [{name, state, path, detail?}].
function linkSkills(skill = SKILL_DIR, env = process.env, cwd = process.cwd()) {
  const skills = bundledSkills(skill);
  if (skills.length === 0) return [];
  const results = [];
  for (const dir of hostDirsWithMaestro(skill, env, cwd)) {
    for (const bundled of skills) {
      results.push({ name: bundled.name, ...linkOne(bundled.target, path.join(dir, bundled.name)) });
    }
  }
  return results;
}

// {state, path} when dest is a link/copy MAESTRO made for target; null otherwise.
function ownedDestination(target, dest) {
  let stat;
  try {
    stat = fs.lstatSync(dest);
  } catch {
    return null;
  }
  if (stat.isSymbolicLink()) {
    let points = realOrNull(dest);
    if (!points) {
      try {
        points = path.resolve(path.dirname(dest), fs.readlinkSync(dest));
      } catch {
        points = null;
      }
    }
    return points && samePath(points, target) ? { state: 'linked', path: dest } : null;
  }
  if (stat.isDirectory()) {
    const marker = readMarker(dest);
    if (marker && typeof marker.source === 'string' && samePath(marker.source, target)) {
      return { state: 'copied', path: dest };
    }
  }
  return null;
}

// Remove only the links/copies MAESTRO made; a user's folder is left alone.
function unlinkSkills(skill = SKILL_DIR, env = process.env, cwd = process.cwd()) {
  const skills = bundledSkills(skill);
  const results = [];
  for (const dir of hostSkillDirs(skill, env, cwd)) {
    for (const bundled of skills) {
      const dest = path.join(dir, bundled.name);
      const owned = ownedDestination(bundled.target, dest);
      if (!owned) continue;
      try {
        if (owned.state === 'linked') {
          try {
            fs.unlinkSync(dest);
          } catch {
            fs.rmSync(dest, { recursive: true, force: true });
          }
        } else {
          fs.rmSync(dest, { recursive: true, force: true });
        }
        results.push({ name: bundled.name, state: 'removed', path: dest });
      } catch (err) {
        results.push({ name: bundled.name, state: 'failed', path: dest, detail: err.message });
      }
    }
  }
  return results;
}

// Read-only: [{name, state, path?}] with state linked | copied | not linked.
function skillsState(skill = SKILL_DIR, env = process.env, cwd = process.cwd()) {
  const dirs = hostSkillDirs(skill, env, cwd);
  return bundledSkills(skill).map((bundled) => {
    for (const dir of dirs) {
      const dest = path.join(dir, bundled.name);
      const owned = ownedDestination(bundled.target, dest);
      if (owned) return { name: bundled.name, state: owned.state, path: dest };
    }
    return { name: bundled.name, state: 'not linked' };
  });
}

function unlink(skill = SKILL_DIR, env = process.env) {
  const skills = unlinkSkills(skill, env);
  const name = packageName(skill);
  const res = runProgram('npm', ['unlink', '-g', name], { cwd: skill, env });
  return res.ok
    ? { ok: true, detail: `${name} removed from the global npm prefix`, skills }
    : { ok: false, detail: `npm unlink: ${res.detail}`, skills };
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
  for (const skill of res.skills || []) {
    if (skill.state === 'linked' || skill.state === 'copied') {
      process.stdout.write(`maestro: ${skill.name} ${skill.state} (${skill.path})\n`);
    } else if (skill.state === 'exists') {
      process.stderr.write(`maestro: warning: ${skill.path} exists and MAESTRO did not create it; left unchanged\n`);
    } else {
      process.stderr.write(`maestro: warning: could not link ${skill.name} at ${skill.path} (${skill.detail})\n`);
    }
  }
  if (res.warning) process.stderr.write(`maestro: warning: ${res.warning}\n`);
  return 0;
}

module.exports = {
  name: 'link',
  run,
  SKILL_DIR,
  packageName,
  readVersion,
  link,
  unlink,
  commandState,
  bundledSkills,
  linkSkills,
  unlinkSkills,
  skillsState,
};
