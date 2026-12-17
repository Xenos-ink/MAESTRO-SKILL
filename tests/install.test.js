'use strict';

// P10 acceptance tests — project-level hook installer, read-only doctor and
// the bare `-h` wiring (master mission §6.7 and phase P10). Written
// test-first: the implementation (hooks/install.js, hooks/doctor.js,
// hooks/adapters/**, lib/commands/{hooks,doctor}.js) does not exist yet, so
// every test below fails today — `hooks` and `doctor` are unknown commands
// (exit 2) and bare `maestro -h` installs nothing.
//
// ============================================================================
// FIXED CONTRACT UNDER TEST (the implementer must meet exactly this)
// ============================================================================
// Commands (run with cwd = a temp git project; global home is MAESTRO_HOME,
// always a temp dir via withHome()):
//   maestro hooks install [--host <id>] [--dry-run] [--advisory]
//   maestro hooks remove  [--host <id>]
//   maestro hooks status                       (read-only)
//   maestro hooks restore [--host <id>]
//   maestro doctor [--json]                    (read-only, never writes)
//   bare `maestro -h`, `maestro -h -d`, `maestro -d -h`  (install for the
//     detected host; tests force it with env MAESTRO_HOST=claude-code)
//   Default host when --host is absent: env MAESTRO_HOST, else claude-code.
// Exit codes (lib/cli/main.js): 0 ok; 1 runtime failure; 2 usage error /
// refused location; 3 gate refusal with the code word on stderr.
// Code words: FOREIGN_DRIFT (restore refused after a foreign post-backup
// edit, exit 3); UNSUPPORTED_ENGINE (unknown --host, exit 2). The refused
// locations (home directory, filesystem root) exit 2 and the stderr names
// home/root (pattern: reference hooks/cli.js:97-120, 25-31).
// Host ids (owner rule: only engines present in delegate-skills, exactly the
// five targets): claude-code, codex, kimi-code, zcode, opencode. Anything
// else (e.g. cursor) is refused with UNSUPPORTED_ENGINE.
// Ownership of a config entry = its command (for process-type entries: the
// args joined with spaces — reference hooks/install.js:321-332) contains
// `maestro-hook.js` and `--host <id>`. Every hook entry invokes THIS
// checkout's absolute path: `node <abs>/hooks/core/maestro-hook.js --host
// <id> --event <normalized>` (contract; hooks/core/maestro-hook.js:4-12).
// Installer rules (ported from reference hooks/install.js:302-812):
//   - merging is idempotent; foreign entries survive install AND remove;
//   - the first install backs the target config up ONCE (exact pre-install
//     bytes) under <root>/.maestro/host/backups/ — a second install never
//     overwrites it (maybeBackup, install.js:726-738; backup only when the
//     target file existed before, install.js:1079/1120);
//   - `restore` copies the backup back when the config carries no FOREIGN
//     changes since the backup (foreign-fingerprint comparison,
//     install.js:776-812), and refuses with FOREIGN_DRIFT otherwise;
//   - `--dry-run` computes and prints the result but writes nothing at all
//     (no config, no backup — install.js:1075-1078, 1116-1119);
//   - refused in the home directory and at a filesystem root (exit 2).
// Doctor (ported from reference hooks/doctor.js): read-only; `maestro doctor
// --json` prints a JSON ARRAY of per-host facts, each with string `host` and
// `state` (doctor.js:313-315, 152-294). States (mission §6.7): `installed`,
// `not-installed`, `broken`, `foreign-contaminated`, `backup-pending`.
//
// PER-HOST CONFIG SHAPES (each expectation cites its source; the reference
// is a host-hook installer checkout, not shipped):
//
// claude-code — .claude/settings.json, top-level `hooks` map of grouped
//   entries {matcher?, hooks: [{type:'command', command, timeout}]}
//   (install.js:110-145; adapter README:42-51, timeout in seconds README:75).
//   Events wired: SessionStart, UserPromptSubmit (0.4.0: the delegation-mode
//   reminder), PreToolUse, PostToolUse, PostToolUseFailure, Stop, PreCompact,
//   SessionEnd. The PreToolUse matcher covers
//   Write|Edit|MultiEdit|NotebookEdit|Bash|PowerShell|Task|Agent and mcp__ tools
//   (mission §6.7 claude-code row; matcher vocabulary install.js:95-97,
//   adapter README:46).
// codex — .codex/hooks.json, grouped commands under hooks.<event>[].hooks[].
//   Events: SessionStart, UserPromptSubmit, PreToolUse, PostToolUse,
//   PreCompact, Stop, SessionEnd — no PostToolUseFailure (adapter README:27).
//   Install prints the two manual steps on stdout: the `features.hooks`
//   flag and the `/hooks` trust step (adapter README:8-15; install.js:948-954).
// kimi-code — .kimi-code/local.toml, `[[hooks]]` array-of-tables blocks,
//   text-level merge (install.js:177-195, 589-704). Kimi allows EXACTLY four
//   fields per block — event/matcher/command/timeout (adapter README:5-8).
//   Events: SessionStart, PreToolUse, PostToolUse, PostToolUseFailure, Stop,
//   PreCompact, SessionEnd (adapter README:10-19, minus user_prompt_submit).
// zcode — .zcode/config.json: hooks.enabled=true set by the installer;
//   hooks.events map; entries use type:"process" (command "node" + args[]
//   argument vector) — install.js:146-176; adapter README:5-7, 18-19.
//   Events: SessionStart, PreToolUse, PostToolUse, PostToolUseFailure, Stop.
//   NO PreCompact and NO SessionEnd (adapter README:22-24, mission §6.7 row).
// opencode — no hooks config; the installer generates the experimental
//   plugin .opencode/plugins/maestro.js that shells out to the core and
//   wires tool.execute.before/after (adapter README:1-40; mission §6.7 row,
//   open question 4 answer B: generated but labelled experimental).
//
// ASSUMPTIONS (stated per the Karpathy rules; each narrows what the test
// pins without contradicting the mission):
//   A1: doctor --json entry shape {host, state} and the JSON-array top level
//       follow the reference doctor.js output shape (doctor.js:313-315).
//   A2: the `broken` doctor state is not exercised — producing it needs our
//       entries to reference a missing hook file or an unparsable config
//       whose entries are still countable, neither reachable non-destructively
//       in the sandbox (the reference's own parse path zeroes the entry
//       count, doctor.js:85-150).
//   A3: the opencode "experimental" label is asserted in the plugin FILE
//       content; nothing else about stdout is pinned for opencode.
//   A4: the exact backup filename under .maestro/host/backups/ is NOT
//       pinned — pinned is: exactly one file holding the exact pre-install
//       bytes, present after install #1 and unchanged (names, bytes, mtimes)
//       after install #2.
//   A5: the zcode PreToolUse matcher text is NOT pinned (mission §6.7 says
//       ^(Write|Edit|ApplyPatch|Bash)$ while reference install.js:98 says
//       ^(Task|Agent|Write|Edit|ApplyPatch|Read|Bash)$; the phase contract
//       pins only hooks.enabled, process entries and the absent events).
//   A6: the hooks commands do not require `maestro init`; bare `maestro -h`
//       is only asserted to install the hooks (the §6.2 bare-maestro init
//       step belongs to the default handler, not to P10's install surface).
//   A7: `--advisory` is asserted to be ACCEPTED (exit 0, entries installed);
//       its enforcement semantics are not observable in P10 (the P9 hook
//       core takes only --host/--event, hooks/core/maestro-hook.js:73-76).
//   A8: restore with no backup at all is not pinned (the contract is silent).
//   A9: a kimi block is required to carry event and command; matcher and
//       timeout are allowed but not required (the four-field rule is an
//       upper bound — README:5-8).
//
// RED statement: every test fails now — `hooks`/`doctor` are unknown
// commands (exit 2), and the bare `-h` runs exit 0 but install no config,
// which the config-content assertions catch. Exit-2 assertions always pair
// with a stderr code-word assertion so an unknown command can never pass
// them vacuously.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const HOSTS = ['claude-code', 'codex', 'kimi-code', 'zcode', 'opencode', 'antigravity'];
const JSON_HOSTS = ['claude-code', 'codex', 'kimi-code', 'zcode', 'antigravity']; // opencode has no foreign-entry config

