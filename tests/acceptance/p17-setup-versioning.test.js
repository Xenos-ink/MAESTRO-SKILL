'use strict';

// PHASE-01 p01t2 — acceptance tests for PHASE-02 (the setup version system).
// Written test-first: on release/0.10.0 today nothing below exists — setup
// init writes no SETUP-VERSION and no decisions/ folder, discover reports no
// version state, check has no SETUP_OUTDATED / SETUP_VERSION_NEWER gate,
// verify has no ARCHITECTURE_OUTDATED gate, and status / doctor / SessionStart
// say nothing about the setup version. Every test fails for that reason until
// PHASE-02 lands; it is run unchanged there.
//
// Fixed contract under test (PHASE-02 Scope; GOAL.md SC-01):
//
//   Marker      `maestro setup init --mode greenfield|brownfield` writes
//               .maestro/setup/SETUP-VERSION = 1.1.0 and creates
//               .maestro/setup/decisions/.
//   Discover    `maestro setup discover --json` carries setup_version,
//               current_setup_version, setup_state (current|outdated|newer),
//               outdated, newer, missing_docs and update_hint.
//   Classify    A 1.0.0 setup (legacy eight-entry manifest, no
//               09-release-management.md, no SETUP-VERSION) is outdated with
//               missing_docs [09-release-management.md] and an update_hint
//               naming maestro-setup. A same-version setup missing the
//               document is the existing SETUP_INVALID fault, not
//               SETUP_OUTDATED. A SETUP-VERSION above 1.1.0 is newer.
//   Check       SETUP_OUTDATED names 09-release-management.md, both versions
//               and maestro-setup; SETUP_VERSION_NEWER refuses a newer marker;
//               an upgraded eight-entry manifest with 09 and SETUP-VERSION
//               1.1.0 passes.
//   Verify      advisory warns about the outdated setup and maestro-setup;
//               strict refuses ARCHITECTURE_OUTDATED.
//   Surfaces    `maestro status`, `maestro doctor` (text and --json) and the
//               SessionStart hook through hooks/core/maestro-hook.js show
//               outdated, the missing 09 document and /maestro-setup.
//   No upgrade  `maestro setup upgrade` exits 2 as an unknown subcommand and
//               `maestro setup --help` never lists it.
//
// Every CLI run uses a fresh temp project (mkProject) and a fresh MAESTRO_HOME
// (withHome); session markers are stripped by the helpers.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');

const RELEASE_DOC = '09-release-management.md';
const RELEASE_TOPICS = ['Release Management', 'Documentation Strategy', 'Deployment Strategy'];
const CURRENT_SETUP_VERSION = '1.1.0';
const BASELINE_SETUP_VERSION = '1.0.0';

const setupDir = (cwd) => path.join(cwd, '.maestro', 'setup');

function setupCli(cwd, env, args) {
  return runCli(['setup', ...args], { cwd, env });
}

function jsonOf(res, label) {
  try {
    return JSON.parse(res.stdout);
  } catch {
    assert.fail(`${label}: stdout is not JSON: ${JSON.stringify(res.stdout)} (stderr: ${res.stderr})`);
  }
}

// One valid numbered document: the topic headings the manifest records for it,
// concrete text with no placeholder marker, and a Mermaid block.
function renderDoc(entry) {
  const title = entry.title || entry.file;
  const topics = Array.isArray(entry.topics) && entry.topics.length ? entry.topics : [title];
  const lines = [`# ${title}`, ''];
  for (const topic of topics) {
    lines.push(
      `## ${topic}`,
      '',
      `The team applies the ${topic} decision consistently in every component and layer of the service.`,
      '',
    );
  }
  lines.push(
    '```mermaid',
    'flowchart TD',
    '  Client[Client] --> API[HTTP Transport]',
    '  API --> Domain[Domain Services]',
    '```',
    '',
  );
  return lines.join('\n');
}

function manifestDocs(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  return manifest.docs.map((entry) => (typeof entry === 'string' ? { file: entry } : entry));
}

function fillDocs(cwd) {
  const dir = setupDir(cwd);
  for (const entry of manifestDocs(dir)) {
    if (typeof entry.file !== 'string' || !/^0\d-.+\.md$/.test(entry.file)) continue;
    fs.writeFileSync(path.join(dir, entry.file), renderDoc(entry), 'utf8');
  }
}

function initWithDocs(cwd, env, mode = 'greenfield') {
  const res = setupCli(cwd, env, ['init', '--mode', mode]);
  assert.strictEqual(res.status, 0, `setup init --mode ${mode} must exit 0 (stderr: ${res.stderr})`);
  fillDocs(cwd);
}

