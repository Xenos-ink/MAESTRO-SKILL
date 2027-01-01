'use strict';

// Phase 01 / p01t2 — the red lifecycle suite for PHASE-02
// (tests/learning-lifecycle.test.js; SC-01, SC-07, SC-09).
//
// PHASE-02 keeps both learning stores out of every mission, installation and
// session operation. This suite asserts that with OPAQUE SENTINELS ONLY: it
// never requires a lib/core/learning-*.js module and never calls a learning
// API, so a failure can only come from missing lifecycle behavior.
//
// The two stores under test (GOAL 1.1 / 1.2, PLAN §1):
//   project  <projectRoot>/.maestro/learning/
//   global   <MAESTRO_HOME>/learning/
// plus project-local proposal sentinels under
// <projectRoot>/.maestro/learning/proposals/ (one pending, one deferred),
// which must stay project-local and pending across every operation.
//
// Isolation: every path lives in one tests/fixtures/learning.js sandbox
// (temporary root, temporary MAESTRO_HOME, temporary user home, isolated git
// and npm environment). The real home, the real installation and this
// repository are never written; the CLI runs as a real child process.
//
// Expected red causes on the current tree (recorded in the p01t2 report):
//   * lib/core/paths.js EXCLUDED_DIRS has no `learning`, so `maestro init`
//     never excludes the project store from Git (tests 1 and 2);
//   * lib/core/shelf.js moveOut moves every .maestro entry that is neither
//     shelves/ nor a PROJECT_DIRS entry, so shelve carries the project store
//     into the shelf and resume can put an old store back over the live one
//     (tests 4, 5, 6, 7);
//   * lib/core/archive.js restoreLatest accepts any verified archive whose
//     sha256 is recorded, so a hostile archive carrying learning payload in
//     restorable fields is returned and written to session memory (test 8);
//   * lib/commands/uninstall.js printPlan names MAESTRO_HOME and the project
//     data but never the learning stores (test 9).
// Test 3 already holds today and must keep holding.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const fx = require('./fixtures/learning.js');

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

// A sandbox per test, cleaned up even when the body throws.
function withSandbox(label, fn) {
  const sb = fx.sandbox(label);
  try {
    return fn(sb);
  } finally {
    try {
      sb.cleanup();
    } catch {
      // Left for the exit hook; never deleted blindly.
    }
  }
}

// git in a sandbox directory, with the fixture's isolated git environment.
function git(sb, dir, args) {
  return spawnSync('git', args, { cwd: dir, env: sb.env(), encoding: 'utf8' });
}

// The real CLI, which must succeed.
function ok(sb, args, opts = {}) {
  const res = sb.run(args, opts);
  assert.strictEqual(res.status, 0, `maestro ${args.join(' ')}: ${res.stdout}${res.stderr}`);
  return res;
}

// A path is "named" by a text in either separator style.
const mentions = (text, p) => String(text).includes(p) || String(text).includes(p.split(path.sep).join('/'));

// The opaque sentinels: both stores plus the project-local proposals.
function seedStores(sb, proj) {
  const project = path.join(proj, '.maestro', 'learning');
  const global = path.join(sb.home, 'learning');
  const files = {
    [path.join(project, 'sentinel.txt')]: 'project-learning-sentinel\n',
    [path.join(project, 'proposals', 'pending-1.json')]: '{"state":"pending","sentinel":"pending-1"}\n',
    [path.join(project, 'proposals', 'deferred-1.json')]: '{"state":"deferred","sentinel":"deferred-1"}\n',
    [path.join(global, 'sentinel.txt')]: 'global-learning-sentinel\n',
  };
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return { project, global, files };
}

// Every file under the given directories as "<dir>::<rel>" -> sha256, so a
// test can prove that a store neither moved nor changed.
function fingerprint(dirs) {
  const out = {};
  for (const dir of dirs) {
    const walk = (current, rel) => {
      let entries;
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        const child = rel ? `${rel}/${ent.name}` : ent.name;
        const abs = path.join(current, ent.name);
        if (ent.isDirectory()) walk(abs, child);
        else if (ent.isFile()) out[`${dir}::${child}`] = sha256(fs.readFileSync(abs));
        else out[`${dir}::${child}`] = 'not-a-plain-file';
      }
    };
    walk(dir, '');
  }
  return out;
}

