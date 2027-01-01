'use strict';

// PHASE-01 p01t2 — acceptance tests for PHASE-04 (the 0.10.0 release).
// Written test-first: VERSION and package.json still read 0.9.8 and
// CHANGELOG.md has no 0.10.0 entry, so both tests fail until PHASE-04 bumps
// the release.
//
// Fixed contract under test (PHASE-04 Scope; GOAL.md SC-03):
//
//   VERSION      0.10.0 (one line)
//   package.json version = 0.10.0
//   CHANGELOG.md a `## [0.10.0]` heading whose section describes the release
//                and names the setup version system.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..', '..');
const RELEASE_VERSION = '0.11.0';

function readOrFail(file) {
  assert.ok(fs.existsSync(file), `${path.relative(repoRoot, file)} must exist`);
  return fs.readFileSync(file, 'utf8');
}

test('VERSION and package.json are 0.11.0', () => {
  const version = readOrFail(path.join(repoRoot, 'VERSION'));
  assert.strictEqual(version.trim(), RELEASE_VERSION, 'VERSION must be 0.11.0');

  let pkg;
  try {
    pkg = JSON.parse(readOrFail(path.join(repoRoot, 'package.json')));
  } catch (err) {
    assert.fail(`package.json must be valid JSON (${err.message})`);
  }
  assert.strictEqual(pkg.version, RELEASE_VERSION, `package.json version must be 0.11.0: ${JSON.stringify(pkg.version)}`);
});

test('CHANGELOG.md carries a ## [0.11.0] section', () => {
  const text = readOrFail(path.join(repoRoot, 'CHANGELOG.md'));
  const heading = /^##\s+\[0\.11\.0\][^\n]*$/m.exec(text);
  assert.ok(heading, 'CHANGELOG.md must carry a "## [0.11.0]" heading');
});

test('CHANGELOG.md carries a ## [0.10.5] section', () => {
  const text = readOrFail(path.join(repoRoot, 'CHANGELOG.md'));
  const heading = /^##\s+\[0\.10\.5\][^\n]*$/m.exec(text);
  assert.ok(heading, 'CHANGELOG.md must carry a "## [0.10.5]" heading');
});

test('CHANGELOG.md carries a ## [0.10.1] section', () => {
  const text = readOrFail(path.join(repoRoot, 'CHANGELOG.md'));
  const heading = /^##\s+\[0\.10\.1\][^\n]*$/m.exec(text);
  assert.ok(heading, 'CHANGELOG.md must carry a "## [0.10.1]" heading');
});

test('CHANGELOG.md carries a ## [0.10.0] section that describes the setup version system', () => {
  const text = readOrFail(path.join(repoRoot, 'CHANGELOG.md'));
  const heading = /^##\s+\[0\.10\.0\][^\n]*$/m.exec(text);
  assert.ok(heading, 'CHANGELOG.md must carry a "## [0.10.0]" heading');

  const rest = text.slice(heading.index + heading[0].length);
  const next = /^##\s+\[/m.exec(rest);
  const section = next ? rest.slice(0, next.index) : rest;

  assert.ok(/setup/i.test(section), `the [0.10.0] section must mention the setup system: ${section}`);
  assert.ok(
    /SETUP-VERSION|setup\s+version/i.test(section),
    `the [0.10.0] section must mention the setup version system: ${section}`,
  );
});
