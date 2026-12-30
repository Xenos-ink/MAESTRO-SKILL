'use strict';

// P9 acceptance tests (part 1) — the audit trail (§6.9 layer 3). Written
// test-first: hooks/core/maestro-hook.js and lib/commands/audit.js do not
// exist yet, so every assertion below fails only because of the missing
// implementation (`maestro audit verify` is an unknown command today and
// exits 2 — distinct from every expected exit below).
//
// Fixed contract under test (master mission §6.7 + §6.9, P9 "Tests first"):
//
//   post_tool_use: spawnSync(process.execPath,
//                    [<repo>/hooks/core/maestro-hook.js, '--host', <host>,
//                     '--event', 'post_tool_use'],
//                    { input: <JSON payload>, cwd: <project root>, env })
//     The hook fires AFTER the tool ran; it appends exactly one JSON line to
//     <proj>/.maestro/audit/changes.jsonl per call, with EXACTLY the fields
//       { ts, tool, paths, actor, ok, sha256 }
//       ts     present (string or number)
//       tool   the tool name ("Write")
//       paths  array of paths RELATIVE to the project root (payload.cwd),
//              e.g. ["src/a.js"]  — the relative form is the pinned contract,
//              because `maestro audit verify` matches these against
//              `git status --porcelain` output
//       actor  "main" (no agent_id) or "subagent:<agent_id>"
//       ok     boolean (true for post_tool_use)
//       sha256 {<path>: sha256 of the file's content right after the call}
//              — attribution is by CONTENT (hardening D9): one entry per
//              recorded path
//
//   audit verify: `maestro audit verify` (runCli only) compares
//   `git status --porcelain` against the paths attributed in changes.jsonl:
//     - every path under .maestro/ is ignored — the CLI and the hooks own
//       that tree, so changes.jsonl itself must never count as unattributed
//       [ASSUMPTION: the mission's audit comparison has no other way to
//       stay green, since .maestro/audit/ is not in the .git/info/exclude
//       list of §6.5]
//     - changes with no attribution are listed, naming the code word
//       UNATTRIBUTED and the repo-relative path, and nothing else —
//       attributed paths must NOT appear  [code word is an ASSUMPTION]
//     - exit 1 when at least one change is unattributed, exit 0 when every
//       change is attributed
//     - attribution is a SUBAGENT (or cli) line only (hardening round 2,
//       N13): an actor "main" line is a MAIN_WRITE, never an attribution,
//       so the positive attributions below carry an agent_id
//
//   Test projects: mkProject() gives a fresh git repo; the baseline is
//   committed with plain `git add -A` + `git -c user.email=… -c user.name=…
//   commit` IN THE TEMP PROJECT ONLY (never this repo). Projects are
//   prepared with `maestro init` (P2 commands) — no lifecycle walk is
//   needed: post_tool_use attribution and audit verify are state-independent.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');

// --- helpers ---------------------------------------------------------------

function contentSha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function runHook(host, event, payload, { cwd, env } = {}) {
  const result = spawnSync(
    process.execPath,
    [HOOK_ENTRY, '--host', host, '--event', event],
    {
      cwd,
      env: env === undefined ? process.env : { ...process.env, ...env },
      input: typeof payload === 'string' ? payload : JSON.stringify(payload),
      encoding: 'utf8',
    },
  );
  if (result.error) {
    return { status: 1, stdout: '', stderr: `runHook: spawn failed: ${result.error.message}` };
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function setupProject(env) {
  const proj = mkProject();
  const res = runCli(['init'], { cwd: proj, env });
  assert.strictEqual(res.status, 0, `maestro init failed: ${res.stderr}`);
  return proj;
}

function writeSrcFile(proj, name, content) {
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'src', name), content);
}

function gitBaseline(proj) {
  const run = (args, label) => {
    const res = spawnSync('git', args, { cwd: proj, encoding: 'utf8' });
    assert.strictEqual(res.status, 0, `git ${label} failed: ${res.stderr}`);
  };
  run(['add', '-A'], 'add -A');
  run(
    ['-c', 'user.email=maestro-test@example.com', '-c', 'user.name=maestro-test', 'commit', '-m', 'baseline'],
    'commit',
  );
}

function postToolUseWrite(proj, env, relPath, agentId) {
  const payload = {
    hook_event_name: 'PostToolUse',
    session_id: 'sess-audit-1',
    cwd: proj,
    tool_name: 'Write',
    tool_input: { file_path: path.join(proj, relPath) },
  };
  if (agentId !== undefined) payload.agent_id = agentId;
  return runHook('claude-code', 'post_tool_use', payload, { cwd: proj, env });
}

// --- the P9 audit list -------------------------------------------------------