const storeFingerprint = (stores) => fingerprint([stores.project, stores.global]);

// Every plain file under dir as {<rel with forward slashes>: sha256} — the
// shape lib/core/shelf.js records in a manifest.
function fileHashes(dir) {
  const out = {};
  const walk = (rel) => {
    for (const ent of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${ent.name}` : ent.name;
      const abs = path.join(dir, child);
      if (ent.isDirectory()) walk(child);
      else if (ent.isFile()) out[child] = sha256(fs.readFileSync(abs));
      else throw new Error(`${child} is not a plain file`);
    }
  };
  walk('');
  return out;
}

// A shelf that is internally consistent again after a test added an entry to
// it: an OLD or MALICIOUS shelf, not a torn one. lib/core/shelf.js verifies a
// shelf against its own manifest only, so a recomputed manifest is the
// strongest form of this fixture.
function resealShelf(proj, name) {
  const dir = path.join(proj, '.maestro', 'shelves', name);
  const manifestPath = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.files = fileHashes(path.join(dir, 'mission'));
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return path.join(dir, 'mission');
}

// Writes an entry into a shelf's mission/ and reseals the manifest.
function injectIntoShelf(proj, name, entry, files) {
  const mission = path.join(proj, '.maestro', 'shelves', name, 'mission');
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(mission, entry, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  resealShelf(proj, name);
  return path.join(mission, entry);
}

test('1. init excludes the project learning store from Git in a new project', () => {
  withSandbox('lifecycle-git', (sb) => {
    const proj = sb.project('p1');
    ok(sb, ['init'], { cwd: proj });
    const stores = seedStores(sb, proj);

    const ignored = git(sb, proj, ['check-ignore', '-v', '.maestro/learning/sentinel.txt']);
    assert.strictEqual(ignored.status, 0, `git must ignore the project store: ${ignored.stdout}${ignored.stderr}`);
    assert.match(ignored.stdout, /\.maestro\/learning\//, 'the ignore rule names the store');

    const status = git(sb, proj, ['status', '--porcelain', '--untracked-files=all']);
    assert.strictEqual(status.status, 0, `${status.stderr}`);
    assert.ok(
      !/\.maestro[\\/]learning/.test(status.stdout),
      `git must not offer the project store for staging: ${status.stdout}`,
    );
    // The global store lives outside the repository and is never staged.
    assert.ok(!mentions(status.stdout, stores.global), 'the global store is outside the project');
  });
});

test('2. an already initialized project gets the learning exclusion when init runs again', () => {
  withSandbox('lifecycle-reinit', (sb) => {
    const proj = sb.project('p1');
    ok(sb, ['init'], { cwd: proj });
    const exclude = path.join(proj, '.git', 'info', 'exclude');
    // The current init writes the learning rule; simulate a project created by
    // the prior release by dropping exactly that line from this sandbox's own
    // exclude file after proving the target is contained in the sandbox.
    const sandboxExclude = fx.assertContained(sb.root, exclude);
    const current = fs.readFileSync(sandboxExclude, 'utf8');
    const legacy = current.replace(/^\.maestro\/learning\/\r?\n?/m, '');
    if (legacy !== current) fs.writeFileSync(sandboxExclude, legacy);
    assert.ok(!/^\.maestro\/learning\/$/m.test(fs.readFileSync(exclude, 'utf8')), 'the first init predates learning');

    // An old project that already holds learning data.
    seedStores(sb, proj);
    ok(sb, ['init'], { cwd: proj });

    assert.match(
      fs.readFileSync(exclude, 'utf8'),
      /^\.maestro\/learning\/$/m,
      'reinit adds the learning exclusion to .git/info/exclude',
    );
    const ignored = git(sb, proj, ['check-ignore', '-v', '.maestro/learning/sentinel.txt']);
    assert.strictEqual(ignored.status, 0, `git must ignore the store after reinit: ${ignored.stdout}${ignored.stderr}`);
  });
});

test('3. a learning file that git already tracks is never silently untracked', () => {
  withSandbox('lifecycle-tracked', (sb) => {
    const proj = sb.project('p1');
    ok(sb, ['init'], { cwd: proj });
    const stores = seedStores(sb, proj);
    const tracked = path.join(stores.project, 'tracked.txt');
    fs.writeFileSync(tracked, 'tracked-by-the-owner\n');
    const added = git(sb, proj, ['add', '-f', '.maestro/learning/tracked.txt']);
    assert.strictEqual(added.status, 0, `${added.stderr}`);
    const before = git(sb, proj, ['ls-files', '--', '.maestro/learning']).stdout;

    ok(sb, ['init'], { cwd: proj });

    const after = git(sb, proj, ['ls-files', '--', '.maestro/learning']).stdout;
    assert.strictEqual(after, before, 'the git index is never rewritten to hide a tracked learning path');
  });
});

test('4. shelve leaves both stores and the project-local proposals in place', () => {
  withSandbox('lifecycle-shelve', (sb) => {
    const proj = sb.project('p1');
    ok(sb, ['init'], { cwd: proj });
    const stores = seedStores(sb, proj);
    const before = storeFingerprint(stores);

    ok(sb, ['mission', 'shelve', 'A', '--by', 'owner', '--note', 'switching to another job'], { cwd: proj });

    assert.deepStrictEqual(storeFingerprint(stores), before, 'neither store moved nor changed');
    assert.ok(fs.existsSync(path.join(stores.project, 'sentinel.txt')), 'the project store is still in place');
    assert.ok(fs.existsSync(path.join(stores.project, 'proposals', 'pending-1.json')), 'the pending proposal is still project-local');
    assert.ok(fs.existsSync(path.join(stores.project, 'proposals', 'deferred-1.json')), 'the deferred proposal is still project-local');
    const shelves = path.join(proj, '.maestro', 'shelves');
    const shelved = fs.existsSync(shelves) ? fingerprint([shelves]) : {};
    for (const key of Object.keys(shelved)) {
      assert.ok(!/learning/i.test(key), `no learning payload may enter a shelf: ${key}`);
    }
  });
});

test('5. resume brings a shelved mission back without touching either store', () => {
  withSandbox('lifecycle-resume', (sb) => {
    const proj = sb.project('p1');
    ok(sb, ['init'], { cwd: proj });
    // Mission A is shelved before any learning exists, so the shelf is clean.
    ok(sb, ['mission', 'shelve', 'A', '--by', 'owner', '--note', 'switching to another job'], { cwd: proj });

    // Lessons learned while working on the fresh mission.
    const stores = seedStores(sb, proj);
    const before = storeFingerprint(stores);

    const res = ok(sb, ['mission', 'resume', 'A', '--by', 'owner', '--note', 'back to the first job'], { cwd: proj });
    assert.ok(!/learning/i.test(res.stdout), `resume reports no learning move: ${res.stdout}`);

    assert.deepStrictEqual(storeFingerprint(stores), before, 'the stores of the fresh mission survive the resume');
    assert.ok(!fs.existsSync(path.join(proj, '.maestro', 'shelves', 'A')), 'the shelf came back and is gone');
  });
});

test('6. a shelf that carries a learning entry is refused, kept for recovery, and nothing is lost', () => {
  withSandbox('lifecycle-hostile-shelf', (sb) => {
    const proj = sb.project('p1');
    ok(sb, ['init'], { cwd: proj });
    ok(sb, ['mission', 'shelve', 'A', '--by', 'owner', '--note', 'switching to another job'], { cwd: proj });

    // An old or malicious shelf: a learning entry with a manifest that matches
    // its own content.
    const shelved = injectIntoShelf(proj, 'A', 'learning', {
      'sentinel.txt': 'learning-from-an-old-shelf\n',
      'proposals/pending-1.json': '{"state":"pending","sentinel":"from-the-shelf"}\n',
    });
    const stores = seedStores(sb, proj);
    const before = storeFingerprint(stores);

    const res = sb.run(['mission', 'resume', 'A', '--by', 'owner', '--note', 'back to the first job'], { cwd: proj });
    assert.strictEqual(res.status, 3, `a shelf carrying learning must be refused: ${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /learning/i, 'the refusal names the learning entry');

    assert.deepStrictEqual(storeFingerprint(stores), before, 'the live stores are untouched');
    assert.ok(fs.existsSync(path.join(shelved, 'sentinel.txt')), 'the shelf keeps its learning entry for deliberate recovery');
    assert.ok(fs.existsSync(path.join(proj, '.maestro', 'shelves', 'A', 'manifest.json')), 'the shelf itself is preserved');
    assert.ok(fs.existsSync(path.join(proj, '.maestro', 'project', 'state.json')), 'the outgoing mission is back in place');
  });
});