// Native container event names per host (mission §6.7 rows; adapter READMEs).
const EVENTS = {
  'claude-code': ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'PreCompact', 'SessionEnd'],
  codex: ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PreCompact', 'Stop', 'SessionEnd'],
  'kimi-code': ['SessionStart', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'PreCompact', 'SessionEnd'],
  zcode: ['SessionStart', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop'],
  antigravity: ['SessionStart', 'PreInvocation', 'PreToolUse', 'PostToolUse', 'Stop'],
};

// Normalized (snake_case) names carried by `--event <normalized>` in every
// hook command (master mission §6.7 table), keyed by the host-native names
// used as container keys / TOML event fields.
const NORMALIZED_EVENT = {
  SessionStart: 'session_start',
  UserPromptSubmit: 'user_prompt_submit',
  PreInvocation: 'user_prompt_submit',
  PreToolUse: 'pre_tool_use',
  PostToolUse: 'post_tool_use',
  PostToolUseFailure: 'post_tool_use_failure',
  Stop: 'stop',
  PreCompact: 'pre_compact',
  SessionEnd: 'session_end',
};

// claude-code PreToolUse matcher coverage (mission §6.7 row; contract).
const CLAUDE_MATCHER_TOKENS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell', 'Task', 'Agent'];

const REPO_ROOT = path.resolve(__dirname, '..');
const CORE_ABS_NORM = path.join(REPO_ROOT, 'hooks', 'core', 'maestro-hook.js').replace(/\\/g, '/');

const targetPath = (host, proj) => {
  switch (host) {
    case 'claude-code':
      return path.join(proj, '.claude', 'settings.json');
    case 'codex':
      return path.join(proj, '.codex', 'hooks.json');
    case 'kimi-code':
      return path.join(proj, '.kimi-code', 'local.toml');
    case 'zcode':
      return path.join(proj, '.zcode', 'config.json');
    case 'opencode':
      return path.join(proj, '.opencode', 'plugins', 'maestro.js');
    case 'antigravity':
      return path.join(proj, '.agents', 'hooks.json');
    default:
      throw new Error(`unknown host ${host}`);
  }
};

const FOREIGN_CMD = 'node foreign-echo.js --boot';
const FOREIGN_JS = 'C:/tools/foreign-echo.js';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function seedConfig(proj, host) {
  const target = targetPath(host, proj);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  let content;
  if (host === 'claude-code') {
    content = `${JSON.stringify(
      {
        permissions: { allow: ['Bash(npm test:*)'] },
        hooks: { SessionStart: [{ hooks: [{ type: 'command', command: FOREIGN_CMD, timeout: 9 }] }] },
      },
      null,
      2,
    )}\n`;
  } else if (host === 'codex') {
    content = `${JSON.stringify(
      { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: FOREIGN_CMD, timeout: 9 }] }] } },
      null,
      2,
    )}\n`;
  } else if (host === 'zcode') {
    content = `${JSON.stringify(
      {
        model: 'test-model',
        hooks: {
          enabled: false,
          events: { SessionStart: [{ type: 'process', command: 'node', args: [FOREIGN_JS, '--boot'], timeoutMs: 9000 }] },
        },
      },
      null,
      2,
    )}\n`;
  } else if (host === 'kimi-code') {
    content = '# kimi project settings\ntheme = "dark"\n\n[[hooks]]\nevent = "SessionStart"\n'
      + `command = 'node ${FOREIGN_JS} --boot'\ntimeout = 9\n`;
  } else if (host === 'antigravity') {
    content = `${JSON.stringify(
      { 'foreign-hook': { SessionStart: [{ type: 'command', command: FOREIGN_CMD, timeout: 9 }] } },
      null,
      2,
    )}\n`;
  } else {
    throw new Error(`seedConfig: no foreign seed for ${host}`);
  }
  fs.writeFileSync(target, content);
  return content;
}

// A foreign edit made AFTER a backup exists (drives FOREIGN_DRIFT).
function foreignEdit(proj) {
  const target = targetPath('claude-code', proj);
  const doc = JSON.parse(fs.readFileSync(target, 'utf8'));
  doc.hooks.SessionStart.push({ hooks: [{ type: 'command', command: 'node another-foreign.js --later', timeout: 3 }] });
  fs.writeFileSync(target, `${JSON.stringify(doc, null, 2)}\n`);
}

function seedWizardDone(home) {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(home, 'config.json'),
    `${JSON.stringify({ wizard_completed: true, default_cli: 'claude' }, null, 2)}\n`,
  );
}