function writeReleaseDoc(cwd) {
  fs.writeFileSync(
    path.join(setupDir(cwd), RELEASE_DOC),
    renderDoc({ file: RELEASE_DOC, title: 'Release Management', topics: RELEASE_TOPICS }),
    'utf8',
  );
}

function writeSetupVersion(cwd, version) {
  fs.writeFileSync(path.join(setupDir(cwd), 'SETUP-VERSION'), `${version}\n`);
}

// A legacy 1.0.0 setup: the manifest lists only the eight documents it was
// created with, 09-release-management.md is absent and there is no
// SETUP-VERSION marker (a missing marker means the 1.0.0 baseline).
function makeOutdated(cwd) {
  const dir = setupDir(cwd);
  const manifestFile = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  manifest.docs = manifest.docs.filter((entry) => (typeof entry === 'string' ? entry : entry.file) !== RELEASE_DOC);
  assert.strictEqual(manifest.docs.length, 8, 'the legacy manifest must keep eight document entries');
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  fs.rmSync(path.join(dir, RELEASE_DOC), { force: true });
  fs.rmSync(path.join(dir, 'SETUP-VERSION'), { force: true });
}

function initProject(cwd, env) {
  const res = runCli(['init'], { cwd, env });
  assert.strictEqual(res.status, 0, `maestro init must exit 0 (stderr: ${res.stderr})`);
}

// The doctor JSON carries the architecture report; read the setup version
// fields from the architecture object, falling back to the top level.
function setupFields(payload) {
  const arch =
    payload && typeof payload === 'object' && payload.architecture && typeof payload.architecture === 'object'
      ? payload.architecture
      : {};
  return { ...(payload || {}), ...arch };
}

// ---------------------------------------------------------------------------
// Marker: setup init writes SETUP-VERSION and creates decisions/
// ---------------------------------------------------------------------------

for (const mode of ['greenfield', 'brownfield']) {
  test(`maestro setup init --mode ${mode} writes SETUP-VERSION 1.1.0 and creates decisions/`, () => {
    withHome((home, env) => {
      const cwd = mkProject();
      const res = setupCli(cwd, env, ['init', '--mode', mode]);
      assert.strictEqual(res.status, 0, `setup init --mode ${mode} must exit 0 (stderr: ${res.stderr})`);

      const dir = setupDir(cwd);
      const marker = path.join(dir, 'SETUP-VERSION');
      assert.ok(fs.existsSync(marker), 'setup init must write .maestro/setup/SETUP-VERSION');
      assert.strictEqual(
        fs.readFileSync(marker, 'utf8').trim(),
        CURRENT_SETUP_VERSION,
        'SETUP-VERSION must hold 1.1.0',
      );

      const decisions = path.join(dir, 'decisions');
      assert.ok(
        fs.existsSync(decisions) && fs.statSync(decisions).isDirectory(),
        'setup init must create the .maestro/setup/decisions/ directory',
      );
    });
  });
}

// ---------------------------------------------------------------------------
// Discover: the version state fields
// ---------------------------------------------------------------------------

test('setup discover --json reports the current setup version state', () => {
  withHome((home, env) => {
    const cwd = mkProject();
    initWithDocs(cwd, env);

    const res = setupCli(cwd, env, ['discover', '--json']);
    assert.strictEqual(res.status, 0, `setup discover --json must exit 0 (stderr: ${res.stderr})`);
    const data = jsonOf(res, 'setup discover --json');
    assert.strictEqual(data.setup_version, CURRENT_SETUP_VERSION, `setup_version must be 1.1.0: ${JSON.stringify(data.setup_version)}`);
    assert.strictEqual(
      data.current_setup_version,
      CURRENT_SETUP_VERSION,
      `current_setup_version must be 1.1.0: ${JSON.stringify(data.current_setup_version)}`,
    );
    assert.strictEqual(data.setup_state, 'current', `setup_state must be "current": ${JSON.stringify(data.setup_state)}`);
    assert.strictEqual(data.outdated, false, `outdated must be false: ${JSON.stringify(data.outdated)}`);
    assert.ok(Array.isArray(data.missing_docs), `missing_docs must be an array: ${JSON.stringify(data.missing_docs)}`);
    assert.deepStrictEqual(data.missing_docs, [], 'a current setup has no missing documents');
  });
});