test("a post_tool_use hook call for a Write by a subagent appends {ts, tool, paths, actor: 'subagent:<agent_id>', ok} to .maestro/audit/changes.jsonl", () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    writeSrcFile(proj, 'a.js', 'const a = 1;\n');

    const res = postToolUseWrite(proj, env, 'src/a.js', 'agent-42');
    assert.strictEqual(
      res.status,
      0,
      `post_tool_use must succeed: status ${res.status}, stderr ${JSON.stringify(res.stderr)}`,
    );

    const file = path.join(proj, '.maestro', 'audit', 'changes.jsonl');
    const lines = fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '');
    assert.strictEqual(lines.length, 1, 'exactly one attribution line per hook call');
    const line = JSON.parse(lines[0]);
    assert.deepStrictEqual(
      Object.keys(line).sort(),
      ['actor', 'ok', 'paths', 'sha256', 'tool', 'ts'],
      `the attribution line has exactly the fields {ts, tool, paths, actor, ok, sha256}, got ${JSON.stringify(line)}`,
    );
    assert.strictEqual(line.actor, 'subagent:agent-42', `actor must be subagent:<agent_id>, got ${line.actor}`);
    assert.strictEqual(line.tool, 'Write');
    assert.ok(
      Array.isArray(line.paths) && line.paths.includes('src/a.js'),
      `paths must list the repo-relative path, got ${JSON.stringify(line.paths)}`,
    );
    assert.strictEqual(line.ok, true, 'ok must be true for post_tool_use');
    assert.ok(line.ts !== undefined && line.ts !== null && line.ts !== '', 'ts must be present');
    assert.ok(
      line.sha256 && typeof line.sha256 === 'object' && !Array.isArray(line.sha256),
      `the line carries a sha256 map keyed by path, got ${JSON.stringify(line.sha256)}`,
    );
    for (const rel of line.paths) {
      assert.strictEqual(
        line.sha256[rel],
        contentSha256(path.join(proj, rel)),
        `sha256 maps ${rel} to the file's current content sha256: ${JSON.stringify(line.sha256)}`,
      );
    }
  });
});

test('audit verify lists a file changed with no attribution', () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    writeSrcFile(proj, 'a.js', 'const a = 1;\n');
    writeSrcFile(proj, 'b.js', 'const b = 2;\n');
    gitBaseline(proj);

    // src/a.js is modified behind the hooks' back; src/b.js is attributed by
    // a subagent (an actor-main line is a MAIN_WRITE, not an attribution — N13).
    writeSrcFile(proj, 'a.js', 'const a = 1; // unattributed\n');
    writeSrcFile(proj, 'b.js', 'const b = 2; // attributed\n');
    const hook = postToolUseWrite(proj, env, 'src/b.js', 'agent-7');
    assert.strictEqual(hook.status, 0, `post_tool_use failed: ${hook.stderr}`);

    const verify = runCli(['audit', 'verify'], { cwd: proj, env });
    assert.strictEqual(
      verify.status,
      1,
      `audit verify must exit 1 with an unattributed change, got ${verify.status} (stdout: ${JSON.stringify(verify.stdout)}, stderr: ${JSON.stringify(verify.stderr)})`,
    );
    const out = `${verify.stdout}\n${verify.stderr}`;
    assert.ok(out.includes('UNATTRIBUTED'), `audit verify must name the code word UNATTRIBUTED, got: ${out}`);
    assert.ok(out.includes('src/a.js'), `audit verify must name the unattributed file, got: ${out}`);
    assert.ok(
      !out.includes('src/b.js'),
      `audit verify must list ONLY unattributed files, but it names the attributed one: ${out}`,
    );
  });
});

test('audit verify exits 0 when every change is attributed', () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    writeSrcFile(proj, 'a.js', 'const a = 1;\n');
    writeSrcFile(proj, 'b.js', 'const b = 2;\n');
    gitBaseline(proj);

    writeSrcFile(proj, 'a.js', 'const a = 1; // attributed\n');
    writeSrcFile(proj, 'b.js', 'const b = 2; // attributed\n');
    const hookA = postToolUseWrite(proj, env, 'src/a.js', 'agent-7');
    const hookB = postToolUseWrite(proj, env, 'src/b.js', 'agent-7');
    assert.strictEqual(hookA.status, 0, `post_tool_use failed: ${hookA.stderr}`);
    assert.strictEqual(hookB.status, 0, `post_tool_use failed: ${hookB.stderr}`);

    const verify = runCli(['audit', 'verify'], { cwd: proj, env });
    assert.strictEqual(
      verify.status,
      0,
      `audit verify must exit 0 when every change is attributed, got ${verify.status} (stdout: ${JSON.stringify(verify.stdout)}, stderr: ${JSON.stringify(verify.stderr)})`,
    );
  });
});