function commandOfEntry(entry) {
  if (!entry || typeof entry !== 'object') return '';
  if (Array.isArray(entry.args) && entry.args.length > 0) return entry.args.map(String).join(' ');
  return typeof entry.command === 'string' ? entry.command : '';
}

function isOurEntry(entry, host) {
  const cmd = commandOfEntry(entry);
  return cmd.includes('maestro-hook.js') && cmd.includes(`--host ${host}`);
}

function normalizedEvent(command) {
  const m = String(command).match(/--event ([a-z_]+)/);
  return m ? m[1] : null;
}

// Groups carry entries under hooks[]; flat lists carry them directly.
function entriesOfList(list) {
  const out = [];
  for (const item of list || []) {
    if (item && Array.isArray(item.hooks)) out.push(...item.hooks);
    else out.push(item);
  }
  return out;
}

function containerOf(doc, host) {
  if (host === 'claude-code') return doc.hooks || {};
  if (host === 'codex') return doc.hooks || {};
  if (host === 'zcode') return (doc.hooks && doc.hooks.events) || {};
  if (host === 'antigravity') return doc.maestro || {};
  throw new Error(`containerOf: no JSON container mapping for ${host}`);
}

// [[hooks]] blocks of a TOML document (text-level, cf. install.js:592-615).
function tomlHooksBlocks(text) {
  const blocks = [];
  let current = null;
  for (const line of text.split('\n')) {
    if (/^\s*\[\[hooks\]\]/.test(line)) {
      if (current) blocks.push(current);
      current = [line];
    } else if (current && /^\s*\[/.test(line)) {
      blocks.push(current);
      current = null;
    } else if (current) {
      current.push(line);
    }
  }
  if (current) blocks.push(current);
  return blocks.map((lines) => lines.join('\n'));
}

function tomlBlockKeys(block) {
  return [...block.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)].map((m) => m[1]);
}

function tomlBlockValue(block, key) {
  const m =
    block.match(new RegExp(`^\\s*${key}\\s*=\\s*'(.*)'\\s*$`, 'm')) ||
    block.match(new RegExp(`^\\s*${key}\\s*=\\s*"(.*)"\\s*$`, 'm'));
  return m ? m[1] : null;
}

// Our entries as [{normalized, command}] for the JSON and TOML hosts.
function ourEntries(proj, host) {
  if (host === 'kimi-code') {
    const text = fs.readFileSync(targetPath(host, proj), 'utf8');
    const out = [];
    for (const block of tomlHooksBlocks(text)) {
      const command = tomlBlockValue(block, 'command');
      if (typeof command === 'string' && isOurEntry({ command }, host)) {
        out.push({ normalized: normalizedEvent(command), command });
      }
    }
    return out;
  }
  const doc = JSON.parse(fs.readFileSync(targetPath(host, proj), 'utf8'));
  const container = containerOf(doc, host);
  const out = [];
  for (const event of Object.keys(container)) {
    const list = container[event];
    if (!Array.isArray(list)) continue;
    for (const entry of entriesOfList(list)) {
      if (isOurEntry(entry, host)) out.push({ normalized: normalizedEvent(commandOfEntry(entry)), command: commandOfEntry(entry) });
    }
  }
  return out;
}

// Every our-entry exists, invokes this checkout's core, carries its
// normalized event, and the covered event set is exactly `expected`.
function assertOurEvents(proj, host, expected, label) {
  const entries = ourEntries(proj, host);
  assert.ok(entries.length > 0, `${label}: at least one our-entry must exist`);
  const events = [...new Set(entries.map((e) => e.normalized).filter(Boolean))].sort();
  const expectedNormalized = expected.map((native) => NORMALIZED_EVENT[native]).sort();
  assert.deepStrictEqual(events, expectedNormalized, `${label}: wired event set (normalized --event names)`);
  for (const { normalized, command } of entries) {
    assert.ok(
      command.replace(/\\/g, '/').includes(CORE_ABS_NORM),
      `${label}: entries must invoke this checkout's ${CORE_ABS_NORM}`,
    );
    assert.ok(command.includes(`--event ${normalized}`), `${label}: entry carries --event ${normalized}`);
  }
}

function assertForeignKept(proj, host, label) {
  if (host === 'kimi-code') {
    const text = fs.readFileSync(targetPath(host, proj), 'utf8');
    assert.ok(text.includes('foreign-echo.js'), `${label}: the foreign [[hooks]] block must survive`);
    assert.ok(text.includes('theme = "dark"'), `${label}: non-hooks TOML content must survive`);
    return;
  }
  const doc = JSON.parse(fs.readFileSync(targetPath(host, proj), 'utf8'));
  if (host === 'claude-code') {
    const foreign = entriesOfList(doc.hooks.SessionStart || []).find((e) => e && e.command === FOREIGN_CMD);
    assert.ok(foreign, `${label}: the foreign SessionStart entry must survive`);
    assert.deepStrictEqual(foreign, { type: 'command', command: FOREIGN_CMD, timeout: 9 }, `${label}: foreign entry untouched`);
    assert.deepStrictEqual(doc.permissions, { allow: ['Bash(npm test:*)'] }, `${label}: foreign non-hooks keys survive`);
  } else if (host === 'codex') {
    const foreign = entriesOfList(doc.hooks.SessionStart || []).find((e) => e && e.command === FOREIGN_CMD);
    assert.ok(foreign, `${label}: the foreign SessionStart entry must survive`);
    assert.deepStrictEqual(foreign, { type: 'command', command: FOREIGN_CMD, timeout: 9 }, `${label}: foreign entry untouched`);
  } else if (host === 'zcode') {
    const events = doc.hooks && doc.hooks.events ? doc.hooks.events : {};
    const foreign = entriesOfList(events.SessionStart || []).find((e) => e && Array.isArray(e.args) && e.args[0] === FOREIGN_JS);
    assert.ok(foreign, `${label}: the foreign SessionStart entry must survive`);
    assert.deepStrictEqual(
      foreign,
      { type: 'process', command: 'node', args: [FOREIGN_JS, '--boot'], timeoutMs: 9000 },
      `${label}: foreign entry untouched`,
    );
    assert.strictEqual(doc.model, 'test-model', `${label}: unrelated keys survive`);
  }
}