test('setup discover --json classifies a 1.0.0 setup as outdated with the missing 09 document', () => {
  withHome((home, env) => {
    const cwd = mkProject();
    initWithDocs(cwd, env);
    makeOutdated(cwd);

    const res = setupCli(cwd, env, ['discover', '--json']);
    assert.strictEqual(res.status, 0, `setup discover --json must exit 0 (stderr: ${res.stderr})`);
    const data = jsonOf(res, 'setup discover --json');
    assert.strictEqual(data.setup_version, BASELINE_SETUP_VERSION, `setup_version must read 1.0.0: ${JSON.stringify(data.setup_version)}`);
    assert.strictEqual(
      data.current_setup_version,
      CURRENT_SETUP_VERSION,
      `current_setup_version must be 1.1.0: ${JSON.stringify(data.current_setup_version)}`,
    );
    assert.strictEqual(data.setup_state, 'outdated', `setup_state must be "outdated": ${JSON.stringify(data.setup_state)}`);
    assert.strictEqual(data.outdated, true, `outdated must be true: ${JSON.stringify(data.outdated)}`);
    assert.ok(Array.isArray(data.missing_docs), `missing_docs must be an array: ${JSON.stringify(data.missing_docs)}`);
    assert.ok(
      data.missing_docs.includes(RELEASE_DOC),
      `missing_docs must include ${RELEASE_DOC}: ${JSON.stringify(data.missing_docs)}`,
    );
    assert.ok(
      typeof data.update_hint === 'string' && data.update_hint.includes('maestro-setup'),
      `update_hint must name maestro-setup: ${JSON.stringify(data.update_hint)}`,
    );
  });
});

// ---------------------------------------------------------------------------
// Check: SETUP_OUTDATED, the upgraded legacy manifest, SETUP_INVALID, newer
// ---------------------------------------------------------------------------

test('setup check refuses an outdated setup with SETUP_OUTDATED naming 09, both versions and maestro-setup', () => {
  withHome((home, env) => {
    const cwd = mkProject();
    initWithDocs(cwd, env);
    makeOutdated(cwd);

    const res = setupCli(cwd, env, ['check']);
    assert.strictEqual(res.status, 3, `setup check must exit 3 (stdout: ${res.stdout} stderr: ${res.stderr})`);
    assert.ok(res.stderr.includes('SETUP_OUTDATED'), `stderr must carry SETUP_OUTDATED: ${res.stderr}`);
    assert.ok(res.stderr.includes(RELEASE_DOC), `stderr must name ${RELEASE_DOC}: ${res.stderr}`);
    assert.ok(res.stderr.includes('maestro-setup'), `stderr must name the maestro-setup skill: ${res.stderr}`);
    assert.ok(
      res.stderr.includes(BASELINE_SETUP_VERSION) && res.stderr.includes(CURRENT_SETUP_VERSION),
      `stderr must name both setup versions: ${res.stderr}`,
    );
    assert.ok(!res.stderr.includes('SETUP_INVALID'), `an outdated setup is not SETUP_INVALID: ${res.stderr}`);
  });
});

test('a legacy eight-entry manifest with 09 and SETUP-VERSION 1.1.0 passes setup check and reports current', () => {
  withHome((home, env) => {
    const cwd = mkProject();
    initWithDocs(cwd, env);
    makeOutdated(cwd);
    writeReleaseDoc(cwd);
    writeSetupVersion(cwd, CURRENT_SETUP_VERSION);

    const check = setupCli(cwd, env, ['check']);
    assert.strictEqual(check.status, 0, `an upgraded setup must pass check (stderr: ${check.stderr})`);

    const res = setupCli(cwd, env, ['discover', '--json']);
    assert.strictEqual(res.status, 0, `setup discover --json must exit 0 (stderr: ${res.stderr})`);
    const data = jsonOf(res, 'setup discover --json');
    assert.strictEqual(data.setup_state, 'current', `an upgraded setup is current: ${JSON.stringify(data.setup_state)}`);
    assert.strictEqual(data.outdated, false, `an upgraded setup is not outdated: ${JSON.stringify(data.outdated)}`);
    assert.deepStrictEqual(data.missing_docs, [], 'an upgraded setup has no missing documents');
  });
});