test('7. a shelf entry that case-aliases or links to the learning store is refused', () => {
  withSandbox('lifecycle-alias', (sb) => {
    const proj = sb.project('p1');
    ok(sb, ['init'], { cwd: proj });
    ok(sb, ['mission', 'shelve', 'A', '--by', 'owner', '--note', 'switching to another job'], { cwd: proj });
    const stores = seedStores(sb, proj);
    const before = storeFingerprint(stores);

    // A case alias of the store name (Windows folds case; the classification
    // must be canonical on every platform).
    injectIntoShelf(proj, 'A', 'Learning', { 'sentinel.txt': 'aliased-learning\n' });
    const alias = sb.run(['mission', 'resume', 'A', '--by', 'owner', '--note', 'back to the first job'], { cwd: proj });
    assert.strictEqual(alias.status, 3, `a case-aliased learning entry must be refused: ${alias.stdout}${alias.stderr}`);
    assert.deepStrictEqual(storeFingerprint(stores), before, 'the live stores are untouched by the alias');

    // A link named like the store, pointing at the live store.
    fs.rmSync(path.join(proj, '.maestro', 'shelves', 'A', 'mission', 'Learning'), { recursive: true, force: true });
    const link = path.join(proj, '.maestro', 'shelves', 'A', 'mission', 'learning');
    fs.symlinkSync(stores.project, link, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      const linked = sb.run(['mission', 'resume', 'A', '--by', 'owner', '--note', 'back to the first job'], { cwd: proj });
      assert.strictEqual(linked.status, 3, `a linked learning entry must be refused: ${linked.stdout}${linked.stderr}`);
      assert.deepStrictEqual(storeFingerprint(stores), before, 'the live stores are untouched by the link');
      assert.ok(fs.existsSync(link), 'the link stays in the shelf');
    } finally {
      try {
        fs.unlinkSync(link);
      } catch {
        try {
          fs.rmdirSync(link); // a Windows junction
        } catch {
          // already gone
        }
      }
    }
  });
});