// {relativePath -> {bytes, mtimeMs}} for every file under dir (sans .git).
function snapshotDir(dir) {
  const out = {};
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile()) {
        out[path.relative(dir, p)] = {
          bytes: fs.readFileSync(p).toString('base64'),
          mtimeMs: fs.statSync(p).mtimeMs,
        };
      }
    }
  };
  walk(dir);
  return out;
}

// ---------------------------------------------------------------------------
// P10 "Tests first" list (master mission §7 P10), in the listed order
// ---------------------------------------------------------------------------

test('install twice -> identical bytes (idempotent)', () => {
  withHome((home, env) => {
    for (const host of HOSTS) {
      const proj = mkProject();
      const target = targetPath(host, proj);
      const first = runCli(['hooks', 'install', '--host', host], { cwd: proj, env });
      assert.strictEqual(first.status, 0, `install #1 ${host} failed: ${first.stderr}`);
      assert.ok(fs.existsSync(target), `install #1 ${host} must write ${target}`);
      const bytes1 = fs.readFileSync(target);
      const second = runCli(['hooks', 'install', '--host', host], { cwd: proj, env });
      assert.strictEqual(second.status, 0, `install #2 ${host} failed: ${second.stderr}`);
      assert.ok(bytes1.equals(fs.readFileSync(target)), `install #2 ${host} must leave the same bytes`);
    }
  });
});

test('foreign hooks kept on install and remove', () => {
  withHome((home, env) => {
    for (const host of JSON_HOSTS) {
      const proj = mkProject();
      seedConfig(proj, host);

      const inst = runCli(['hooks', 'install', '--host', host], { cwd: proj, env });
      assert.strictEqual(inst.status, 0, `install ${host} failed: ${inst.stderr}`);
      assertOurEvents(proj, host, EVENTS[host], `install ${host}`);
      assertForeignKept(proj, host, `install ${host}`);

      const rem = runCli(['hooks', 'remove', '--host', host], { cwd: proj, env });
      assert.strictEqual(rem.status, 0, `remove ${host} failed: ${rem.stderr}`);
      assert.strictEqual(ourEntries(proj, host).length, 0, `remove ${host} must strip exactly our entries`);
      assertForeignKept(proj, host, `remove ${host}`);
    }
  });
});

test('the first install backs up the original once to .maestro/host/backups/', () => {
  withHome((home, env) => {
    const proj = mkProject();
    const seeded = seedConfig(proj, 'claude-code');
    const backupsDir = path.join(proj, '.maestro', 'host', 'backups');

    const first = runCli(['hooks', 'install', '--host', 'claude-code'], { cwd: proj, env });
    assert.strictEqual(first.status, 0, `install #1 failed: ${first.stderr}`);
    assert.ok(fs.existsSync(backupsDir), 'the first install must create .maestro/host/backups/');
    const backupFiles = () =>
      fs.readdirSync(backupsDir).filter((name) => fs.statSync(path.join(backupsDir, name)).isFile());
    const originals = backupFiles().filter((name) => fs.readFileSync(path.join(backupsDir, name), 'utf8') === seeded);
    assert.strictEqual(
      originals.length,
      1,
      `exactly one backup must hold the exact pre-install bytes, got ${JSON.stringify(backupFiles())}`,
    );

    const before = snapshotDir(backupsDir);
    const second = runCli(['hooks', 'install', '--host', 'claude-code'], { cwd: proj, env });
    assert.strictEqual(second.status, 0, `install #2 failed: ${second.stderr}`);
    assert.deepStrictEqual(snapshotDir(backupsDir), before, 'the second install must not touch the backups');
  });
});

test('restore refused after a foreign edit', () => {
  withHome((home, env) => {
    // Positive control: with no foreign change since the backup, restore puts
    // the original bytes back (foreign-fingerprint comparison, install.js:776-812).
    const projA = mkProject();
    const seededA = seedConfig(projA, 'claude-code');
    assert.strictEqual(runCli(['hooks', 'install', '--host', 'claude-code'], { cwd: projA, env }).status, 0);
    assert.strictEqual(runCli(['hooks', 'remove', '--host', 'claude-code'], { cwd: projA, env }).status, 0);
    const restored = runCli(['hooks', 'restore', '--host', 'claude-code'], { cwd: projA, env });
    assert.strictEqual(restored.status, 0, `restore must succeed with no foreign drift: ${restored.stderr}`);
    assert.strictEqual(
      fs.readFileSync(targetPath('claude-code', projA), 'utf8'),
      seededA,
      'restore must put the original bytes back',
    );

    // Refusal: a foreign edit made after the backup — FOREIGN_DRIFT, exit 3.
    const projB = mkProject();
    seedConfig(projB, 'claude-code');
    assert.strictEqual(runCli(['hooks', 'install', '--host', 'claude-code'], { cwd: projB, env }).status, 0);
    foreignEdit(projB);
    const drifted = fs.readFileSync(targetPath('claude-code', projB), 'utf8');
    const refused = runCli(['hooks', 'restore', '--host', 'claude-code'], { cwd: projB, env });
    assert.strictEqual(refused.status, 3, `expected the FOREIGN_DRIFT gate exit 3, got ${refused.status}: ${refused.stderr}`);
    assert.ok(refused.stderr.includes('FOREIGN_DRIFT'), `stderr must name FOREIGN_DRIFT, got: ${refused.stderr}`);
    assert.strictEqual(
      fs.readFileSync(targetPath('claude-code', projB), 'utf8'),
      drifted,
      'a refused restore must not touch the config',
    );
  });
});

test('kimi TOML blocks hold only event/matcher/command/timeout', () => {
  withHome((home, env) => {
    const proj = mkProject();
    const res = runCli(['hooks', 'install', '--host', 'kimi-code'], { cwd: proj, env });
    assert.strictEqual(res.status, 0, `kimi install failed: ${res.stderr}`);

    const text = fs.readFileSync(targetPath('kimi-code', proj), 'utf8');
    const blocks = tomlHooksBlocks(text);
    assert.ok(blocks.length > 0, 'install must write [[hooks]] blocks');
    const seen = new Set();
    for (const block of blocks) {
      for (const key of tomlBlockKeys(block)) {
        assert.ok(
          ['event', 'matcher', 'command', 'timeout'].includes(key),
          `kimi allows exactly event/matcher/command/timeout; block carries "${key}":\n${block}`,
        );
      }
      const event = tomlBlockValue(block, 'event');
      const command = tomlBlockValue(block, 'command');
      assert.ok(event, `block must carry event:\n${block}`);
      assert.ok(command, `block must carry command:\n${block}`);
      if (command.includes('maestro-hook.js')) {
        assert.ok(command.includes('--host kimi-code'), `our block must carry --host kimi-code:\n${block}`);
        seen.add(event);
      }
    }
    assert.deepStrictEqual(
      [...seen].sort(),
      [...EVENTS['kimi-code']].sort(),
      'our kimi blocks must cover exactly the kimi event set',
    );
  });
});