test('a current setup missing 09 is SETUP_INVALID, not SETUP_OUTDATED', () => {
  withHome((home, env) => {
    const cwd = mkProject();
    initWithDocs(cwd, env);
    writeSetupVersion(cwd, CURRENT_SETUP_VERSION);
    fs.rmSync(path.join(setupDir(cwd), RELEASE_DOC), { force: true });

    const res = setupCli(cwd, env, ['check']);
    assert.strictEqual(res.status, 3, `setup check must exit 3 (stdout: ${res.stdout} stderr: ${res.stderr})`);
    assert.ok(res.stderr.includes('SETUP_INVALID'), `stderr must carry SETUP_INVALID: ${res.stderr}`);
    assert.ok(
      res.stderr.includes(`${RELEASE_DOC}: missing numbered document`),
      `stderr must keep the missing numbered document refusal: ${res.stderr}`,
    );
    assert.ok(!res.stderr.includes('SETUP_OUTDATED'), `a same-version missing document is not SETUP_OUTDATED: ${res.stderr}`);
  });
});

test('a SETUP-VERSION newer than the skill is reported newer and refused with SETUP_VERSION_NEWER', () => {
  withHome((home, env) => {
    const cwd = mkProject();
    initWithDocs(cwd, env);
    writeSetupVersion(cwd, '9.9.9');

    const disc = setupCli(cwd, env, ['discover', '--json']);
    assert.strictEqual(disc.status, 0, `setup discover --json must exit 0 (stderr: ${disc.stderr})`);
    const data = jsonOf(disc, 'setup discover --json');
    assert.strictEqual(data.setup_state, 'newer', `setup_state must be "newer": ${JSON.stringify(data.setup_state)}`);
    assert.strictEqual(data.newer, true, `newer must be true: ${JSON.stringify(data.newer)}`);

    const check = setupCli(cwd, env, ['check']);
    assert.strictEqual(check.status, 3, `setup check must exit 3 (stdout: ${check.stdout} stderr: ${check.stderr})`);
    assert.ok(check.stderr.includes('SETUP_VERSION_NEWER'), `stderr must carry SETUP_VERSION_NEWER: ${check.stderr}`);
    assert.ok(!check.stderr.includes('SETUP_OUTDATED'), `a newer setup is not SETUP_OUTDATED: ${check.stderr}`);
  });
});

// ---------------------------------------------------------------------------
// Verify: advisory warning, strict ARCHITECTURE_OUTDATED
// ---------------------------------------------------------------------------

test('setup verify warns about an outdated setup under advisory and refuses ARCHITECTURE_OUTDATED under strict', () => {
  withHome((home, env) => {
    const cwd = mkProject();
    initWithDocs(cwd, env);
    makeOutdated(cwd);

    const advisory = setupCli(cwd, env, ['verify']);
    assert.strictEqual(advisory.status, 0, `advisory verify must exit 0 (stderr: ${advisory.stderr})`);
    const advisoryText = `${advisory.stdout}\n${advisory.stderr}`;
    assert.ok(/outdated/i.test(advisoryText), `advisory verify must warn about the outdated setup: ${advisoryText}`);
    assert.ok(
      /maestro-setup/.test(advisoryText),
      `advisory verify warning must point at the maestro-setup skill: ${advisoryText}`,
    );

    const strictSet = setupCli(cwd, env, ['policy', 'strict']);
    assert.strictEqual(strictSet.status, 0, `setup policy strict must exit 0 (stderr: ${strictSet.stderr})`);
    const strict = setupCli(cwd, env, ['verify']);
    assert.strictEqual(strict.status, 3, `strict verify must exit 3 (stdout: ${strict.stdout} stderr: ${strict.stderr})`);
    assert.ok(
      strict.stderr.includes('ARCHITECTURE_OUTDATED'),
      `strict verify must refuse ARCHITECTURE_OUTDATED: ${strict.stderr}`,
    );
  });
});

// ---------------------------------------------------------------------------
// Surfaces: status, doctor (text and JSON), SessionStart
// ---------------------------------------------------------------------------

test('maestro status shows the outdated setup, the missing 09 document and /maestro-setup', () => {
  withHome((home, env) => {
    const cwd = mkProject();
    initProject(cwd, env);
    initWithDocs(cwd, env);
    makeOutdated(cwd);

    const res = runCli(['status'], { cwd, env });
    assert.strictEqual(res.status, 0, `maestro status must exit 0 (stderr: ${res.stderr})`);
    assert.ok(/outdated/i.test(res.stdout), `status must show the setup is outdated: ${res.stdout}`);
    assert.ok(res.stdout.includes(RELEASE_DOC), `status must name the missing ${RELEASE_DOC}: ${res.stdout}`);
    assert.ok(res.stdout.includes('/maestro-setup'), `status must point at /maestro-setup: ${res.stdout}`);
  });
});