test('audit attribute records a deleted baseline file with sha256 null and still rejects unknown nonexistent paths', () => {
  withHome((home, env) => {
    const proj = mkProject();
    writeSrcFile(proj, 'old.js', 'const old = 1;\n');
    gitBaseline(proj);
    const init = runCli(['init'], { cwd: proj, env });
    assert.strictEqual(init.status, 0, `maestro init failed: ${init.stderr}`);

    fs.unlinkSync(path.join(proj, 'src', 'old.js'));

    const before = runCli(['audit', 'verify'], { cwd: proj, env });
    assert.strictEqual(before.status, 1, `deleted file must be unattributed before owner attribute: ${before.stdout}${before.stderr}`);
    assert.match(`${before.stdout}\n${before.stderr}`, /UNATTRIBUTED src\/old\.js/);

    const unknown = runCli(['audit', 'attribute', 'src/does-not-exist.js', '--by', 'owner', '--note', 'bogus'], { cwd: proj, env });
    assert.strictEqual(unknown.status, 3, `unknown nonexistent path must fail with exit 3: ${unknown.stdout}${unknown.stderr}`);
    assert.match(`${unknown.stdout}\n${unknown.stderr}`, /INVALID_PATH/);

    const attr = runCli(['audit', 'attribute', 'src/old.js', '--by', 'owner', '--note', 'removed obsolete file'], { cwd: proj, env });
    assert.strictEqual(attr.status, 0, `audit attribute must accept deleted baseline file: ${attr.stdout}${attr.stderr}`);

    const lines = fs
      .readFileSync(path.join(proj, '.maestro', 'audit', 'changes.jsonl'), 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map(JSON.parse);
    const rec = lines.find((l) => l.tool === 'owner-attribute' && Array.isArray(l.paths) && l.paths.includes('src/old.js'));
    assert.ok(rec, `changes.jsonl must contain owner-attribute line for src/old.js: ${JSON.stringify(lines)}`);
    assert.strictEqual(rec.actor, 'owner');
    assert.strictEqual(rec.sha256['src/old.js'], null);

    const after = runCli(['audit', 'verify'], { cwd: proj, env });
    assert.strictEqual(after.status, 0, `audit verify must exit 0 after attributing deletion: ${after.stdout}${after.stderr}`);
  });
});

test('audit attribute accepts a deleted file present only in git HEAD or staged index and keeps MAIN_WRITE refusal', () => {
  withHome((home, env) => {
    const proj = setupProject(env);

    // File committed after `maestro init` (not in snapshot.json), then deleted along with its dir.
    writeSrcFile(proj, 'later.js', 'const later = 1;\n');
    gitBaseline(proj);
    fs.rmSync(path.join(proj, 'src'), { recursive: true });

    // Deleted directory (a tree in HEAD, not a blob or exact deleted file path).
    const dirRes = runCli(['audit', 'attribute', 'src', '--by', 'owner', '--note', 'dir check'], { cwd: proj, env });
    assert.strictEqual(dirRes.status, 3, `missing directory must stay rejected: ${dirRes.stdout}${dirRes.stderr}`);
    assert.match(`${dirRes.stdout}\n${dirRes.stderr}`, /INVALID_PATH/);

    const attrLater = runCli(['audit', 'attribute', 'src/later.js', '--by', 'owner', '--note', 'removed after commit'], { cwd: proj, env });
    assert.strictEqual(attrLater.status, 0, `audit attribute must accept deleted git HEAD file: ${attrLater.stdout}${attrLater.stderr}`);

    // File staged in git index (not in HEAD or snapshot.json), then deleted from disk.
    writeSrcFile(proj, 'staged.js', 'const staged = 1;\n');
    const add = spawnSync('git', ['add', 'src/staged.js'], { cwd: proj, encoding: 'utf8' });
    assert.strictEqual(add.status, 0, `git add failed: ${add.stderr}`);
    fs.unlinkSync(path.join(proj, 'src', 'staged.js'));
    const attrStaged = runCli(['audit', 'attribute', 'src/staged.js', '--by', 'owner', '--note', 'removed staged file'], { cwd: proj, env });
    assert.strictEqual(attrStaged.status, 0, `audit attribute must accept deleted staged file: ${attrStaged.stdout}${attrStaged.stderr}`);

    // MAIN_WRITE check still applies to a deleted file written by main.
    writeSrcFile(proj, 'main.js', 'const m = 1;\n');
    gitBaseline(proj);
    const mainHook = postToolUseWrite(proj, env, 'src/main.js');
    assert.strictEqual(mainHook.status, 0, `post_tool_use failed: ${mainHook.stderr}`);
    fs.unlinkSync(path.join(proj, 'src', 'main.js'));
    const mainRefusal = runCli(['audit', 'attribute', 'src/main.js', '--by', 'owner', '--note', 'try reassign'], { cwd: proj, env });
    assert.strictEqual(mainRefusal.status, 3, `MAIN_WRITE must still refuse deleted main-written file: ${mainRefusal.stdout}${mainRefusal.stderr}`);
    assert.match(`${mainRefusal.stdout}\n${mainRefusal.stderr}`, /MAIN_WRITE/);
  });
});