test('zcode sets hooks.enabled and process args', () => {
  withHome((home, env) => {
    const proj = mkProject();
    const res = runCli(['hooks', 'install', '--host', 'zcode'], { cwd: proj, env });
    assert.strictEqual(res.status, 0, `zcode install failed: ${res.stderr}`);

    const doc = JSON.parse(fs.readFileSync(targetPath('zcode', proj), 'utf8'));
    assert.ok(doc.hooks && typeof doc.hooks === 'object', 'zcode config must carry a hooks object');
    assert.strictEqual(doc.hooks.enabled, true, 'the installer must set hooks.enabled=true (adapter README:5-7)');
    assert.ok(doc.hooks.events && typeof doc.hooks.events === 'object', 'zcode hooks must carry an events map');

    const seen = new Set();
    for (const event of Object.keys(doc.hooks.events)) {
      for (const entry of entriesOfList(doc.hooks.events[event])) {
        if (!isOurEntry(entry, 'zcode')) continue;
        assert.strictEqual(entry.type, 'process', `zcode entries must use type "process" (${event})`);
        assert.strictEqual(entry.command, 'node', `zcode process entries run node (${event})`);
        assert.ok(Array.isArray(entry.args) && entry.args.length > 0, `zcode entries carry an args vector (${event})`);
        const joined = entry.args.map(String).join(' ');
        assert.ok(joined.includes('maestro-hook.js'), `args must reference maestro-hook.js (${event})`);
        assert.ok(joined.includes('--host zcode'), `args must carry --host zcode (${event})`);
        const normalized = normalizedEvent(joined);
        assert.ok(normalized, `args must carry --event <normalized> (${event})`);
        seen.add(normalized);
      }
    }
    assert.deepStrictEqual(
      [...seen].sort(),
      EVENTS.zcode.map((native) => NORMALIZED_EVENT[native]).sort(),
      'our zcode entries must cover exactly the zcode event set (normalized --event names)',
    );
  });
});

test('zcode install has no PreCompact entry (and no SessionEnd)', () => {
  withHome((home, env) => {
    const proj = mkProject();
    const res = runCli(['hooks', 'install', '--host', 'zcode'], { cwd: proj, env });
    assert.strictEqual(res.status, 0, `zcode install failed: ${res.stderr}`);

    const doc = JSON.parse(fs.readFileSync(targetPath('zcode', proj), 'utf8'));
    const events = doc.hooks && doc.hooks.events ? doc.hooks.events : {};
    assert.ok(!Object.prototype.hasOwnProperty.call(events, 'PreCompact'), 'zcode has no PreCompact event');
    assert.ok(!Object.prototype.hasOwnProperty.call(events, 'SessionEnd'), 'zcode has no SessionEnd event');
    const ours = [];
    for (const event of Object.keys(events)) {
      for (const entry of entriesOfList(events[event])) {
        if (isOurEntry(entry, 'zcode')) ours.push(event);
      }
    }
    assert.deepStrictEqual([...new Set(ours)].sort(), [...EVENTS.zcode].sort());
  });
});

test('maestro -h -d and maestro -d -h produce identical configs', () => {
  withHome((home, env) => {
    seedWizardDone(home);
    const projA = mkProject();
    const projB = mkProject();
    const envH = { ...env, MAESTRO_HOST: 'claude-code' };
    const a = runCli(['-h', '-d'], { cwd: projA, env: envH });
    const b = runCli(['-d', '-h'], { cwd: projB, env: envH });
    assert.strictEqual(a.status, 0, `maestro -h -d failed: ${a.stderr}`);
    assert.strictEqual(b.status, 0, `maestro -d -h failed: ${b.stderr}`);

    const cfgA = targetPath('claude-code', projA);
    const cfgB = targetPath('claude-code', projB);
    assert.ok(fs.existsSync(cfgA), '-h -d must install the claude-code config');
    assert.ok(fs.existsSync(cfgB), '-d -h must install the claude-code config');
    assertOurEvents(projA, 'claude-code', EVENTS['claude-code'], 'maestro -h -d');
    assertOurEvents(projB, 'claude-code', EVENTS['claude-code'], 'maestro -d -h');
    assert.strictEqual(
      fs.readFileSync(cfgA, 'utf8'),
      fs.readFileSync(cfgB, 'utf8'),
      'flag order must not change the installed config',
    );
  });
});

test('refused in home and root', () => {
  withHome((home, env) => {
    const fakeHome = mkProject();
    const res = runCli(['hooks', 'install', '--host', 'claude-code'], {
      cwd: fakeHome,
      env: { ...env, HOME: fakeHome, USERPROFILE: fakeHome, MAESTRO_HOME: fakeHome },
    });
    assert.strictEqual(res.status, 2, `expected exit 2 in the home directory, got ${res.status}: ${res.stderr}`);
    assert.match(res.stderr, /home/i, `stderr must name the home directory, got: ${res.stderr}`);
    assert.doesNotMatch(res.stderr, /unknown command/i, 'must be the location refusal, not the router error');
    assert.ok(!fs.existsSync(path.join(fakeHome, '.claude')), 'nothing may be installed in the home directory');

    const root = path.parse(path.resolve(__dirname)).root;
    const rootTarget = path.join(root, '.claude', 'settings.json');
    const rootBefore = fs.existsSync(rootTarget) ? fs.readFileSync(rootTarget, 'utf8') : null;
    const resRoot = runCli(['hooks', 'install', '--host', 'claude-code'], { cwd: root, env });
    assert.strictEqual(resRoot.status, 2, `expected exit 2 at the filesystem root, got ${resRoot.status}: ${resRoot.stderr}`);
    assert.match(resRoot.stderr, /root/i, `stderr must name the filesystem root, got: ${resRoot.stderr}`);
    assert.doesNotMatch(resRoot.stderr, /unknown command/i, 'must be the location refusal, not the router error');
    assert.strictEqual(
      fs.existsSync(rootTarget) ? fs.readFileSync(rootTarget, 'utf8') : null,
      rootBefore,
      'nothing may be installed at the filesystem root',
    );
  });
});