test('maestro doctor (text and --json) shows the outdated setup, the missing 09 document and /maestro-setup', () => {
  withHome((home, env) => {
    const cwd = mkProject();
    initProject(cwd, env);
    initWithDocs(cwd, env);
    makeOutdated(cwd);

    const text = runCli(['doctor'], { cwd, env });
    assert.strictEqual(text.status, 0, `maestro doctor must exit 0 (stderr: ${text.stderr})`);
    assert.ok(/outdated/i.test(text.stdout), `doctor must show the setup is outdated: ${text.stdout}`);
    assert.ok(text.stdout.includes(RELEASE_DOC), `doctor must name the missing ${RELEASE_DOC}: ${text.stdout}`);
    assert.ok(text.stdout.includes('/maestro-setup'), `doctor must point at /maestro-setup: ${text.stdout}`);

    const json = runCli(['doctor', '--json'], { cwd, env });
    assert.strictEqual(json.status, 0, `maestro doctor --json must exit 0 (stderr: ${json.stderr})`);
    const payload = jsonOf(json, 'maestro doctor --json');
    const fields = setupFields(payload);
    assert.strictEqual(fields.setup_state, 'outdated', `doctor JSON setup_state must be "outdated": ${JSON.stringify(fields.setup_state)}`);
    assert.strictEqual(fields.outdated, true, `doctor JSON outdated must be true: ${JSON.stringify(fields.outdated)}`);
    assert.ok(
      Array.isArray(fields.missing_docs) && fields.missing_docs.includes(RELEASE_DOC),
      `doctor JSON missing_docs must include ${RELEASE_DOC}: ${JSON.stringify(fields.missing_docs)}`,
    );
    assert.ok(
      typeof fields.update_hint === 'string' && fields.update_hint.includes('maestro-setup'),
      `doctor JSON update_hint must name maestro-setup: ${JSON.stringify(fields.update_hint)}`,
    );
    assert.ok(json.stdout.includes('/maestro-setup'), `doctor --json must point at /maestro-setup: ${json.stdout}`);
  });
});

test('SessionStart through hooks/core/maestro-hook.js shows the outdated setup, the missing 09 document and /maestro-setup', () => {
  withHome((home, env) => {
    const cwd = mkProject();
    initProject(cwd, env);
    initWithDocs(cwd, env);
    makeOutdated(cwd);

    const payload = {
      hook_event_name: 'SessionStart',
      session_id: 'p17-setup-versioning-session',
      cwd,
      source: 'startup',
    };
    const hook = spawnSync(
      process.execPath,
      [HOOK_ENTRY, '--host', 'claude-code', '--event', 'session_start'],
      { cwd, env, input: JSON.stringify(payload), encoding: 'utf8' },
    );
    assert.ok(!hook.error, `SessionStart hook spawn failed: ${hook.error && hook.error.message}`);
    assert.strictEqual(hook.status, 0, `SessionStart must exit 0 (stderr: ${hook.stderr})`);
    assert.ok(/outdated/i.test(hook.stdout), `SessionStart context must show the setup is outdated: ${hook.stdout}`);
    assert.ok(
      hook.stdout.includes(RELEASE_DOC),
      `SessionStart context must name the missing ${RELEASE_DOC}: ${hook.stdout}`,
    );
    assert.ok(hook.stdout.includes('/maestro-setup'), `SessionStart context must point at /maestro-setup: ${hook.stdout}`);
  });
});

// ---------------------------------------------------------------------------
// No upgrade: the subcommand is refused and never listed
// ---------------------------------------------------------------------------

test('maestro setup upgrade is refused as an unknown subcommand and setup --help does not list it', () => {
  withHome((home, env) => {
    const cwd = mkProject();

    const res = setupCli(cwd, env, ['upgrade']);
    assert.strictEqual(res.status, 2, `setup upgrade must exit 2 (stdout: ${res.stdout} stderr: ${res.stderr})`);
    assert.ok(/unknown subcommand/i.test(res.stderr), `setup upgrade must be an unknown subcommand: ${res.stderr}`);
    assert.ok(res.stderr.includes('upgrade'), `stderr must name upgrade: ${res.stderr}`);

    const help = setupCli(cwd, env, ['--help']);
    assert.strictEqual(help.status, 0, `setup --help must exit 0 (stderr: ${help.stderr})`);
    assert.ok(!/upgrade/i.test(help.stdout), `setup --help must not list upgrade: ${help.stdout}`);
  });
});
