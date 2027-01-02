'use strict';

// The interactions of the interactive monitor that the frozen acceptance
// coverage does not reach: the clicks on the rows, the wheel, the automatic
// refresh that keeps the selection, the pause, the cleanup on a signal and
// on a failure, the width of a wide and combining text and the small
// terminal.
//
// The tests use injected streams and a synthetic read model, so they are
// deterministic and they touch nothing: no project, no home, no agent.

const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');

const cells = require('../lib/monitor/cells.js');
const input = require('../lib/monitor/input.js');
const views = require('../lib/monitor/views.js');
const monitorCommand = require('../lib/commands/monitor.js');
const { startMonitor } = require('../lib/monitor/tui.js');

// --- the injected terminal ----------------------------------------------------

class FakeInput extends EventEmitter {
  constructor({ columns = 100, rows = 30 } = {}) {
    super();
    this.isTTY = true;
    this.isRaw = false;
    this.columns = columns;
    this.rows = rows;
    this.rawMode = null;
    this.rawModeCalls = [];
  }

  setRawMode(mode) {
    this.rawModeCalls.push(mode);
    this.rawMode = mode;
    return this;
  }

  resume() { return this; }
  pause() { return this; }
  setEncoding() { return this; }

  send(data) {
    this.emit('data', Buffer.from(String(data), 'utf8'));
  }
}

class FakeOutput extends EventEmitter {
  constructor({ columns = 100, rows = 30 } = {}) {
    super();
    this.isTTY = true;
    this.columns = columns;
    this.rows = rows;
    this.chunks = [];
  }

  write(chunk) {
    this.chunks.push(typeof chunk === 'string' ? chunk : String(chunk));
    return true;
  }

  get text() { return this.chunks.join(''); }

  resize(columns, rows) {
    this.columns = columns;
    this.rows = rows;
    this.emit('resize');
  }
}

// A small terminal model: enough of ANSI to know what is on the screen.
class Screen {
  constructor(columns, rows) {
    this.cols = columns;
    this.rows = rows;
    this.grid = Array.from({ length: rows }, () => new Array(columns).fill(' '));
    this.r = 0;
    this.c = 0;
  }

  feed(text) {
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\x1b') {
        const seq = readEscape(text, i);
        i = seq.next;
        this.apply(seq);
        continue;
      }
      i += 1;
      if (ch === '\n') { this.r = Math.min(this.rows - 1, this.r + 1); this.c = 0; continue; }
      if (ch === '\r') { this.c = 0; continue; }
      if (ch < ' ') continue;
      if (this.r < 0 || this.r >= this.rows || this.c < 0 || this.c >= this.cols) continue;
      this.grid[this.r][this.c] = ch;
      this.c += 1;
    }
  }

  apply(seq) {
    if (seq.kind !== 'csi') return;
    const body = seq.params.startsWith('?') ? seq.params.slice(1) : seq.params;
    const nums = body.split(';').map((v) => (v === '' ? 0 : Number.parseInt(v, 10) || 0));
    const clampRow = (v) => Math.max(0, Math.min(this.rows - 1, v));
    const clampCol = (v) => Math.max(0, Math.min(this.cols - 1, v));
    if (seq.final === 'H' || seq.final === 'f') {
      this.r = clampRow((nums[0] || 1) - 1);
      this.c = clampCol((nums[1] || 1) - 1);
      return;
    }
    if (seq.final === 'K') {
      for (let c = this.c; c < this.cols; c += 1) this.grid[this.r][c] = ' ';
      return;
    }
    if (seq.final === 'J') {
      for (let c = this.c; c < this.cols; c += 1) this.grid[this.r][c] = ' ';
      for (let r = this.r + 1; r < this.rows; r += 1) this.grid[r] = new Array(this.cols).fill(' ');
    }
  }

  line(index) { return this.grid[index].join('').replace(/\s+$/, ''); }

  text() { return this.grid.map((_, index) => this.line(index)).join('\n'); }
}

