'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const fx = require('./fixtures/learning.js');
const lessons = require('./fixtures/learning-lessons.js');
const paths = require('../lib/core/paths.js');
const store = require('../lib/core/learning-store.js');
const tui = require('../lib/monitor/tui.js');
const monitor = require('../lib/commands/monitor.js');

function fingerprint(dir) {
  const entries = {};
  function walk(current, relative) {
    if (!fs.existsSync(current)) return;
    for (const item of fs.readdirSync(current, { withFileTypes: true })) {
      const name = path.join(relative, item.name);
      const file = path.join(current, item.name);
      if (item.isDirectory()) walk(file, name);
      else if (item.isFile()) entries[name] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      else entries[name] = 'not-a-file';
    }
  }
  walk(dir, '');
  return entries;
}

function appendLesson(home, root, index) {
  const handle = store.open({ scope: 'project', projectRoot: root, home });
  try {
    return handle.appendBatch([lessons.record({
      title: `Retry a busy rename in fixture ${index}`,
      evidence: [lessons.digest(`terminal-wiring:${index}`)],
    })]).ids[0];
  } finally {
    handle.close();
  }
}

test('interactive command reads learning on every refresh; plain modes remain legacy', (t) => {
  const sb = fx.sandbox('terminal-wiring');
  const savedHome = process.env.MAESTRO_HOME;
  const streams = [process.stdin, process.stdout];
  const ttyDescriptors = streams.map((stream) => Object.getOwnPropertyDescriptor(stream, 'isTTY'));
  try {
    process.env.MAESTRO_HOME = sb.home;
    const root = sb.project('project');
    const init = sb.run(['init'], { cwd: root });
    assert.equal(init.status, 0, init.stderr);
    const dirs = [path.join(root, '.maestro', 'learning'), path.join(sb.home, 'learning')];
    const state = () => dirs.map(fingerprint);
    const first = appendLesson(sb.home, root, 1);
    const before = state();
    t.mock.method(paths, 'projectRoot', () => root);
    let read;
    t.mock.method(tui, 'startMonitor', (options) => { read = options.read; });
    for (const stream of streams) Object.defineProperty(stream, 'isTTY', { configurable: true, value: true });
    assert.equal(monitor.run({ rest: [] }), 0);
    assert.equal(typeof read, 'function');
    const initial = read();
    assert.equal(initial.version, 'maestro-monitor.v2');
    assert.ok(initial.learning.project.recent.some((entry) => entry.id === first));
    assert.deepEqual(state(), before);

    const second = appendLesson(sb.home, root, 2);
    const afterAppend = state();
    const refreshed = read();
    assert.equal(refreshed.version, 'maestro-monitor.v2');
    assert.ok(refreshed.learning.project.recent.some((entry) => entry.id === second));
    assert.deepEqual(state(), afterAppend);

    const json = sb.run(['monitor', '--json'], { cwd: root });
    assert.equal(json.status, 0, json.stderr);
    const legacy = JSON.parse(json.stdout);
    assert.equal(legacy.version, 'maestro-monitor.v1');
    assert.equal(legacy.root, '.');
    assert.ok(!Object.hasOwn(legacy, 'learning'));
    const once = sb.run(['monitor', '--once'], { cwd: root });
    const piped = sb.run(['monitor'], { cwd: root });
    assert.equal(once.status, 0, once.stderr);
    assert.equal(piped.status, 0, piped.stderr);
    assert.match(once.stdout, /MAESTRO monitor/);
    assert.equal(piped.stdout, once.stdout);
    assert.deepEqual(state(), afterAppend);
  } finally {
    streams.forEach((stream, i) => {
      if (ttyDescriptors[i]) Object.defineProperty(stream, 'isTTY', ttyDescriptors[i]);
      else delete stream.isTTY;
    });
    if (savedHome === undefined) delete process.env.MAESTRO_HOME;
    else process.env.MAESTRO_HOME = savedHome;
    sb.cleanup();
  }
});