test('doctor never writes (mtime and bytes unchanged) and reports each state', () => {
  withHome((home, env) => {
    const proj = mkProject();
    assert.strictEqual(runCli(['init'], { cwd: proj, env }).status, 0);

    // foreign-contaminated: seeded -> installed -> foreign edit after the backup
    seedConfig(proj, 'claude-code');
    assert.strictEqual(runCli(['hooks', 'install', '--host', 'claude-code'], { cwd: proj, env }).status, 0);
    foreignEdit(proj);

    // installed: fresh install, no backup, nothing removed since
    assert.strictEqual(runCli(['hooks', 'install', '--host', 'kimi-code'], { cwd: proj, env }).status, 0);

    // backup-pending: seeded -> installed -> removed, backup kept
    seedConfig(proj, 'zcode');
    assert.strictEqual(runCli(['hooks', 'install', '--host', 'zcode'], { cwd: proj, env }).status, 0);
    assert.strictEqual(runCli(['hooks', 'remove', '--host', 'zcode'], { cwd: proj, env }).status, 0);

    // codex and opencode stay untouched -> not-installed
    const before = snapshotDir(proj);
    const res = runCli(['doctor', '--json'], { cwd: proj, env });
    assert.strictEqual(res.status, 0, `doctor --json failed: ${res.stderr}`);
    const report = JSON.parse(res.stdout);
    assert.ok(report && typeof report === 'object', 'doctor --json prints a JSON object');
    assert.ok(Array.isArray(report.hosts), 'doctor --json carries a hosts array of per-host facts');
    assert.ok(report.command && typeof report.command === 'object', 'doctor --json carries a command object');
    assert.strictEqual(typeof report.command.state, 'string', 'the command object reports a state');
    const states = {};
    for (const entry of report.hosts) {
      assert.ok(entry && typeof entry === 'object', 'each doctor entry is an object');
      assert.strictEqual(typeof entry.host, 'string', 'each doctor entry names its host');
      assert.strictEqual(typeof entry.state, 'string', 'each doctor entry reports a state');
      assert.ok(!states[entry.host], `each host appears exactly once (${entry.host})`);
      states[entry.host] = entry.state;
    }
    assert.deepStrictEqual(Object.keys(states).sort(), [...HOSTS].sort(), 'doctor covers all supported hosts');
    assert.strictEqual(states['claude-code'], 'foreign-contaminated');
    assert.strictEqual(states['kimi-code'], 'installed');
    assert.strictEqual(states.zcode, 'backup-pending');
    assert.strictEqual(states.codex, 'not-installed');
    assert.strictEqual(states.opencode, 'not-installed');
    assert.strictEqual(states.antigravity, 'not-installed');

    assert.strictEqual(runCli(['doctor'], { cwd: proj, env }).status, 0, 'plain doctor exits 0');
    assert.deepStrictEqual(snapshotDir(proj), before, 'doctor must not write anything');
  });
});

// ---------------------------------------------------------------------------
// Added cases (phase contract)
// ---------------------------------------------------------------------------

test('claude-code install wires the eight events with the guarded PreToolUse matcher', () => {
  withHome((home, env) => {
    const proj = mkProject();
    const res = runCli(['hooks', 'install', '--host', 'claude-code'], { cwd: proj, env });
    assert.strictEqual(res.status, 0, `claude-code install failed: ${res.stderr}`);
    assertOurEvents(proj, 'claude-code', EVENTS['claude-code'], 'claude-code install');

    const doc = JSON.parse(fs.readFileSync(targetPath('claude-code', proj), 'utf8'));
    const groups = (doc.hooks.PreToolUse || []).filter((g) => (g.hooks || []).some((h) => isOurEntry(h, 'claude-code')));
    assert.ok(groups.length >= 1, 'PreToolUse must carry a group with our entry');
    for (const group of groups) {
      assert.strictEqual(typeof group.matcher, 'string', 'our PreToolUse group must carry a matcher');
      for (const token of CLAUDE_MATCHER_TOKENS) {
        assert.ok(group.matcher.includes(token), `the matcher must cover ${token}, got: ${group.matcher}`);
      }
      assert.ok(group.matcher.includes('mcp__'), `the matcher must cover mcp__ tools, got: ${group.matcher}`);
    }
  });
});

test('codex install prints the manual steps on stdout', () => {
  withHome((home, env) => {
    const proj = mkProject();
    const res = runCli(['hooks', 'install', '--host', 'codex'], { cwd: proj, env });
    assert.strictEqual(res.status, 0, `codex install failed: ${res.stderr}`);
    assertOurEvents(proj, 'codex', EVENTS.codex, 'codex install');
    assert.ok(res.stdout.includes('features.hooks'), `stdout must name the features.hooks flag, got: ${res.stdout}`);
    assert.match(res.stdout, /(^|\s)\/hooks(\s|$)/, `stdout must name the /hooks trust step, got: ${res.stdout}`);
  });
});

test('opencode install writes .opencode/plugins/maestro.js labelled experimental', () => {
  withHome((home, env) => {
    const proj = mkProject();
    const res = runCli(['hooks', 'install', '--host', 'opencode'], { cwd: proj, env });
    assert.strictEqual(res.status, 0, `opencode install failed: ${res.stderr}`);
    const plugin = targetPath('opencode', proj);
    assert.ok(fs.existsSync(plugin), 'install must write .opencode/plugins/maestro.js');
    const content = fs.readFileSync(plugin, 'utf8');
    assert.ok(
      content.replace(/\\/g, '/').includes(CORE_ABS_NORM),
      `the plugin must invoke this checkout's ${CORE_ABS_NORM}`,
    );
    assert.ok(content.includes('tool.execute.before'), 'the plugin wires tool.execute.before (guard)');
    assert.ok(content.includes('tool.execute.after'), 'the plugin wires tool.execute.after (audit)');
    assert.match(content, /experimental/i, 'the plugin must be labelled experimental');
  });
});

