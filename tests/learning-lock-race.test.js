'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { sandbox, REPO_ROOT } = require('./fixtures/learning.js');
const store = require('../lib/core/learning-store.js');
const { record } = require('./fixtures/learning-lessons.js');

// Child scripts use the real lock and store, with only sandbox paths passed in.
const prelude = `
  const fs = require('node:fs');
  const path = require('node:path');
  const [repo, home, ...args] = process.argv.slice(1);
  const lock = require(path.join(repo, 'lib/core/lock.js'));
  const store = require(path.join(repo, 'lib/core/learning-store.js'));
  const { record } = require(path.join(repo, 'tests/fixtures/learning-lessons.js'));
  const handle = store.open({ scope: 'global', home });
`;

function child(sb, script, ...args) {
  const proc = spawn(process.execPath, ['-e', prelude + script, REPO_ROOT, sb.home, ...args], {
    env: sb.env(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  proc.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  proc.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const done = new Promise((resolve, reject) => {
    proc.on('error', reject);
    proc.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  return { proc, done };
}

async function waitForFile(file) {
  const deadline = Date.now() + 8000;
  while (!fs.existsSync(file)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${file}`);
    await delay(20);
  }
}

const writer = `
  try {
    const result = handle.append(record({ title: 'Concurrent lesson ' + args[0] }));
    console.log(JSON.stringify({ result }));
  } catch (err) {
    console.log(JSON.stringify({ code: err.code, gate: err.gate, message: err.message }));
  }
`;

function resultOf(result) {
  assert.equal(result.code, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('dead holder and interrupted offline recovery fail closed for concurrent writers', { timeout: 30000 }, async () => {
  const sb = sandbox('lock-dead');
  const children = [];
  try {
    const handle = store.open({ scope: 'global', home: sb.home });
    handle.append(record());
    const file = path.join(handle.dir, '.lock');
    const head = path.join(handle.dir, 'head.json');
    const before = fs.readFileSync(head);
    const crash = child(sb, `lock.withFileLock(path.join(handle.dir, '.lock'), () => process.exit(42));`);
    children.push(crash);
    assert.equal((await crash.done).code, 42);
    const abandoned = fs.readFileSync(file, 'utf8');
    assert.match(abandoned, /^\d+ [0-9a-f-]+$/);

    // An owner process stops before its offline unlink. No recovery side file
    // or partial deletion can grant a writer permission to enter.
    const interrupted = child(sb, `fs.readFileSync(path.join(handle.dir, '.lock')); process.exit(43);`);
    children.push(interrupted);
    assert.equal((await interrupted.done).code, 43);
    const waiters = ['one', 'two'].map((id) => child(sb, writer, id));
    children.push(...waiters);
    const refused = (await Promise.all(waiters.map((p) => p.done))).map(resultOf);
    for (const result of refused) {
      assert.equal(result.gate, 'LOCK_TIMEOUT');
      assert.match(result.message, /offline recovery/);
    }
    assert.equal(fs.readFileSync(file, 'utf8'), abandoned);
    assert.deepEqual(fs.readFileSync(head), before);
    assert.equal(handle.count(), 1);

    // All store users have exited. The owner removes only the abandoned lock.
    const owner = child(sb, `fs.unlinkSync(path.join(handle.dir, '.lock')); process.exit(44);`);
    children.push(owner);
    assert.equal((await owner.done).code, 44);
    // Interruption after unlink is safe too: no recovery lock remains to steal.
    const resumed = ['three', 'four'].map((id) => child(sb, writer, id));
    children.push(...resumed);
    const written = (await Promise.all(resumed.map((p) => p.done))).map(resultOf);
    assert.ok(written.every((r) => r.result && !r.code));
    assert.equal(handle.count(), 3);
    assert.equal(handle.verify().ok, true);
    assert.equal(fs.existsSync(file), false);
    handle.close();
  } finally {
    for (const { proc } of children) if (proc.exitCode === null && proc.signalCode === null) proc.kill();
    await Promise.allSettled(children.map((p) => p.done));
    sb.cleanup();
  }
});

test('live holder retains its lock while concurrent writers wait and then proceed', { timeout: 20000 }, async () => {
  const sb = sandbox('lock-live');
  const children = [];
  try {
    const handle = store.open({ scope: 'global', home: sb.home });
    handle.append(record());
    const file = path.join(handle.dir, '.lock');
    const ready = sb.path('ready');
    const proceed = sb.path('proceed');
    const holder = child(sb, `
      lock.withFileLock(path.join(handle.dir, '.lock'), () => {
        fs.writeFileSync(args[0], 'ready');
        const end = Date.now() + 12000;
        const wait = new Int32Array(new SharedArrayBuffer(4));
        while (!fs.existsSync(args[1])) {
          if (Date.now() > end) throw new Error('holder timed out');
          Atomics.wait(wait, 0, 0, 10);
        }
      });
    `, ready, proceed);
    children.push(holder);
    await waitForFile(ready);
    const token = fs.readFileSync(file, 'utf8');
    // Age must never permit a learning waiter to steal a live lock.
    fs.utimesSync(file, new Date(0), new Date(0));
    const waiters = ['one', 'two'].map((id) => child(sb, writer, id));
    children.push(...waiters);
    await delay(300);
    assert.equal(fs.readFileSync(file, 'utf8'), token);
    assert.equal(handle.count(), 1);
    fs.writeFileSync(proceed, 'go');
    assert.equal((await holder.done).code, 0);
    const written = (await Promise.all(waiters.map((p) => p.done))).map(resultOf);
    assert.ok(written.every((r) => r.result && !r.code));
    assert.equal(handle.count(), 3);
    assert.equal(handle.verify().ok, true);
    assert.equal(fs.existsSync(file), false);
    handle.close();
  } finally {
    for (const { proc } of children) if (proc.exitCode === null && proc.signalCode === null) proc.kill();
    await Promise.allSettled(children.map((p) => p.done));
    sb.cleanup();
  }
});