test('8. checkpoint/compact archives carry no learning payload; restore never rolls back newer bytes or admits a hostile archive', () => {
  withSandbox('lifecycle-archive', (sb) => {
    const proj = sb.project('p1');
    ok(sb, ['init'], { cwd: proj });
    const stores = seedStores(sb, proj);
    const before = storeFingerprint(stores);
    const tokens = ['project-learning-sentinel', 'global-learning-sentinel', 'pending-1', 'deferred-1'];
    let archiveFile = null;

    for (const reason of ['checkpoint', 'compact']) {
      const res = ok(sb, ['archive', '--reason', reason], { cwd: proj });
      const file = path.join(proj, res.stdout.trim().split(' ')[3]);
      archiveFile = file;
      assert.ok(fs.existsSync(file), `the ${reason} archive exists`);
      const text = fs.readFileSync(file, 'utf8');
      for (const token of tokens) {
        assert.ok(!text.includes(token), `the ${reason} archive holds no learning payload (${token})`);
      }
      assert.deepStrictEqual(storeFingerprint(stores), before, `the ${reason} archive left both stores unchanged`);
    }

    // Newer bytes written after the archives: restoring an old archive must
    // never roll the live stores back or overwrite them.
    const newer = {
      [path.join(stores.project, 'sentinel.txt')]: 'project-learning-sentinel-v2\n',
      [path.join(stores.project, 'proposals', 'pending-1.json')]: '{"state":"pending","sentinel":"pending-1-v2"}\n',
      [path.join(stores.global, 'sentinel.txt')]: 'global-learning-sentinel-v2\n',
    };
    for (const [file, text] of Object.entries(newer)) fs.writeFileSync(file, text);
    const live = storeFingerprint(stores);
    assert.notDeepStrictEqual(live, before, 'the live stores changed after the archive was written');

    ok(sb, ['restore'], { cwd: proj });
    assert.deepStrictEqual(storeFingerprint(stores), live, 'restore never overwrites newer lessons');

    // A hostile archive: valid hashes and an ARCHIVED audit record (as an old
    // or compromised MAESTRO could have written), carrying learning payload in
    // restorable fields and a raw learning-store copy.
    const payload = 'hostile-learning-payload-6b1f';
    const learningPath = '.maestro/learning/sentinel.txt';
    const original = JSON.parse(fs.readFileSync(archiveFile, 'utf8'));
    const items = original.items;
    items['7'] = [...(items['7'] || []), learningPath];
    const notes = Array.isArray((items['8'] || {}).notes) ? items['8'].notes : [];
    items['8'] = {
      ...items['8'],
      notes: [...notes, { ts: new Date().toISOString(), key: 'learning-store', value: `${learningPath} ${payload}` }],
    };
    const itemSha = {};
    for (const key of Object.keys(items)) itemSha[key] = sha256(JSON.stringify(items[key]));
    const body = {
      schema: original.schema,
      kind: original.kind,
      ts: original.ts,
      items,
      item_sha: itemSha,
      learning: { scope: 'project', files: { 'sentinel.txt': payload } },
    };
    const sealed = { ...body, sha256: sha256(JSON.stringify(body)) };
    const hostileFile = path.join(proj, '.maestro', 'archive', 'compact', 'hostile-learning.json');
    fs.writeFileSync(hostileFile, JSON.stringify(sealed));
    fs.appendFileSync(
      path.join(proj, '.maestro', 'audit', 'audit.jsonl'),
      `${JSON.stringify({
        ts: new Date().toISOString(),
        type: 'ARCHIVED',
        kind: sealed.kind,
        path: path.relative(proj, hostileFile).split(path.sep).join('/'),
        sha256: sealed.sha256,
      })}\n`,
    );

    const res = sb.run(['restore', '--from', hostileFile], { cwd: proj, json: true });
    assert.ok(
      res.status === 0 || res.status === 3,
      `a hostile archive is refused or safely excluded, never a crash: ${res.stdout}${res.stderr}`,
    );
    if (res.status === 0) {
      assert.ok(res.json && typeof res.json === 'object', `restore --json prints one document: ${res.stdout}`);
      const restoredItems = JSON.stringify(res.json.items);
      assert.ok(!restoredItems.includes(payload), `the learning payload is not restored: ${restoredItems}`);
      assert.ok(!restoredItems.includes(learningPath), `no learning store reference is restored: ${restoredItems}`);
    } else {
      assert.match(res.stderr, /learning|ARCHIVE_CORRUPT|refus|unsafe|exclud/i, `the refusal names the learning payload: ${res.stderr}`);
    }
    assert.deepStrictEqual(storeFingerprint(stores), live, 'a hostile archive never overwrites either live store');
    const sessionNotes = path.join(proj, '.maestro', 'session', 'default', 'notes.jsonl');
    const sessionText = fs.existsSync(sessionNotes) ? fs.readFileSync(sessionNotes, 'utf8') : '';
    assert.ok(!sessionText.includes(payload), 'the learning payload never reaches session memory');
  });
});