test('unknown --host refused with UNSUPPORTED_ENGINE (exit 2)', () => {
  withHome((home, env) => {
    const proj = mkProject();
    const install = runCli(['hooks', 'install', '--host', 'cursor'], { cwd: proj, env });
    assert.strictEqual(install.status, 2, `expected exit 2, got ${install.status}: ${install.stderr}`);
    assert.ok(install.stderr.includes('UNSUPPORTED_ENGINE'), `stderr must name UNSUPPORTED_ENGINE, got: ${install.stderr}`);
    const remove = runCli(['hooks', 'remove', '--host', 'cursor'], { cwd: proj, env });
    assert.strictEqual(remove.status, 2, `expected exit 2, got ${remove.status}: ${remove.stderr}`);
    assert.ok(remove.stderr.includes('UNSUPPORTED_ENGINE'), `stderr must name UNSUPPORTED_ENGINE, got: ${remove.stderr}`);

    seedWizardDone(home);
    const bare = runCli(['-h'], { cwd: proj, env: { ...env, MAESTRO_HOST: 'cursor' } });
    assert.strictEqual(bare.status, 2, `expected exit 2, got ${bare.status}: ${bare.stderr}`);
    assert.ok(bare.stderr.includes('UNSUPPORTED_ENGINE'), `stderr must name UNSUPPORTED_ENGINE, got: ${bare.stderr}`);
    for (const host of HOSTS) {
      assert.ok(!fs.existsSync(targetPath(host, proj)), `nothing may be installed for ${host} on refusal`);
    }
  });
});

test('maestro -h installs hooks for the host forced by MAESTRO_HOST', () => {
  withHome((home, env) => {
    seedWizardDone(home);
    const proj = mkProject();
    const res = runCli(['-h'], { cwd: proj, env: { ...env, MAESTRO_HOST: 'claude-code' } });
    assert.strictEqual(res.status, 0, `maestro -h failed: ${res.stderr}`);
    assertOurEvents(proj, 'claude-code', EVENTS['claude-code'], 'maestro -h');
  });
});

test('bare maestro without -h installs nothing', () => {
  withHome((home, env) => {
    seedWizardDone(home);
    const proj = mkProject();
    const res = runCli([], { cwd: proj, env: { ...env, MAESTRO_HOST: 'claude-code' } });
    assert.strictEqual(res.status, 0, `bare maestro failed: ${res.stderr}`);
    for (const host of HOSTS) {
      assert.ok(!fs.existsSync(targetPath(host, proj)), `bare maestro (no -h) must not install ${host}`);
    }
  });
});

test('hooks install defaults to MAESTRO_HOST, else claude-code', () => {
  withHome((home, env) => {
    const projK = mkProject();
    const resK = runCli(['hooks', 'install'], { cwd: projK, env: { ...env, MAESTRO_HOST: 'kimi-code' } });
    assert.strictEqual(resK.status, 0, `install with MAESTRO_HOST failed: ${resK.stderr}`);
    assertOurEvents(projK, 'kimi-code', EVENTS['kimi-code'], 'MAESTRO_HOST=kimi-code install');
    assert.ok(!fs.existsSync(targetPath('claude-code', projK)), 'MAESTRO_HOST must override the claude-code default');

    const projC = mkProject();
    const resC = runCli(['hooks', 'install'], { cwd: projC, env: { ...env, MAESTRO_HOST: '' } });
    assert.strictEqual(resC.status, 0, `install without a host failed: ${resC.stderr}`);
    assertOurEvents(projC, 'claude-code', EVENTS['claude-code'], 'default install');
    assert.ok(!fs.existsSync(targetPath('kimi-code', projC)), 'the claude-code default must not touch other hosts');
  });
});

test('hooks status reports the install state and never writes', () => {
  withHome((home, env) => {
    const proj = mkProject();
    const before = runCli(['hooks', 'status'], { cwd: proj, env });
    assert.strictEqual(before.status, 0, `hooks status (fresh) failed: ${before.stderr}`);
    assert.ok(before.stdout.includes('not-installed'), `status must report not-installed, got: ${before.stdout}`);
    assert.ok(before.stdout.includes('claude-code'), `status must name the host, got: ${before.stdout}`);

    assert.strictEqual(runCli(['hooks', 'install', '--host', 'claude-code'], { cwd: proj, env }).status, 0);
    const cfg = targetPath('claude-code', proj);
    const bytes = fs.readFileSync(cfg, 'utf8');
    const after = runCli(['hooks', 'status'], { cwd: proj, env });
    assert.strictEqual(after.status, 0, `hooks status (installed) failed: ${after.stderr}`);
    assert.doesNotMatch(
      after.stdout,
      /not-installed/,
      `an installed host must not be reported not-installed, got: ${after.stdout}`,
    );
    assert.strictEqual(fs.readFileSync(cfg, 'utf8'), bytes, 'status must never write');
  });
});

test('hooks install --dry-run writes nothing', () => {
  withHome((home, env) => {
    const proj = mkProject();
    seedConfig(proj, 'claude-code');
    const before = snapshotDir(proj);
    const res = runCli(['hooks', 'install', '--host', 'claude-code', '--dry-run'], { cwd: proj, env });
    assert.strictEqual(res.status, 0, `--dry-run failed: ${res.stderr}`);
    assert.ok(res.stdout.trim().length > 0, 'a dry run prints what it would do');
    assert.deepStrictEqual(snapshotDir(proj), before, '--dry-run must not write anything (config, backups, .maestro)');
  });
});

test('hooks install accepts --advisory', () => {
  withHome((home, env) => {
    const proj = mkProject();
    const res = runCli(['hooks', 'install', '--host', 'claude-code', '--advisory'], { cwd: proj, env });
    assert.strictEqual(res.status, 0, `--advisory install failed: ${res.stderr}`);
    assertOurEvents(proj, 'claude-code', EVENTS['claude-code'], '--advisory install');
  });
});

test('host shortcuts install only the requested adapter and keep the owner delegation independent', () => {
  withHome((home, env) => {
    seedWizardDone(home);
    for (const [flag, host] of Object.entries({
      '-c': 'codex', '-k': 'kimi-code', '-a': 'antigravity', '-z': 'zcode', '-cl': 'claude-code', '-o': 'opencode',
    })) {
      const cwd = mkProject();
      const opts = { cwd, env: { ...env, MAESTRO_HOST: 'claude-code' } };
      assert.strictEqual(runCli(['init'], opts).status, 0);
      const res = runCli(['-h', '-d', flag, flag], opts);
      assert.strictEqual(res.status, 0, res.stderr);
      assert.deepStrictEqual(HOSTS.filter((h) => fs.existsSync(targetPath(h, cwd))), [host]);
      assert.strictEqual(JSON.parse(runCli(['session'], opts).stdout).set_by, 'owner-terminal');
      assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, 'config.json'))).default_cli, 'claude');
    }
  });
});

