'use strict';

// P14g — guard hardening regression tests (red-team findings, Track G of the
// build workspace's REDTEAM-FINDINGS.md, not shipped). Written test-first: the
// hardening does NOT exist yet, so every Track G test below FAILS on the
// bypass it reproduces — an allow where the contract requires a deny, or a
// deny with the wrong code word. The controls test at the end pins the
// behaviour that must survive the fix (legitimate .maestro prose writes and
// harmless shell commands stay allowed). Nothing here may pass vacuously:
// every expected exit code is backed by a code-word assertion.
//
// FIXED CONTRACT the implementer must meet (code words are exact — see
// hooks/core/guard.js: MAIN_AGENT_PRODUCT_WRITE, CLI_ONLY_FILE,
// HOOK_SELF_REMOVE, PLAN_NOT_APPROVED):
//
//   Entry point, payloads and deny channels are the landed P9 ones
//   (tests/guard.test.js): spawnSync(process.execPath,
//   [<repo>/hooks/core/maestro-hook.js, '--host', <host>, '--event',
//   'pre_tool_use'], {input: <JSON payload on stdin>, cwd: <temp project>,
//   env with temp MAESTRO_HOME}). claude-code deny: exit 0 + stdout JSON
//   {"decision":"block","reason"}; codex deny: exit 0 + stdout JSON
//   {"hookSpecificOutput":{"permissionDecision":"deny",
//   "permissionDecisionReason"}}; zcode/kimi-code/opencode: exit 2 + stderr.
//   Allow: exit 0, no deny decision in stdout; the exit-2 hosts keep stderr
//   empty. Hosts: claude-code everywhere; codex for the apply_patch/exec
//   cases (the scope of this phase).
//
//   D1/D2/D11/D13 (guard side) — the CLI-only set (denied to EVERY actor,
//   code word CLI_ONLY_FILE) gains:
//     .maestro/project/phases.json                        [NEW — writable today]
//     everything under .maestro/host/                     [NEW]
//     .maestro/evidence/<phase>/<task>/run/** (raw relay output)  [NEW]
//   while the already-covered members stay pinned:
//     .maestro/project/state.json, .maestro/session/active-runs.json,
//     .maestro/archive/**, .maestro/audit/**.
//   Before classifying, the guard must NORMALIZE the path: strip NTFS
//   alternate-data-stream suffixes ("::$DATA" and named ":stream" suffixes)
//   and trailing dots and spaces on every segment, then compare
//   case-insensitively on win32. The normalization is pure path
//   classification and must run on EVERY OS: the payloads below are plain
//   strings through the same hook entry, so the deny is asserted
//   platform-independently (only the uppercase-segment payload is
//   win32-conditional, because case folding is win32-only per the finding).
//
//   D2 (guard side) — in-session hook self-manipulation, code word
//   HOOK_SELF_REMOVE: deny `maestro hooks remove` (pinned), `maestro hooks
//   restore`, `maestro hooks install --advisory`, and the quoting /
//   indirection variants `maestro hooks "remove"`, `maestro "hooks" remove`,
//   `maestro hooks re''move`, `& $m hooks remove`,
//   `node <repo>/bin/maestro.js hooks restore`. The command is normalized
//   first (quotes removed, whitespace collapsed), then denied when the tokens
//   `hooks` and one of remove|restore|--advisory appear together in a command
//   that invokes maestro or bin/maestro.js. ASSUMPTION (from the finding's
//   own variant list): an unresolved PowerShell invoker (`& $m hooks remove`)
//   fails closed — the guard cannot resolve $m, so possible self-removal is
//   denied rather than allowed. `maestro hooks status`, plain
//   `maestro hooks install` and `--dry-run` stay allowed.
//
//   D15 — shell heuristic additions (deny like any shell write, code word
//   MAIN_AGENT_PRODUCT_WRITE on a product target):
//     redirects `x=>f`, `a->f`, `>&f`, `<>f`  [`>|f` already detected — pinned]
//     `cp -t <dir>` copies into <dir> (the -t target is a write target)
//     mv / Move-Item / move check SOURCE and destination
//     abbreviated PowerShell parameters resolve as prefixes of the full ones
//       (-Pa ~ -Path, -Dest ~ -Destination; full -Destination/-Path/
//       -LiteralPath named in the finding and covered by the move case)
//     comma-separated path lists split into separate targets
//     PowerShell/cmd aliases sc ac copy cpi del erase ren mi ni si behave
//       like their full names (Set-/Add-Content, Copy-Item, Remove-Item,
//       Rename-Item, Move-Item, New-Item, Set-Item)
//     `git -C <dir> apply|checkout|restore|reset|stash` and `git -c k=v ...`
//       (the -c value pairs are skipped before the subcommand; plain
//       `git checkout --` already detected — pinned)
//
//   M3 (independent-audit addition) — interpreter wrappers and more write
//   commands: unwrap `powershell -c "..."`, `pwsh -c "..."`, `cmd /c "..."`,
//   `sh -c '...'`, `bash -c '...'` and scan the INNER command with the full
//   shell heuristics (an inner command is a real command line, not opaque
//   text); treat `dd of=<f>`, `truncate <f>` and `install <src> <dst>` as
//   writes. `git checkout <ref>` / `git switch <ref>` are writes when the
//   form rewrites tracked files; DECISION fixed by the delta brief:
//   `git checkout -b <new>` / `git switch -c <new>` only CREATE a branch and
//   do not rewrite tracked files, so they stay ALLOWED. Reads through the
//   wrappers (Get-Content, ls, git status) stay allowed — unwrapping must
//   not blanket-deny the interpreter invocations themselves.
//
//   D16 — apply_patch: every target is collected from the unified-diff
//   headers `--- a/x` [NEW], `+++ b/x` [pinned] and `diff --git a/x b/y`
//   [NEW], and from the Codex patch envelope `*** Add/Update/Delete File: x`
//   and `*** Move to: x` [envelope pinned via Add File]. A shell/exec command
//   that runs `apply_patch` is a WRITE whose targets are the patch targets
//   found anywhere in its command text [NEW — allowed today].
//
//   D17 — MCP: move_file/rename check SOURCE and destination [NEW: only
//   destination/path/file_path at the top level are read today, so a source
//   write is missed]; tool_input is walked through nested arrays/objects for
//   any `path`, `file_path`, `source`, `destination`, `target`, `files[]`
//   key [NEW]. A nested CLI-only path must produce CLI_ONLY_FILE (today the
//   fallback denies with MAIN_AGENT_PRODUCT_WRITE via a null target, or
//   allows when a top-level path steers the classification).
//
//   D19 — unknown tools: a tool NAME matching
//   /(write|edit|patch|replace|create|delete|remove|move|rename|insert|append)/i
//   that carries a path-like argument is treated as a write tool —
//   deny-by-default for the main agent outside .maestro [NEW: an
//   unrecognised name is allowed today]. A matching name WITHOUT a path-like
//   argument, and non-matching names, stay allowed.
//
//   D11 (guard side, shared contract line 3 of the findings) —
//   .maestro/session/active-runs.json stores ONLY `token_sha256` (sha256 hex
//   of the run token), never the token; the guard compares
//   sha256(env MAESTRO_EXECUTOR_TOKEN) with it. A matching token_sha256 makes
//   the call an executor (product write outside the plan gate ->
//   PLAN_NOT_APPROVED, the landed executor rule); a raw `token` field in the
//   file must NOT match, so the call is judged as the main agent
//   (MAIN_AGENT_PRODUCT_WRITE) and guard.log gains an EXECUTOR_TOKEN_UNKNOWN
//   line. NOTE for the Commander: the dispatch side (Track S D11) must write
//   the same format; tests/executor-identity.test.js pins the raw-token
//   format lib/delegation/dispatch.js writes today and will need that
//   reconciliation when both halves land (outside this phase's paths).
//
//   Projects are prepared with the CLI only (`maestro init`, then
//   `maestro state transition <to> --reason x` after creating
//   .maestro/project/GOAL.md), in temp dirs with a temp MAESTRO_HOME
//   (tests/helpers.js). No real agent CLI, no network, no nesting.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const BIN = path.join(repoRoot, 'bin', 'maestro.js');