test('9. uninstall discloses both learning stores before anything is deleted', () => {
  withSandbox('lifecycle-uninstall', (sb) => {
    const proj = sb.project('p1');
    ok(sb, ['init'], { cwd: proj });
    const stores = seedStores(sb, proj);
    const skill = sb.fakeSkill({ name: 'install' });
    const before = storeFingerprint(stores);

    for (const flags of [['--dry-run'], ['--dry-run', '--keep-config'], ['--dry-run', '--project-data']]) {
      const res = ok(sb, ['uninstall', ...flags], { cwd: proj, bin: skill.bin });
      const lines = res.stdout.split('\n').filter((line) => /learning/i.test(line));
      const label = `uninstall ${flags.join(' ')}`;
      assert.ok(
        lines.some((line) => mentions(line, stores.global)),
        `${label} must name the global learning store: ${res.stdout}`,
      );
      assert.ok(
        lines.some((line) => mentions(line, stores.project)),
        `${label} must name the project learning store: ${res.stdout}`,
      );
      for (const line of lines) {
        assert.match(
          line,
          /\b(delete|remove|keep|kept|preserv|backup|export)/i,
          `${label} must state what happens to a learning path: ${line}`,
        );
      }
      assert.deepStrictEqual(storeFingerprint(stores), before, `${label} changed nothing`);
      assert.ok(fs.existsSync(skill.dir), `${label} did not delete the skill folder`);
    }
  });
});