test('Codex format, migration, event binding, timeout and backup', () => {
  withHome((home, env) => {
    const cwd = mkProject();
    const file = targetPath('codex', cwd);
    const run = (...args) => runCli(['hooks', ...args, '--host', 'codex'], { cwd, env });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const legacy = JSON.stringify({ SessionStart: [
      { type: 'command', command: 'node old/maestro-hook.js --host codex --event session_start', timeout: 60 },
    ] });
    fs.writeFileSync(file, legacy);
    assert.match(run('status').stdout, /broken/);
    assert.strictEqual(run('install').status, 0);
    const installed = fs.readFileSync(file, 'utf8');
    const doc = JSON.parse(installed);
    assert.deepStrictEqual(Object.keys(doc), ['hooks']);
    for (const event of EVENTS.codex) {
      const [item] = doc.hooks[event][0].hooks;
      assert.strictEqual(item.timeout, event === 'SessionEnd' ? 3 : 60);
      assert.ok(item.command.endsWith('--event ' + NORMALIZED_EVENT[event]));
    }
    assert.match(run('status').stdout, /codex: installed/);
    assert.strictEqual(run('install').status, 0);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), installed);
    [doc.hooks.Stop, doc.hooks.SessionStart] = [doc.hooks.SessionStart, doc.hooks.Stop];
    fs.writeFileSync(file, JSON.stringify(doc));
    assert.match(run('status').stdout, /broken/);
    assert.strictEqual(run('restore').status, 0);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), legacy);
    const foreign = JSON.stringify({ SessionStart: [{ type: 'command', command: FOREIGN_CMD }] });
    fs.writeFileSync(file, foreign);
    assert.notStrictEqual(run('install').status, 0);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), foreign);
  });
});

test('-ls works before setup, --cli saves only the default, delegate options remain local', () => {
  withHome((home, env) => {
    const cwd = mkProject();
    const fixture = path.join(home, 'tools.json');
    const file = path.join(home, 'config.json');
    fs.writeFileSync(fixture, JSON.stringify({ discovered: [{ key: 'kimi' }, { key: 'codex' }, { key: 'opencode' }] }));
    const opts = { cwd, env: { ...env, MAESTRO_DISCOVERED_FIXTURE: fixture } };
    const run = (...args) => runCli(args, opts);
    const listing = run('-ls');
    assert.strictEqual(listing.status, 0, listing.stderr);
    const [hosts, engines] = listing.stdout.split('CLI implementers');
    for (const host of HOSTS) assert.ok(hosts.includes(host));
    assert.doesNotMatch(engines, /antigravity/);
    assert.match(engines, /kimi +detected/);
    assert.match(engines, /zcode +not detected/);
    assert.ok(!fs.existsSync(file));
    for (const flags of [['-ls', '-d'], ['-h', '-c', '-a'], ['-c'], ['--cli'], ['--cli', 'antigravity'], ['--cli', 'zcode']]) {
      assert.strictEqual(run(...flags).status, 2, flags.join(' '));
    }
    assert.ok(!fs.existsSync(file));
    assert.strictEqual(run('--cli', 'kimi').status, 0);
    assert.match(run('-ls').stdout, /kimi +detected, default/);
    assert.strictEqual(run('config', 'model', 'opencode', 'provider/model').status, 0);
    const original = JSON.parse(fs.readFileSync(file));
    assert.strictEqual(run('--cli', 'opencode').status, 0);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(file)), { ...original, default_cli: 'opencode' });
    assert.strictEqual(run('--cli', 'codex').status, 0);
    const saved = fs.readFileSync(file, 'utf8');
    assert.strictEqual(JSON.parse(saved).models.opencode.model, 'provider/model');
    assert.strictEqual(JSON.parse(saved).default_cli, 'codex');
    assert.strictEqual(runCli(['--cli', 'kimi'], { cwd, env: { ...opts.env, CODEX_THREAD_ID: 'test' } }).status, 3);
    assert.strictEqual(run('delegate', '--cli', 'kimi').status, 2);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), saved);
    assert.ok(!fs.existsSync(path.join(cwd, '.maestro')));
    assert.strictEqual(run('init').status, 0);
    assert.strictEqual(run('-h', '-d', '-c', '--cli', 'kimi').status, 0);
    assert.strictEqual(JSON.parse(run('session').stdout).set_by, 'owner-terminal');
    assert.strictEqual(JSON.parse(fs.readFileSync(file)).default_cli, 'kimi');
    assert.ok(fs.existsSync(targetPath('codex', cwd)));
    const before = snapshotDir(cwd);
    assert.strictEqual(run('--cli', 'codex').status, 0);
    assert.strictEqual(run('-ls').status, 0);
    assert.deepStrictEqual(snapshotDir(cwd), before);
  });
});

test('Codex trust requires the enabled project commands, not an unrelated or partial registration', () => {
  const { classify } = require('../hooks/adapters/codex/probe.js');
  const root = mkProject();
  const expected = [{ event: 'pre_tool_use', command: 'guard' }, { event: 'session_start', command: 'start' }];
  const hooks = ['preToolUse', 'sessionStart'].map((eventName, index) => ({
    command: expected[index].command, sourcePath: targetPath('codex', root), eventName,
    source: 'project', trustStatus: 'trusted', enabled: true,
  }));
  const check = (patch, errors = []) => classify(root, expected, [{ cwd: root, hooks: [hooks[0], { ...hooks[1], ...patch }], errors }]);
  assert.strictEqual(check({}), 'trusted');
  assert.strictEqual(check({ trustStatus: 'untrusted' }), 'untrusted');
  assert.strictEqual(check({ enabled: false }), 'disabled');
  assert.strictEqual(check({ command: 'other' }), 'not-loaded');
  assert.strictEqual(check({ source: 'user' }), 'not-loaded');
  assert.strictEqual(check({ trustStatus: undefined }), 'unknown');
  assert.strictEqual(check({}, ['bad config']), 'unknown');
  assert.strictEqual(classify(root, expected, []), 'unknown');
});