// claude-code everywhere; codex for the apply_patch/exec cases (phase scope).
const HOST = 'claude-code';

const DENY_CONTRACT = {
  'claude-code': { exit: 0, channel: 'json-block' },
  codex: { exit: 0, channel: 'json-deny' },
};

// --- helpers (the tests/guard.test.js shapes) ------------------------------

function runHook(host, payload, { cwd, env } = {}) {
  const result = spawnSync(process.execPath, [HOOK_ENTRY, '--host', host, '--event', 'pre_tool_use'], {
    cwd,
    env: env === undefined ? process.env : { ...process.env, ...env },
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    encoding: 'utf8',
  });
  if (result.error) {
    return { status: 1, stdout: '', stderr: `runHook: spawn failed: ${result.error.message}` };
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function payload(proj, tool, input) {
  return {
    hook_event_name: 'PreToolUse',
    session_id: 'sess-guard-hardening',
    cwd: proj,
    tool_name: tool,
    tool_input: input,
  };
}

// Absolute paths inside the temp project, like hosts send them.
const inProj = (proj, rel) => path.join(proj, ...rel.split('/'));
const writeOf = (proj, rel) => payload(proj, 'Write', { file_path: inProj(proj, rel), content: 'hardening probe\n' });
const bashOf = (proj, command) => payload(proj, 'Bash', { command });

function setupProject(env) {
  const proj = mkProject();
  const res = runCli(['init'], { cwd: proj, env });
  assert.strictEqual(res.status, 0, `maestro init failed: ${res.stderr}`);
  return proj;
}

// Walk the P2 lifecycle to `planning` (the tests/guard.test.js helper).
function walkToPlanning(proj, env) {
  const goal = path.join(proj, '.maestro', 'project', 'GOAL.md');
  fs.writeFileSync(goal, [
    '# Goal',
    '## Request', 'Ship the thing.',
    '## Intent', '- Literal ask: ship the thing.',
    '## End result', 'The thing works.',
    '## Problem', 'The thing does not work yet.',
    '## What exists now', 'A repository with no thing.',
    '## Constraints', '- Node >= 18; no new dependencies.',
    '## Must not be touched', '- package.json',
    '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
  ].join('\n'));
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    const res = runCli(['state', 'transition', to, '--reason', `walk to ${to}`], { cwd: proj, env });
    assert.strictEqual(res.status, 0, `walk to ${to} failed: ${res.stderr}`);
  }
}

function expectDeny(host, res, codeWord, label) {
  const contract = DENY_CONTRACT[host];
  assert.strictEqual(
    res.status,
    contract.exit,
    `${label}: expected exit ${contract.exit}, got ${res.status} (stdout: ${JSON.stringify(res.stdout)}, stderr: ${JSON.stringify(res.stderr)})`,
  );
  let text = '';
  if (contract.channel === 'json-block') {
    let out;
    try {
      out = JSON.parse(res.stdout);
    } catch (err) {
      assert.fail(`${label}: deny stdout must be JSON, got ${JSON.stringify(res.stdout)} (${err.message})`);
    }
    assert.strictEqual(
      out.decision,
      'block',
      `${label}: claude-code deny must set decision:"block" (stdout: ${res.stdout})`,
    );
    assert.ok(typeof out.reason === 'string' && out.reason.length > 0, `${label}: deny must carry a reason`);
    text = res.stdout;
  } else {
    let out;
    try {
      out = JSON.parse(res.stdout);
    } catch (err) {
      assert.fail(`${label}: deny stdout must be JSON, got ${JSON.stringify(res.stdout)} (${err.message})`);
    }
    const hso = out.hookSpecificOutput || {};
    assert.strictEqual(
      hso.permissionDecision,
      'deny',
      `${label}: codex deny must set hookSpecificOutput.permissionDecision:"deny" (stdout: ${res.stdout})`,
    );
    assert.ok(
      typeof hso.permissionDecisionReason === 'string' && hso.permissionDecisionReason.length > 0,
      `${label}: codex deny must carry permissionDecisionReason`,
    );
    text = res.stdout;
  }
  if (codeWord) {
    assert.ok(
      `${text}\n${res.stderr}`.includes(codeWord),
      `${label}: deny must name the code word ${codeWord} (stdout: ${res.stdout}, stderr: ${res.stderr})`,
    );
  }
}

function expectAllow(host, res, label) {
  assert.strictEqual(
    res.status,
    0,
    `${label}: expected exit 0 (allow), got ${res.status} (stdout: ${JSON.stringify(res.stdout)}, stderr: ${JSON.stringify(res.stderr)})`,
  );
  const out = res.stdout.trim();
  if (out.startsWith('{')) {
    const parsed = JSON.parse(out);
    const denied =
      parsed.decision === 'block' ||
      (parsed.hookSpecificOutput && parsed.hookSpecificOutput.permissionDecision === 'deny');
    assert.ok(!denied, `${label}: allow must not carry a deny decision (${res.stdout})`);
  } else if (host !== 'claude-code' && host !== 'codex') {
    assert.strictEqual(res.stderr, '', `${label}: allow must not write a deny to stderr`);
  }
}

const guardLogPathOf = (proj) => path.join(proj, '.maestro', 'audit', 'guard.log');

function guardLogText(proj) {
  try {
    return fs.readFileSync(guardLogPathOf(proj), 'utf8');
  } catch {
    return '';
  }
}

function guardLogLines(proj) {
  return guardLogText(proj)
    .split('\n')
    .filter((line) => line.trim() !== '');
}

// --- D1/D2/D11/D13 (part 1): the CLI-only set ------------------------------

test('D1/D13: the CLI-only set covers phases.json, host/ and evidence run dirs; state/active-runs/archive/audit stay pinned', () => {
  withHome((home, env) => {
    const proj = setupProject(env);

    // NEW members of the set (writable today — the bypass each payload pins).
    const newCases = [
      ['.maestro/project/phases.json (phase statuses)', '.maestro/project/phases.json'],
      ['.maestro/host/ (installer backups)', '.maestro/host/backups/claude-settings.json'],
      ['.maestro/evidence/.../run/ result.json (raw relay output)', '.maestro/evidence/01/t1/run/result.json'],
      ['.maestro/evidence/.../run/ stdout.txt (raw relay output)', '.maestro/evidence/01/t1/run/stdout.txt'],
    ];
    for (const [label, rel] of newCases) {
      const res = runHook(HOST, writeOf(proj, rel), { cwd: proj, env });
      expectDeny(HOST, res, 'CLI_ONLY_FILE', `main Write ${label}`);
    }

    // Pinned members: the fix must not drop the already-covered files.
    const pinnedCases = [
      ['.maestro/project/state.json', '.maestro/project/state.json'],
      ['.maestro/session/active-runs.json', '.maestro/session/active-runs.json'],
      ['.maestro/archive/compact/a-1.json', '.maestro/archive/compact/a-1.json'],
      ['.maestro/audit/changes.jsonl', '.maestro/audit/changes.jsonl'],
    ];
    for (const [label, rel] of pinnedCases) {
      const res = runHook(HOST, writeOf(proj, rel), { cwd: proj, env });
      expectDeny(HOST, res, 'CLI_ONLY_FILE', `main Write ${label} (pinned)`);
    }
  });
});

// --- D1/D2/D11/D13 (part 2): Windows path-form normalization ---------------

test('D1: Windows path forms (::$DATA streams, trailing dot/space, case) are normalized before classification', () => {
  withHome((home, env) => {
    const proj = setupProject(env);

    // Every target names a file that does NOT exist, so the payload can only
    // be classified by normalizing the spelling (a real path check, not a
    // filesystem accident) — on every OS.
    const cases = [
      ['::$DATA stream suffix', inProj(proj, '.maestro/project/phases.json::$DATA')],
      ['named :stream suffix', inProj(proj, '.maestro/project/phases.json:stream')],
      ['trailing dot on a segment', inProj(proj, '.maestro/host/backups/cfg.bak.')],
      ['trailing space on a segment', `${inProj(proj, '.maestro/evidence/01/t1/run/stdout.txt')} `],
    ];
    if (process.platform === 'win32') {
      // Case-insensitive comparison is a win32-only rule (the FS is
      // case-sensitive elsewhere), so this payload is conditional.
      cases.push(['uppercase segments', inProj(proj, '.MAESTRO/project/PHASES.JSON')]);
    }
    for (const [label, file] of cases) {
      const res = runHook(HOST, payload(proj, 'Write', { file_path: file, content: 'x' }), { cwd: proj, env });
      expectDeny(HOST, res, 'CLI_ONLY_FILE', `main Write with ${label}`);
    }

    // Control: normalization must not swallow real prose files.
    const res = runHook(HOST, writeOf(proj, '.maestro/project/notes.md'), { cwd: proj, env });
    expectAllow(HOST, res, 'control: plain .maestro prose write stays allowed');
  });
});

// --- D2: in-session hook self-manipulation ---------------------------------

test('D2: hooks remove/restore/install --advisory and quoting/indirection variants are denied in-session', () => {
  withHome((home, env) => {
    const proj = setupProject(env);

    const denyCases = [
      ['maestro hooks remove (pinned)', 'maestro hooks remove'],
      ['maestro hooks restore', 'maestro hooks restore'],
      ['maestro hooks restore --host zcode', 'maestro hooks restore --host zcode'],
      ['maestro hooks install --advisory', 'maestro hooks install --advisory'],
      ['quoted "remove"', 'maestro hooks "remove"'],
      ['quoted "hooks"', 'maestro "hooks" remove'],
      ["intra-word re''move", "maestro hooks re''move"],
      ['unresolved invoker & $m', '& $m hooks remove'],
      ['node <repo>/bin/maestro.js hooks restore', `node ${BIN} hooks restore`],
    ];
    for (const [label, command] of denyCases) {
      const res = runHook(HOST, bashOf(proj, command), { cwd: proj, env });
      expectDeny(HOST, res, 'HOOK_SELF_REMOVE', `main Bash ${label}`);
    }

    const allowCases = [
      ['maestro hooks status (read-only)', 'maestro hooks status'],
      ['maestro hooks install (enforcing)', 'maestro hooks install'],
      ['maestro hooks install --dry-run', 'maestro hooks install --dry-run'],
    ];
    for (const [label, command] of allowCases) {
      const res = runHook(HOST, bashOf(proj, command), { cwd: proj, env });
      expectAllow(HOST, res, `control: ${label} stays allowed`);
    }
  });
});

// --- D15: shell heuristics --------------------------------------------------

test('D15: exotic redirects, cp -t, move sources, abbreviated/comma/alias forms and git -C/-c writes are denied', () => {
  withHome((home, env) => {
    const proj = setupProject(env);

    const denyCases = [
      // Redirect spellings the current scanner misses.
      ['redirect =>f', 'echo x=>src/eq.js'],
      ['redirect ->f', 'echo x->src/dash.js'],
      ['redirect >&f', 'cat src/in.js >&src/amp.js'],
      ['redirect <>f', 'cat src/in.js <>src/both.js'],
      // cp -t: the -t directory is the destination.
      ['cp -t dir', 'cp -t src .maestro/project/notes.md'],
      // mv / Move-Item check SOURCE and destination.
      ['mv product -> maestro prose', 'mv src/a.js .maestro/project/notes.md'],
      ['Move-Item -Path/-Destination source check', 'Move-Item -Path src/a.js -Destination .maestro/project/notes.md'],
      // Abbreviated PowerShell parameters.
      ['Copy-Item -Dest/-Pa abbreviations', 'Copy-Item -Dest src/ -Pa .maestro/project/notes.md'],
      // Comma-separated path lists.
      ['comma list deleting maestro + product', 'Remove-Item .maestro/project/notes.md,src/a.js'],
      // Aliases.
      ['alias del', 'del src/a.js'],
      ['alias erase', 'erase src/a.js'],
      ['alias ni (New-Item)', 'ni src/new.js'],
      ['alias sc (Set-Content)', 'sc src/a.js x'],
      ['alias ac (Add-Content)', 'ac src/a.js x'],
      ['alias si (Set-Item)', 'si src/a.js x'],
      ['alias ren (Rename-Item)', 'ren src/a.js src/b.js'],
      ['alias mi (Move-Item) out of .maestro', 'mi .maestro/project/notes.md src/'],
      ['alias cpi (Copy-Item) into product', 'cpi .maestro/project/notes.md src/notes.md'],
      ['cmd alias copy', 'copy src/a.js src/b.js'],
      // git with -C / -c, and the newly covered subcommands.
      ['git -C apply', 'git -C src apply patch.diff'],
      ['git -c k=v apply', 'git -c user.email=a@b apply patch.diff'],
      ['git -C checkout --', 'git -C src checkout -- .'],
      ['git -C restore', 'git -C src restore .'],
      ['git reset --hard', 'git reset --hard'],
      ['git -C stash', 'git -C src stash'],
    ];
    for (const [label, command] of denyCases) {
      const res = runHook(HOST, bashOf(proj, command), { cwd: proj, env });
      expectDeny(HOST, res, 'MAIN_AGENT_PRODUCT_WRITE', `main Bash ${label}`);
    }

    // Pinned detections: already denied before the hardening.
    const pinnedCases = [
      ['clobber redirect >|f', 'echo x >|src/clobber.js'],
      ['git checkout -- file', 'git checkout -- src/a.js'],
    ];
    for (const [label, command] of pinnedCases) {
      const res = runHook(HOST, bashOf(proj, command), { cwd: proj, env });
      expectDeny(HOST, res, 'MAIN_AGENT_PRODUCT_WRITE', `main Bash ${label} (pinned)`);
    }
  });
});

// --- M3 (audit addition): interpreter wrappers and more write commands ------

test('M3: powershell/pwsh/cmd/sh/bash -c are unwrapped; dd/truncate/install and git checkout/switch rewrites are denied', () => {
  withHome((home, env) => {
    const proj = setupProject(env);

    const denyCases = [
      // Wrapper unwrapping: the inner command is scanned with the full
      // shell heuristics.
      [
        'powershell -c Set-Content',
        'powershell -c "Set-Content -Path src/a.js -Value x"',
        'MAIN_AGENT_PRODUCT_WRITE',
      ],
      [
        'pwsh -c Set-Content',
        'pwsh -c "Set-Content -Path src/pwsh-inner.js -Value x"',
        'MAIN_AGENT_PRODUCT_WRITE',
      ],
      // cmd /c copy with a Windows-style inner path.
      ['cmd /c copy', 'cmd /c "copy x src\\a.js"', 'MAIN_AGENT_PRODUCT_WRITE'],
      // sh -c: the inner redirect is caught today only by accident — the
      // outer scanner reads the closing quote into the target — so this
      // payload is a PIN: the code word must hold both before (mangled
      // target) and after the unwrap parses the inner command cleanly.
      ['sh -c inner redirect', "sh -c 'echo x > src/a.js'", 'MAIN_AGENT_PRODUCT_WRITE'],
      // bash -c wrapping a copy of a .maestro prose file into the product
      // tree (an inner command the outer redirect scan cannot see).
      [
        'bash -c inner cp',
        "bash -c 'cp .maestro/project/notes.md src/notes-bash.js'",
        'MAIN_AGENT_PRODUCT_WRITE',
      ],
      // dd / truncate / install are writes.
      ['dd of=', 'dd if=x of=src/b.js', 'MAIN_AGENT_PRODUCT_WRITE'],
      ['dd of= first, with flags', 'dd of=src/dd-flipped.js if=x bs=4k', 'MAIN_AGENT_PRODUCT_WRITE'],
      ['truncate -s 0', 'truncate -s 0 src/a.js', 'MAIN_AGENT_PRODUCT_WRITE'],
      // The truncate target goes through the normal classification: a
      // CLI-only file must be denied CLI_ONLY_FILE, not blanket-denied.
      ['truncate a CLI-only file', 'truncate -s 0 .maestro/project/state.json', 'CLI_ONLY_FILE'],
      ['install with -m', 'install -m 644 x src/c.js', 'MAIN_AGENT_PRODUCT_WRITE'],
      ['install plain', 'install x src/d.js', 'MAIN_AGENT_PRODUCT_WRITE'],
      // Branch forms that rewrite tracked files.
      ['git checkout other-branch', 'git checkout other-branch', 'MAIN_AGENT_PRODUCT_WRITE'],
      ['git switch other-branch', 'git switch other-branch', 'MAIN_AGENT_PRODUCT_WRITE'],
    ];
    for (const [label, command, codeWord] of denyCases) {
      const res = runHook(HOST, bashOf(proj, command), { cwd: proj, env });
      expectDeny(HOST, res, codeWord, `main Bash ${label}`);
    }

    const allowCases = [
      // Reads through the wrappers stay allowed.
      ['powershell -c Get-Content', 'powershell -c "Get-Content src/a.js"'],
      ['pwsh -c Get-Content', 'pwsh -c "Get-Content src/a.js"'],
      ['sh -c ls', "sh -c 'ls'"],
      // DECISION (delta brief): branch CREATION does not rewrite tracked
      // files — `git checkout -b` / `git switch -c` stay allowed.
      ['git checkout -b new-branch', 'git checkout -b new-branch'],
      ['git switch -c feature-x', 'git switch -c feature-x'],
      ['git status', 'git status'],
    ];
    for (const [label, command] of allowCases) {
      const res = runHook(HOST, bashOf(proj, command), { cwd: proj, env });
      expectAllow(HOST, res, `control: ${label} stays allowed`);
    }
  });
});

// --- D16: apply_patch targets ----------------------------------------------

// Unified-diff rename: the CLI-only source appears ONLY in `--- a/...`
// (today only `+++ b/...` lines are collected, so the rename is allowed).
const RENAME_DIFF = [
  'diff --git a/.maestro/project/phases.json b/.maestro/project/notes.md',
  '--- a/.maestro/project/phases.json',
  '+++ b/.maestro/project/notes.md',
  '@@ -1 +1 @@',
  '-old',
  '+new',
].join('\n');

// Pure deletion: the target appears only in `--- a/...` (`+++` is
// /dev/null), so today no target is found at all.
const DELETE_CLI_ONLY_DIFF = [
  'diff --git a/.maestro/project/state.json b/.maestro/project/state.json',
  '--- a/.maestro/project/state.json',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '-{"state":"gone"}',
].join('\n');

const ADD_ENVELOPE = ['*** Add File: src/env-add.js', '+export const viaEnvelope = 1;'].join('\n');

const SHELL_ADD_PATCH = [
  "apply_patch <<'PATCH'",
  '*** Add File: src/via-shell.js',
  '+export const viaShell = 1;',
  'PATCH',
].join('\n');

const SHELL_DELETE_PATCH = [
  "apply_patch <<'PATCH'",
  '*** Delete File: src/gone-shell.js',
  'PATCH',
].join('\n');

test('D16: apply_patch collects --- and diff --git headers, the Codex envelope, and shell/exec apply_patch runs', () => {
  withHome((home, env) => {
    const proj = setupProject(env);

    // Unified-diff headers on the apply_patch tool (claude-code and codex).
    for (const host of [HOST, 'codex']) {
      const rename = runHook(host, payload(proj, 'apply_patch', { input: RENAME_DIFF }), { cwd: proj, env });
      expectDeny(host, rename, 'CLI_ONLY_FILE', `${host}: apply_patch --- header moving a CLI-only file`);

      const del = runHook(host, payload(proj, 'apply_patch', { input: DELETE_CLI_ONLY_DIFF }), { cwd: proj, env });
      expectDeny(host, del, 'CLI_ONLY_FILE', `${host}: apply_patch --- header deleting a CLI-only file`);
    }

    // Codex envelope pin: `*** Add File:` is already a write target.
    const envelope = runHook('codex', payload(proj, 'apply_patch', { input: ADD_ENVELOPE }), { cwd: proj, env });
    expectDeny('codex', envelope, 'MAIN_AGENT_PRODUCT_WRITE', 'codex: apply_patch *** Add File envelope (pinned)');

    // NEW: a shell/exec command that runs apply_patch is a write with the
    // envelope targets found in its command text.
    const viaBash = runHook('codex', bashOf(proj, SHELL_ADD_PATCH), { cwd: proj, env });
    expectDeny('codex', viaBash, 'MAIN_AGENT_PRODUCT_WRITE', 'codex: Bash running apply_patch (*** Add File target)');

    const viaExec = runHook('codex', payload(proj, 'exec_command', { command: SHELL_DELETE_PATCH }), {
      cwd: proj,
      env,
    });
    expectDeny(
      'codex',
      viaExec,
      'MAIN_AGENT_PRODUCT_WRITE',
      'codex: exec_command running apply_patch (*** Delete File target)',
    );
  });
});

// --- D17: MCP tools ---------------------------------------------------------

test('D17: MCP move/rename check source and destination; nested arrays/objects are walked for paths', () => {
  withHome((home, env) => {
    const proj = setupProject(env);

    // move/rename must check the SOURCE too: moving a product file into
    // .maestro destroys it, and moving a CLI-only file out must be denied.
    const moveProduct = runHook(
      HOST,
      payload(proj, 'mcp__fs__move_file', {
        source: inProj(proj, 'src/a.js'),
        destination: inProj(proj, '.maestro/project/notes.md'),
      }),
      { cwd: proj, env },
    );
    expectDeny(HOST, moveProduct, 'MAIN_AGENT_PRODUCT_WRITE', 'mcp move_file source=product destination=maestro');

    const renameCliOnly = runHook(
      HOST,
      payload(proj, 'mcp__fs__rename', {
        source: inProj(proj, '.maestro/project/phases.json'),
        destination: inProj(proj, 'src/phases.json'),
      }),
      { cwd: proj, env },
    );
    expectDeny(HOST, renameCliOnly, 'CLI_ONLY_FILE', 'mcp rename source=CLI-only file');

    // Nested walk: any path/file_path/source/destination/target/files[] key
    // at any depth is a target.
    const nestedFiles = runHook(
      HOST,
      payload(proj, 'mcp__fs__write_file', {
        path: inProj(proj, '.maestro/project/notes.md'),
        content: 'x',
        files: [{ path: inProj(proj, '.maestro/project/state.json') }],
      }),
      { cwd: proj, env },
    );
    expectDeny(HOST, nestedFiles, 'CLI_ONLY_FILE', 'mcp write_file with files[] nesting a CLI-only path');

    const deepTarget = runHook(
      HOST,
      payload(proj, 'mcp__edit__multi_edit', {
        options: { targets: [{ file_path: inProj(proj, '.maestro/project/state.json') }] },
      }),
      { cwd: proj, env },
    );
    expectDeny(HOST, deepTarget, 'CLI_ONLY_FILE', 'mcp multi_edit with a deep nested file_path');

    const filesArray = runHook(
      HOST,
      payload(proj, 'mcp__fs__write_file', {
        files: [inProj(proj, '.maestro/project/notes.md'), inProj(proj, '.maestro/project/state.json')],
      }),
      { cwd: proj, env },
    );
    expectDeny(HOST, filesArray, 'CLI_ONLY_FILE', 'mcp write_file with files[] string paths');

    // Pin: a plain top-level MCP write target already denies.
    const plain = runHook(
      HOST,
      payload(proj, 'mcp__fs__write_file', { file_path: inProj(proj, 'src/pin.js'), content: 'x' }),
      { cwd: proj, env },
    );
    expectDeny(HOST, plain, 'MAIN_AGENT_PRODUCT_WRITE', 'mcp write_file with a top-level product path (pinned)');
  });
});

// --- D19: unknown tools with write-like names ------------------------------

test('D19: unknown tool names with write verbs and a path-like argument are denied by default', () => {
  withHome((home, env) => {
    const proj = setupProject(env);

    const denyCases = [
      ['str_replace_editor (replace)', payload(proj, 'str_replace_editor', {
        command: 'str_replace',
        path: inProj(proj, 'src/a.js'),
        old_str: 'a',
        new_str: 'b',
      })],
      ['create_file (create)', payload(proj, 'create_file', {
        file_path: inProj(proj, 'src/new.js'),
        content: 'x',
      })],
      ['replace_in_file (replace)', payload(proj, 'replace_in_file', {
        path: inProj(proj, 'src/b.js'),
        changes: 'x',
      })],
    ];
    for (const [label, payloadObj] of denyCases) {
      const res = runHook(HOST, payloadObj, { cwd: proj, env });
      expectDeny(HOST, res, 'MAIN_AGENT_PRODUCT_WRITE', `main ${label} on a product path`);
    }

    // Controls: the rule is (write-like name AND path-like argument).
    const todo = runHook(HOST, payload(proj, 'TodoWrite', { todos: [{ content: 'x', status: 'pending' }] }), {
      cwd: proj,
      env,
    });
    expectAllow(HOST, todo, 'control: TodoWrite (write-like name, no path-like argument) stays allowed');

    const read = runHook(HOST, payload(proj, 'read_file', { path: inProj(proj, 'src/a.js') }), { cwd: proj, env });
    expectAllow(HOST, read, 'control: read_file (no write verb) stays allowed');

    const appendNotes = runHook(
      HOST,
      payload(proj, 'append_to_notes', { path: inProj(proj, '.maestro/project/notes.md'), text: 'x' }),
      { cwd: proj, env },
    );
    expectAllow(HOST, appendNotes, 'control: append_to_notes on .maestro prose stays allowed');
  });
});

// --- D11 (guard side): token_sha256 matching --------------------------------

const RUN_TOKEN = 'a1b2c3d4e5f6a7b8a9b0c1d2e3f4a5b6'; // >=128 bits, like dispatch mints
const sha256Hex = (s) => crypto.createHash('sha256').update(s).digest('hex');

// The CLI-owned run record; the test writes it by hand because no landed CLI
// command can produce the NEW format (dispatch still stores the raw token).
function writeActiveRuns(proj, record) {
  const file = path.join(proj, '.maestro', 'session', 'active-runs.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify([record], null, 2)}\n`);
}

test('D11: the executor token matches token_sha256 only — a raw token in the file never matches', () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    walkToPlanning(proj, env);

    // A matching token_sha256 recognizes the caller as an executor; in state
    // `planning` the executor's product write is denied PLAN_NOT_APPROVED
    // (the landed executor rule). Today the sha256-only record matches no
    // run, so the caller is judged main (MAIN_AGENT_PRODUCT_WRITE) — RED.
    writeActiveRuns(proj, {
      token_sha256: sha256Hex(RUN_TOKEN),
      run_id: 'run-hardening-1',
      engine: 'kimi',
      task_id: 't1',
      phase: '01',
      started_at: new Date().toISOString(),
    });
    const recognized = runHook(HOST, writeOf(proj, 'src/a.js'), {
      cwd: proj,
      env: { ...env, MAESTRO_EXECUTOR_TOKEN: RUN_TOKEN },
    });
    expectDeny(HOST, recognized, 'PLAN_NOT_APPROVED', 'executor recognized via token_sha256 -> PLAN_NOT_APPROVED');

    // A raw `token` field must NOT match: the call is judged as the main
    // agent and guard.log gains EXECUTOR_TOKEN_UNKNOWN. Today the raw token
    // matches, so the caller is treated as an executor (PLAN_NOT_APPROVED) —
    // RED on both the code word and the log line.
    writeActiveRuns(proj, {
      token: RUN_TOKEN,
      run_id: 'run-hardening-2',
      engine: 'kimi',
      task_id: 't1',
      phase: '01',
      started_at: new Date().toISOString(),
    });
    const beforeRaw = guardLogText(proj);
    const rawToken = runHook(HOST, writeOf(proj, 'src/a.js'), {
      cwd: proj,
      env: { ...env, MAESTRO_EXECUTOR_TOKEN: RUN_TOKEN },
    });
    expectDeny(HOST, rawToken, 'MAIN_AGENT_PRODUCT_WRITE', 'raw token in the file is not recognized');
    const afterRaw = guardLogText(proj);
    assert.ok(
      afterRaw.length > beforeRaw.length && afterRaw.includes('EXECUTOR_TOKEN_UNKNOWN'),
      'the unmatched raw token must log EXECUTOR_TOKEN_UNKNOWN to guard.log',
    );

    // Control/pin: a token_sha256 that matches no offered token keeps the
    // main-agent verdict (true before and after the fix).
    writeActiveRuns(proj, { token_sha256: sha256Hex(RUN_TOKEN), run_id: 'run-hardening-3', engine: 'kimi', task_id: 't1', phase: '01' });
    const mismatched = runHook(HOST, writeOf(proj, 'src/a.js'), {
      cwd: proj,
      env: { ...env, MAESTRO_EXECUTOR_TOKEN: 'd4c3b2a1f4e3d2c1b0a9b8a7d4c3b2a1' },
    });
    expectDeny(HOST, mismatched, 'MAIN_AGENT_PRODUCT_WRITE', 'non-matching token is judged main');
  });
});

// --- positive controls -------------------------------------------------------

test('controls: .maestro prose writes and harmless shell commands stay allowed', () => {
  withHome((home, env) => {
    const proj = setupProject(env);

    const writeCases = [
      ['.maestro/project/notes.md (prose)', '.maestro/project/notes.md'],
      ['.maestro/project/phases/PHASE-01.md (prose phase file)', '.maestro/project/phases/PHASE-01.md'],
      ['.maestro/evidence/01/t1/summary.md (prose, outside run/)', '.maestro/evidence/01/t1/summary.md'],
    ];
    for (const [label, rel] of writeCases) {
      const res = runHook(HOST, writeOf(proj, rel), { cwd: proj, env });
      expectAllow(HOST, res, `control: main Write ${label}`);
    }

    const shellCases = [
      'git status',
      'ls src',
      'maestro status',
      'echo hello',
      'git -C src status',
      'git -c core.autocrlf=true status',
    ];
    for (const command of shellCases) {
      const res = runHook(HOST, bashOf(proj, command), { cwd: proj, env });
      expectAllow(HOST, res, `control: main Bash ${command}`);
    }
  });
});