function readEscape(text, start) {
  const next = text[start + 1];
  if (next === '[') {
    let j = start + 2;
    let params = '';
    while (j < text.length && !/[A-Za-z`]/.test(text[j])) {
      params += text[j];
      j += 1;
    }
    const final = text[j] || '';
    return { next: j + (final ? 1 : 0), kind: 'csi', params, final };
  }
  if (next === ']') {
    let j = start + 2;
    while (j < text.length && text[j] !== '\x07') j += 1;
    return { next: j + 1, kind: 'osc', params: '', final: '' };
  }
  return { next: start + 2, kind: 'esc', params: next || '', final: '' };
}

// --- the synthetic read model -------------------------------------------------

function agent(id, extra = {}) {
  return {
    id,
    actor: id,
    engine: 'codex',
    taskId: 'task-a',
    phase: '01',
    status: 'running',
    outcome: null,
    model: null,
    host: 'kimi',
    source: '.maestro/session/active-runs.json',
    active: true,
    startedAt: '2026-12-01T00:00:00.000Z',
    lastActionAt: '2026-12-01T00:00:10.000Z',
    endedAt: null,
    elapsedMs: 60000,
    run: '.maestro/evidence/01/task-a/run',
    lastTool: { tool: 'Write', path: 'src/alpha.js' },
    lastStage: null,
    stale: false,
    exit: null,
    ...extra,
  };
}

function snapshot(extra = {}) {
  return {
    version: 'maestro-monitor.v1',
    root: '/tmp/synthetic-project',
    state: 'executing',
    plan: {
      path: '/tmp/synthetic-project/.maestro/project/PLAN.md',
      status: 'frozen',
      revision: null,
      text: '# Plan\n\nthe plan of the synthetic project',
    },
    host: 'kimi',
    delegation: 'cli',
    phases: [{ id: '01', status: 'in_progress', objective: 'Ship the monitor.', file: '.maestro/project/phases/PHASE-01.md' }],
    tasks: [{
      id: 'task-a',
      phase: '01',
      status: 'in_progress',
      implementer: 'kimi',
      objective: 'build the synthetic monitor',
      context: 'a synthetic project',
      scope: ['lib/monitor/'],
      constraints: ['never write into the project'],
      assumptions: ['the fixture is disposable'],
      verification: ['node --test tests/monitor-tui.test.js'],
      completionCriteria: ['the tests pass'],
      expectedOutput: 'a test file',
      brief: { path: '.maestro/evidence/01/task-a/brief.md', text: '# Task task-a\n\nbuild the synthetic monitor' },
      contract: { path: '.maestro/evidence/01/task-a/contract.json' },
      review: null,
      returned: null,
      outOfScope: [],
      evidence: '.maestro/evidence/01/task-a',
      source: '.maestro/project/phases.json',
    }],
    agents: [agent('agent-one'), agent('agent-two', { status: 'finished', active: false, engine: 'kimi' })],
    activity: [
      { ts: '2026-12-01T00:00:10.000Z', actor: 'agent-one', tool: 'Write', paths: ['src/alpha.js'], ok: true, kind: 'recorded-edit', source: '.maestro/audit/changes.jsonl', run: null, stage: null, host: null },
      { ts: '2026-12-01T00:00:05.000Z', actor: 'agent-two', tool: 'Edit', paths: ['src/beta.js'], ok: true, kind: 'recorded-edit', source: '.maestro/audit/changes.jsonl', run: null, stage: null, host: null },
    ],
    files: [
      { path: 'src/alpha.js', actor: 'agent-one', tool: 'Write', ts: '2026-12-01T00:00:10.000Z', ok: true, edits: 1, history: [{ ts: '2026-12-01T00:00:10.000Z', actor: 'agent-one', tool: 'Write', ok: true }] },
      { path: 'src/beta.js', actor: 'agent-two', tool: 'Edit', ts: '2026-12-01T00:00:05.000Z', ok: true, edits: 2, history: [{ ts: '2026-12-01T00:00:05.000Z', actor: 'agent-two', tool: 'Edit', ok: true }] },
    ],
    warnings: [],
    ...extra,
  };
}

// --- the harness --------------------------------------------------------------

const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
};

// Waits until a condition holds, on a short ref'd timer: the monitor's
// refresh timer is unref'd, so a pending promise alone would let the event
// loop empty before that refresh runs.
const waitUntil = async (condition) => {
  for (let i = 0; i < 300 && !condition(); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

function start(options = {}) {
  const columns = options.columns || 100;
  const rows = options.rows || 30;
  const input_ = new FakeInput({ columns, rows });
  input_.isRaw = Boolean(options.raw);
  const output = new FakeOutput({ columns, rows });
  const screen = new Screen(columns, rows);
  let fed = 0;
  const read = options.read || (() => snapshot());
  const stop = startMonitor({
    input: input_,
    output,
    read,
    interval: options.interval === undefined ? 5000 : options.interval,
    mouse: options.mouse === undefined ? true : options.mouse,
    color: options.color,
    exitOnSignal: false,
  });
  const sync = () => {
    const text = output.text;
    screen.feed(text.slice(fed));
    fed = text.length;
  };
  sync();
  return {
    input: input_,
    output,
    screen,
    stop,
    sync,
    text: () => screen.text(),
    resize(cols, rws) {
      const before = output.text.length;
      output.resize(cols, rws);
      screen.cols = cols;
      screen.rows = rws;
      screen.grid = Array.from({ length: rws }, () => new Array(cols).fill(' '));
      screen.r = 0;
      screen.c = 0;
      screen.feed(output.text.slice(before));
      fed = output.text.length;
    },
  };
}

// The row of a label on the screen, and its column.
function findRow(screen, needle) {
  for (let r = 0; r < screen.grid.length; r += 1) {
    const line = screen.line(r);
    if (line.includes(needle)) return { row: r + 1, col: line.indexOf(needle) + 1, line };
  }
  return null;
}

// Every row of a label on the screen, in order.
function findAllRows(screen, needle) {
  const out = [];
  for (let r = 0; r < screen.grid.length; r += 1) {
    const line = screen.line(r);
    if (line.includes(needle)) out.push({ row: r + 1, col: line.indexOf(needle) + 1, line });
  }
  return out;
}

// The row of a label on the screen, at or after a column: the right pane is
// found this way.
function findRowAfter(screen, needle, minCol) {
  for (let r = 0; r < screen.grid.length; r += 1) {
    const line = screen.line(r);
    const at = line.indexOf(needle, minCol);
    if (at >= 0) return { row: r + 1, col: at + 1, line };
  }
  return null;
}

// The row of a label on the screen, before a column: the left pane is found
// this way.
function findRowBefore(screen, needle, maxCol) {
  for (let r = 0; r < screen.grid.length; r += 1) {
    const line = screen.line(r);
    const at = line.indexOf(needle);
    if (at >= 0 && at < maxCol) return { row: r + 1, col: at + 1, line };
  }
  return null;
}

// The column of the divider of the split, or -1.
function dividerColumn(screen) {
  for (let r = 0; r < screen.grid.length; r += 1) {
    const line = screen.line(r);
    const at = line.indexOf('│');
    if (at >= 0) return at;
  }
  return -1;
}

// A click at a cell of the screen.
function click(tui, col, row) {
  tui.input.send(`\x1b[<0;${col};${row}M`);
}

// --- the tests ----------------------------------------------------------------

test('a click on a row of the list selects it', async () => {
  const tui = start();
  // The agents view shows the details of the selected agent.
  tui.input.send('2');
  await settle();
  tui.sync();
  assert.ok(tui.text().includes('AGENT  agent-one'), 'the first agent is selected');

  const row = findRow(tui.screen, 'agent-two');
  assert.ok(row, 'the second agent is on the screen');
  click(tui, row.col, row.row);
  await settle();
  tui.sync();

  const text = tui.text();
  assert.ok(text.includes('AGENT  agent-two'), 'the details of the clicked agent are shown');
  assert.ok(!text.includes('AGENT  agent-one'), 'the details of the other agent are not shown');

  tui.stop();
});

test('a click on an activity row of the overview opens that activity', async () => {
  const tui = start();
  const row = findRow(tui.screen, 'src/beta.js');
  assert.ok(row, 'the activity of the second agent is on the screen');

  click(tui, row.col, row.row);
  await settle();
  tui.sync();

  const text = tui.text();
  assert.ok(text.includes('ACTIVITY'), 'the activity view is open');
  assert.ok(text.includes('src/beta.js'), 'the clicked activity is the selected one');

  tui.stop();
});

test('a click on a tab of the navigation switches the view', async () => {
  const tui = start();
  const tab = findRow(tui.screen, '[Files]');
  assert.ok(tab, 'the files tab is on the screen');

  click(tui, tab.col, tab.row);
  await settle();
  tui.sync();

  assert.ok(tui.text().includes('FILES ('), 'the files view is open');
  tui.stop();
});

test('a click on the footer button pauses and resumes the refresh', async () => {
  const tui = start({ interval: 120 });
  const button = findRow(tui.screen, '[Pause]');
  assert.ok(button, 'the pause button is on the screen');

  click(tui, button.col, button.row);
  await settle();
  tui.sync();
  assert.ok(tui.text().includes('paused'), 'the monitor says that it is paused');
  assert.ok(tui.text().includes('[Resume]'), 'the button offers to resume');

  const chunks = tui.output.chunks.length;
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.strictEqual(tui.output.chunks.length, chunks, 'a paused monitor does not refresh');

  const resume = findRow(tui.screen, '[Resume]');
  click(tui, resume.col, resume.row);
  await settle();
  tui.sync();
  assert.ok(tui.text().includes('refresh'), 'the monitor refreshes again');

  tui.stop();
});

test('the space key pauses and resumes the refresh', async () => {
  const tui = start({ interval: 120 });

  tui.input.send(' ');
  await settle();
  tui.sync();
  assert.ok(tui.text().includes('paused'), 'the monitor says that it is paused');
  assert.ok(tui.text().includes('[Resume]'), 'the button offers to resume');

  const chunks = tui.output.chunks.length;
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.strictEqual(tui.output.chunks.length, chunks, 'a paused monitor does not refresh');

  tui.input.send(' ');
  await settle();
  tui.sync();
  assert.ok(tui.text().includes('refresh'), 'the monitor refreshes again');

  tui.stop();
});

test('the wheel moves the selection of the list', async () => {
  const tui = start();
  tui.input.send('2');
  await settle();
  tui.sync();
  assert.ok(tui.text().includes('AGENT  agent-one'), 'the first agent is selected');

  tui.input.send('\x1b[<65;10;6M'); // the wheel down
  await settle();
  tui.sync();

  assert.ok(tui.text().includes('AGENT  agent-two'), 'the wheel moved the selection');
  tui.stop();
});

test('enter opens the details of the selection and esc goes back', async () => {
  const tui = start();
  const before = tui.text();

  tui.input.send('\r');
  await settle();
  tui.sync();
  const details = tui.text();
  assert.notStrictEqual(details, before, 'the details opened');
  assert.ok(details.includes('TASK INSTRUCTIONS'), 'the details of the agent are shown');

  tui.input.send('\x1b');
  await settle();
  tui.sync();
  assert.ok(tui.text().includes('LIVE AGENTS'), 'the list is back');
  tui.stop();
});

test('an automatic refresh keeps the selection on the same item', async () => {
  // The automatic refresh that adds the agent is awaited on the read itself,
  // so the frame that is checked is the one that refresh drew.
  let addAgent = false;
  let refreshedWithAgent = false;
  const tui = start({
    interval: 60,
    read: () => {
      const agents = [agent('agent-one'), agent('agent-two', { status: 'finished', active: false })];
      if (addAgent) {
        agents.push(agent('agent-three'));
        refreshedWithAgent = true;
      }
      return snapshot({ agents });
    },
  });

  // The second agent is selected.
  tui.input.send('2');
  await settle();
  tui.sync();
  tui.input.send('\x1b[B');
  await settle();
  tui.sync();
  assert.ok(tui.text().includes('AGENT  agent-two'), 'the second agent is selected');

  // The next tick adds an agent: the selection stays on the same one.
  addAgent = true;
  await waitUntil(() => refreshedWithAgent);
  tui.sync();
  assert.ok(tui.text().includes('agent-three'), 'the new agent is on the screen');
  assert.ok(tui.text().includes('AGENT  agent-two'), 'the selection stayed on the same agent');

  tui.stop();
});

test('a read that fails keeps the last picture and shows the error', async () => {
  let fail = false;
  const tui = start({
    read: () => {
      if (fail) throw new Error('the project could not be read');
      return snapshot();
    },
  });

  fail = true;
  tui.input.send('r');
  await settle();
  tui.sync();

  const text = tui.text();
  assert.ok(text.includes('READ ERROR'), 'the failure is on the screen');
  assert.ok(text.includes('agent-one'), 'the last picture is still there');
  tui.stop();
});

test('the terminal is restored when the process is interrupted', async () => {
  const tui = start();
  process.emit('SIGINT');
  await settle();
  tui.sync();

  assert.strictEqual(tui.input.rawMode, false, 'raw mode is restored');
  assert.ok(tui.output.text.includes('\x1b[?1000l'), 'the mouse reporting is disabled');
  assert.ok(tui.output.text.includes('\x1b[?1049l'), 'the alternate screen is left');
  assert.ok(tui.output.text.includes('\x1b[?25h'), 'the cursor is shown again');
  tui.stop();
});

test('the stop function is idempotent', () => {
  const tui = start();
  tui.stop();
  const chunks = tui.output.chunks.length;
  assert.doesNotThrow(() => tui.stop());
  assert.strictEqual(tui.output.chunks.length, chunks, 'a second stop writes nothing');
});

test('the width of a text is measured in cells', () => {
  assert.strictEqual(cells.stringWidth('abc'), 3);
  assert.strictEqual(cells.stringWidth('العربية'), 7, 'Arabic letters are one cell each');
  assert.strictEqual(cells.stringWidth('日本語'), 6, 'a wide glyph takes two cells');
  assert.strictEqual(cells.stringWidth('é'), 1, 'a combining mark takes no cell');
  assert.strictEqual(cells.stringWidth('👍'), 2, 'an emoji takes two cells');
  assert.strictEqual(cells.stringWidth('a\u0301b'), 2, 'a combining mark adds no cell');
});

test('a wide glyph is never cut in half', () => {
  const text = '日本語のテキスト';
  assert.strictEqual(cells.clip(text, 4), '日本', 'the clip stops on a cell boundary');
  assert.strictEqual(cells.clip(text, 5), '日本', 'a wide glyph is not split');
  assert.strictEqual(cells.stringWidth(cells.clip(text, 5)) <= 5, true);
  const cut = cells.clip('a👍b', 2);
  assert.ok(!/[\uD800-\uDBFF]$/.test(cut), 'no half surrogate pair is left');
});

test('a text is wrapped on the word boundaries', () => {
  const lines = cells.wrap('TASK-OBJECTIVE-MARKER freeze the monitor acceptance coverage', 24);
  assert.ok(lines.length > 1, 'the text is wrapped');
  assert.strictEqual(lines[0], 'TASK-OBJECTIVE-MARKER', 'the first word is never split');
  for (const line of lines) assert.ok(cells.stringWidth(line) <= 24, 'every line fits');
});

test('a small terminal still shows the status and the tabs', async () => {
  const tui = start({ columns: 48, rows: 12 });
  const text = tui.text();
  assert.ok(text.includes('MAESTRO MONITOR'), 'the header is there');
  assert.ok(text.includes('Overview'), 'the tabs are there');
  assert.ok(text.includes('agent-one'), 'the list is there');
  for (const line of text.split('\n')) {
    assert.ok(line.length <= 48, `the line fits the terminal (${line.length})`);
  }
  tui.stop();
});

test('the color can be turned off', async () => {
  const tui = start({ color: false });
  assert.ok(!tui.output.text.includes('\x1b[38;5;'), 'no color is written');
  assert.ok(tui.output.text.includes('\x1b[?25l'), 'the cursor is still hidden');
  tui.stop();
});

test('a control character of the data never reaches the terminal', async () => {
  const dirty = snapshot();
  dirty.tasks[0].objective = 'objective \x1b[31mred\x1b[0m \x07 \x1b]0;title\x07 -ended';
  dirty.agents[0].id = 'agent-\u202ereversed\u202c-one';
  const tui = start({ read: () => dirty });

  const written = tui.output.text;
  const payload = written.slice(written.indexOf('\x1b[?25l'));
  // Only the sequences of the renderer itself are allowed.
  const sequences = payload.match(/\x1b\[[0-9;?]*[A-Za-z]/g) || [];
  for (const sequence of sequences) {
    assert.ok(
      /^\x1b\[[0-9;]*[HJK]$/.test(sequence) || /^\x1b\[\?[0-9]+[hl]$/.test(sequence),
      `only the sequences of the renderer are written (${JSON.stringify(sequence)})`,
    );
  }
  assert.ok(!payload.includes('\x07'), 'no bell reaches the terminal');
  tui.stop();
});

test('a malformed mouse report is ignored', async () => {
  const tui = start();
  const before = tui.text();

  tui.input.send('\x1b[<0;999999;999999M');
  tui.input.send('\x1b[<0;12;M');
  await settle();
  tui.sync();

  assert.strictEqual(tui.text(), before, 'the malformed reports changed nothing');
  tui.stop();
});

test('the parser keeps a sequence that arrives in two pieces', () => {
  const events = [];
  const parser = input.createParser((event) => events.push(event));
  parser.push('\x1b[<0;12;3');
  parser.push('\x1b[<0;12;3M');
  assert.strictEqual(events.length, 1, 'one mouse report');
  assert.strictEqual(events[0].type, 'mouse');
  assert.strictEqual(events[0].col, 12);
  assert.strictEqual(events[0].row, 3);
});

test('the parser ignores what it does not know', () => {
  const events = [];
  const parser = input.createParser((event) => events.push(event));
  parser.push('\x1b[999;999;999;999~');
  parser.push('\x1b[?62;c');
  parser.push('hello');
  const keys = events.filter((event) => event.type === 'key').map((event) => event.key);
  assert.deepStrictEqual(keys, ['h', 'e', 'l', 'l', 'o'], 'only the plain keys are read');
});

// --- the rework: the alignment, the navigation and the cleanup ----------------

test('the divider of the split is always on the same column', () => {
  const tui = start({
    read: () => snapshot({
      agents: [
        agent('agent-one-with-a-very-long-identifier-20261221T134310457Z-2368'),
        agent('short'),
        agent('a-middle-length-identifier'),
        agent('another-one-with-a-long-identifier-20261221T101522003Z-1144'),
      ],
    }),
  });

  const columns = new Set();
  tui.screen.grid.forEach((_, index) => {
    const line = tui.screen.line(index);
    const at = line.indexOf('│');
    if (at >= 0) columns.add(at);
  });
  assert.strictEqual(columns.size, 1, `the divider is on one column only (${[...columns].join(', ')})`);
  tui.stop();
});

test('the selected row and the selected tab carry a marker without any color', () => {
  const tui = start({ color: false });

  assert.ok(tui.text().includes('▸[Overview]'), 'the tab that is open carries a marker');
  assert.ok(/^›/m.test(tui.text()), 'the selected row carries a marker');
  assert.ok(!tui.output.text.includes('\x1b[38;5;'), 'no color is written');

  tui.stop();
});

test('the plan is scrolled by the keyboard and by the wheel', async () => {
  const plan = {
    ...snapshot().plan,
    text: Array.from({ length: 80 }, (_, index) => `line ${index + 1} of the plan`).join('\n'),
  };
  const tui = start({ read: () => snapshot({ plan }) });

  tui.input.send('5');
  await settle();
  tui.sync();
  const first = tui.text();
  assert.ok(first.includes('line 1 of the plan'), 'the first line of the plan is on the screen');
  assert.ok(!first.includes('line 80 of the plan'), 'the end of the plan is not on the screen yet');

  // The wheel scrolls the document.
  const before = tui.text();
  tui.input.send('\x1b[<65;10;6M');
  await settle();
  tui.sync();
  assert.notStrictEqual(tui.text(), before, 'the wheel scrolls the document');

  // The end key reaches the last line, and the scroll is bounded to it.
  tui.input.send('\x1b[F');
  await settle();
  tui.sync();
  const last = tui.text();
  assert.ok(last.includes('line 80 of the plan'), 'the last line of the plan is reachable');
  assert.ok(!last.includes('line 1 of the plan'), 'the first line is out of the window');

  tui.input.send('\x1b[B');
  await settle();
  tui.sync();
  assert.strictEqual(tui.text(), last, 'the document does not scroll past its last line');

  // The home key goes back to the first line.
  tui.input.send('\x1b[H');
  await settle();
  tui.sync();
  assert.ok(tui.text().includes('line 1 of the plan'), 'the first line is reachable again');

  tui.stop();
});

test('the help is scrolled to its last line', async () => {
  const tui = start();

  tui.input.send('?');
  await settle();
  tui.sync();
  assert.ok(tui.text().includes('MAESTRO MONITOR'), 'the help is on the screen');

  tui.input.send('\x1b[F');
  await settle();
  tui.sync();
  const last = tui.text();
  assert.ok(last.includes('read-only'), 'the last line of the help is reachable');
  assert.ok(!last.includes('▸ VIEWS'), 'the first section is out of the window');

  tui.stop();
});

test('a click on an agent row of the overview opens the details of that agent', async () => {
  const tui = start();

  const divider = dividerColumn(tui.screen);
  assert.ok(divider >= 0, 'the split has a divider');
  const row = findRowBefore(tui.screen, 'agent-two', divider);
  assert.ok(row, 'the second agent is on the left pane');
  click(tui, row.col, row.row);
  await settle();
  tui.sync();

  const text = tui.text();
  assert.ok(text.includes('AGENT  agent-two'), 'the details of the clicked agent are open');
  assert.ok(text.includes('TASK INSTRUCTIONS'), 'the details of the agent are shown');

  tui.stop();
});

test('a click on a row of a narrow terminal opens the details of that item', async () => {
  const tui = start({ columns: 60, rows: 20 });

  const row = findRow(tui.screen, 'agent-two');
  assert.ok(row, 'the second agent is on the screen');
  click(tui, row.col, row.row);
  await settle();
  tui.sync();

  const text = tui.text();
  assert.ok(text.includes('AGENT  agent-two'), 'the details of the clicked agent are open');
  assert.ok(text.includes('last tool'), 'the details of the agent are shown');

  // The back button of the footer closes the details.
  const back = findRow(tui.screen, '[Back]');
  assert.ok(back, 'the back button is on the screen');
  click(tui, back.col, back.row);
  await settle();
  tui.sync();
  assert.ok(!tui.text().includes('TASK INSTRUCTIONS'), 'the back button closes the details');

  tui.stop();
});

test('a click on a row of the right pane opens that entry', async () => {
  const tui = start();

  const divider = dividerColumn(tui.screen);
  assert.ok(divider >= 0, 'the split has a divider');
  const row = findRowAfter(tui.screen, 'src/beta.js', divider);
  assert.ok(row, 'the activity of the second agent is on the right pane');

  click(tui, row.col, row.row);
  await settle();
  tui.sync();

  const text = tui.text();
  assert.ok(text.includes('ACTIVITY  agent-two'), 'the details of the clicked entry are open');
  assert.ok(text.includes('src/beta.js'), 'the path of the entry is shown');

  tui.stop();
});

test('the wheel over the right pane scrolls that pane', async () => {
  const tui = start();

  tui.input.send('2');
  await settle();
  tui.sync();
  const divider = dividerColumn(tui.screen);
  assert.ok(divider >= 0, 'the split has a divider');
  const before = tui.text();

  tui.input.send(`\x1b[<65;${divider + 5};6M`);
  await settle();
  tui.sync();

  assert.notStrictEqual(tui.text(), before, 'the right pane scrolled');
  tui.stop();
});

test('the selection of the activity stays on the same entry when a new one is put in front', async () => {
  const entry = (ts, actor, path) => ({
    ts,
    actor,
    tool: 'Edit',
    paths: [path],
    ok: true,
    kind: 'recorded-edit',
    source: '.maestro/audit/changes.jsonl',
    run: null,
    stage: null,
    host: null,
  });
  let addEntry = false;
  let refreshedWithEntry = false;
  const tui = start({
    interval: 60,
    read: () => {
      const activity = [
        entry('2026-12-01T00:00:10.000Z', 'agent-one', 'src/alpha.js'),
        entry('2026-12-01T00:00:05.000Z', 'agent-two', 'src/beta.js'),
      ];
      if (addEntry) {
        activity.unshift(entry('2026-12-01T00:00:20.000Z', 'agent-three', 'src/gamma.js'));
        refreshedWithEntry = true;
      }
      return snapshot({ activity });
    },
  });

  tui.input.send('3');
  await settle();
  tui.sync();
  // The reader looks at the second entry: the follow stops.
  tui.input.send('\x1b[B');
  await settle();
  tui.sync();
  assert.ok(tui.text().includes('src/beta.js'), 'the second entry is selected');

  addEntry = true;
  await waitUntil(() => refreshedWithEntry);
  tui.sync();
  const text = tui.text();
  assert.ok(text.includes('src/gamma.js'), 'the new entry is on the screen');
  assert.ok(text.includes('src/beta.js'), 'the selection stayed on the same entry');

  tui.stop();
});

test('a click on an event turns the follow off', async () => {
  const tui = start();

  tui.input.send('3');
  await settle();
  tui.sync();
  assert.ok(tui.text().includes('[Unfollow]'), 'the follow is on');

  const row = findRow(tui.screen, 'src/beta.js');
  assert.ok(row, 'the second entry is on the screen');
  click(tui, row.col, row.row);
  await settle();
  tui.sync();

  assert.ok(tui.text().includes('[Follow]'), 'the follow is off');
  assert.ok(tui.text().includes('(follow off)'), 'the footer says that the follow is off');

  tui.stop();
});

test('a stream that fails is never read as a key and restores the terminal', async () => {
  const tui = start();

  tui.input.emit('error', new Error('boom 2'));
  await settle();
  tui.sync();

  assert.ok(tui.text().includes('▸[Overview]'), 'the error was not read as a key press');
  assert.strictEqual(tui.input.rawMode, false, 'the raw mode is restored');
  assert.ok(tui.output.text.includes('\x1b[?1000l'), 'the mouse reporting is disabled');
  assert.ok(tui.output.text.includes('\x1b[?1049l'), 'the alternate screen is left');
  assert.ok(tui.output.text.includes('\x1b[?25h'), 'the cursor is shown again');

  tui.stop();
});

test('the raw mode the terminal had before the monitor is the one it gets back', () => {
  const tui = start({ raw: true });
  assert.strictEqual(tui.input.rawMode, true, 'the monitor takes the terminal');

  tui.stop();
  assert.strictEqual(tui.input.rawMode, true, 'the mode of the terminal is restored');
});

test('the warnings of the project are on the screen', () => {
  const tui = start({
    read: () => snapshot({ warnings: ['the plan is older than the last transition'] }),
  });

  const text = tui.text();
  assert.ok(text.includes('WARN 1'), 'the number of the warnings is on the screen');
  assert.ok(text.includes('the plan is older'), 'the first warning is on the screen');

  tui.stop();
});

// --- the live flag, the real record shapes and the duplicate rows ------------

const activityEntry = (extra = {}) => ({
  ts: null,
  actor: 'agent-one',
  tool: 'Write',
  paths: ['src/entry.js'],
  ok: null,
  kind: 'intended-use',
  live: false,
  source: '.maestro/session/monitor-events.jsonl',
  run: null,
  stage: null,
  host: null,
  ...extra,
});

test('a historical undated intent is labelled history and a live intent is labelled live', () => {
  const snap = snapshot({
    activity: [
      activityEntry({ actor: 'old-agent', paths: ['src/old.js'] }),
      { ts: '2026-12-01T00:00:10.000Z', actor: 'edit-agent', tool: 'Edit', paths: ['src/recent.js'], ok: true, kind: 'recorded-edit', live: false, source: '.maestro/audit/changes.jsonl', run: null, stage: null, host: null },
      activityEntry({ actor: 'live-agent', paths: ['src/live.js'], live: true }),
    ],
  });

  const pane = views.buildListPane('activity', snap, { selection: {} }, 100, {
    liveFirst: true,
    stateKey: 'overviewActivity',
  });
  assert.deepStrictEqual(
    pane.items.map((item) => item.value.actor),
    ['live-agent', 'edit-agent', 'old-agent'],
    'the active tool comes first, the recent edit next and the historical intent last',
  );
  const lines = pane.rows.map((item) => item.spans.map((span) => span.text).join(''));
  const lineOf = (actor) => lines.find((line) => line.includes(actor));
  assert.ok(lineOf('live-agent').includes('live'), 'the active intent is shown as live');
  assert.ok(lineOf('old-agent').includes('history'), 'the old intent is shown as history');
});

test('duplicate events get distinct ids and a click opens the clicked row', async () => {
  const duplicates = [
    activityEntry({
      ts: '2026-12-01T00:00:10.000Z',
      kind: 'native-event',
      stage: 'start',
      host: 'one-host',
      paths: ['src/dup.js'],
    }),
    activityEntry({
      ts: '2026-12-01T00:00:10.000Z',
      kind: 'native-event',
      stage: 'finish',
      host: 'two-host',
      paths: ['src/dup.js'],
    }),
  ];
  const snap = snapshot({ activity: duplicates });
  const ids = views.itemsFor('activity', snap).map((item) => item.id);
  assert.strictEqual(ids.length, 2);
  assert.notStrictEqual(ids[0], ids[1], 'the duplicate events have distinct identities');

  const tui = start({ columns: 60, rows: 22, read: () => snap });
  tui.input.send('3');
  await settle();
  tui.sync();
  const rows = findAllRows(tui.screen, 'src/dup.js');
  assert.ok(rows.length >= 2, 'both duplicate rows are on the screen');

  click(tui, rows[1].col, rows[1].row);
  await settle();
  tui.sync();
  const text = tui.text();
  assert.ok(text.includes('ACTIVITY'), 'the details of the clicked duplicate are open');
  assert.ok(text.includes('two-host'), 'the clicked duplicate is the one that was opened');
  assert.ok(!text.includes('one-host'), 'the other duplicate was not opened');
  tui.stop();
});

test('the selection of a duplicate event stays on the same row across a refresh', async () => {
  let addEntry = false;
  let refreshedWithEntry = false;
  const tui = start({
    interval: 60,
    read: () => {
      const activity = [
        activityEntry({
          ts: '2026-12-01T00:00:10.000Z',
          kind: 'native-event',
          stage: 'start',
          host: 'one-host',
          paths: ['src/dup.js'],
        }),
        activityEntry({
          ts: '2026-12-01T00:00:10.000Z',
          kind: 'native-event',
          stage: 'finish',
          host: 'two-host',
          paths: ['src/dup.js'],
        }),
      ];
      if (addEntry) {
        activity.unshift({
          ts: '2026-12-01T00:00:20.000Z',
          actor: 'new-agent',
          tool: 'Edit',
          paths: ['src/new.js'],
          ok: true,
          kind: 'recorded-edit',
          live: false,
          source: '.maestro/audit/changes.jsonl',
          run: null,
          stage: null,
          host: null,
        });
        refreshedWithEntry = true;
      }
      return snapshot({ activity });
    },
  });

  tui.input.send('3');
  await settle();
  tui.sync();
  tui.input.send('\x1b[B');
  await settle();
  tui.sync();
  assert.ok(tui.text().includes('two-host'), 'the second duplicate is selected');

  addEntry = true;
  await waitUntil(() => refreshedWithEntry);
  tui.sync();
  const text = tui.text();
  assert.ok(text.includes('src/new.js'), 'the new entry is on the screen');
  assert.ok(text.includes('two-host'), 'the selection stayed on the same duplicate');
  tui.stop();
});

test('the task detail shows review paths, outcome, reviewer and out-of-scope', () => {
  const base = snapshot().tasks[0];
  const snap = snapshot({
    tasks: [{
      ...base,
      status: 'returned',
      outOfScope: [{ path: 'lib/outside.js', contract: 'scopefix' }],
      review: {
        diff: { path: '.maestro/evidence/04/mondata/diff.patch' },
        verify: {
          path: '.maestro/evidence/04/mondata/verify.log',
          overall: 1,
          exits: [{ command: 'node --test', code: 1 }],
        },
        independent: { path: '.maestro/evidence/04/mondata/review.md', reviewer: 'independent-mondata-r2' },
      },
    }],
  });
  const detail = views.buildDetailPane('tasks', snap, { selection: {} }, 100)
    .rows.map((item) => item.spans.map((span) => span.text).join(''))
    .join('\n');
  assert.ok(detail.includes('.maestro/evidence/04/mondata/diff.patch'), 'the diff path is shown');
  assert.ok(detail.includes('.maestro/evidence/04/mondata/verify.log'), 'the verify path is shown');
  assert.ok(detail.includes('failed (overall 1)'), 'the verification outcome is shown');
  assert.ok(detail.includes('.maestro/evidence/04/mondata/review.md'), 'the independent path is shown');
  assert.ok(detail.includes('independent-mondata-r2'), 'the reviewer is shown');
  assert.ok(detail.includes('OUT OF SCOPE'), 'out of scope has its own section');
  assert.ok(detail.includes('lib/outside.js'), 'the out-of-scope path is shown');
  assert.ok(!detail.includes('[object Object]'), 'no review field is shown as an object');
});

test('the plan document shows the out-of-scope of a phase', () => {
  const snap = snapshot({
    phases: [{
      id: '01',
      status: 'in_progress',
      objective: 'Ship the monitor.',
      outOfScope: ['live installations, force pushes'],
      file: '.maestro/project/phases/PHASE-01.md',
    }],
  });
  const text = views.planDocument(snap, 100)
    .map((item) => item.spans.map((span) => span.text).join(''))
    .join('\n');
  assert.ok(text.includes('out of scope'), 'the out-of-scope label is shown');
  assert.ok(text.includes('live installations, force pushes'), 'the out-of-scope text is shown');
});

test('the agent detail shows the native stage, tool and target', () => {
  const snap = snapshot({
    agents: [agent('native-agent', {
      actor: 'subagent:agent-7',
      status: 'idle',
      active: false,
      lastStage: 'finish',
      lastTool: { tool: 'Edit', path: 'src/finished.js' },
    })],
  });
  const text = views.buildDetailPane('agents', snap, { selection: {} }, 100)
    .rows.map((item) => item.spans.map((span) => span.text).join(''))
    .join('\n');
  assert.ok(text.includes('finish'), 'the stage of the last event is shown');
  assert.ok(text.includes('Edit on src/finished.js'), 'the tool and its target are shown');
});

test('the plain snapshot shows the review outcome, reviewer and out-of-scope', () => {
  const base = snapshot().tasks[0];
  const snap = snapshot({
    phases: [{
      id: '01',
      status: 'in_progress',
      objective: 'Ship the monitor.',
      outOfScope: ['everything else'],
      verification: ['node --test tests/monitor-tui.test.js'],
      file: '.maestro/project/phases/PHASE-01.md',
    }],
    tasks: [{
      ...base,
      outOfScope: [{ path: 'lib/outside.js', contract: 'scopefix' }],
      review: {
        diff: '.maestro/evidence/01/task-a/diff.patch',
        verify: '.maestro/evidence/01/task-a/verify.log',
        verifyOutcome: 'passed (overall 0)',
        independent: '.maestro/evidence/01/task-a/review.md',
        reviewer: 'independent-task-a-r1',
      },
    }],
  });
  const text = monitorCommand.render(snap);
  assert.ok(text.includes('passed (overall 0)'), 'the verification outcome is shown');
  assert.ok(text.includes('reviewer independent-task-a-r1'), 'the reviewer is shown');
  assert.ok(text.includes('out of scope: everything else'), 'the phase out-of-scope is shown');
  assert.ok(text.includes('out of scope: lib/outside.js'), 'the task out-of-scope is shown');
  assert.ok(!text.includes('[object Object]'), 'no review field is shown as an object');
});
