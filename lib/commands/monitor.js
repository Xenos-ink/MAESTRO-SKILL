'use strict';

// `maestro monitor` — the project-scoped live monitor.
//
//   maestro monitor             the interactive terminal monitor (a TTY) or a
//                               readable snapshot (a pipe)
//   maestro monitor --once      one plain summary
//   maestro monitor --json      one JSON object, without ANSI
//   maestro monitor -web        the loopback web monitor (also --web)
//   maestro monitor --help      the usage, the keys and the sources
//
// The command is read-only: it opens the project's own records and writes
// nothing — not into the project, not into the global home, not anywhere.

const paths = require('../core/paths.js');
const reader = require('../monitor/reader.js');
const { readSnapshot } = require('../monitor/snapshot.js');

const INTERVAL_MIN = 250;
const INTERVAL_MAX = 10000;
const INTERVAL_DEFAULT = 1000;

function usage() {
  return [
    'Usage: maestro monitor [--once | --json | -web] [--interval <ms>] [--no-mouse]',
    '       maestro monitor -web [--port <n>] [--no-open] [--interval <ms>]',
    '',
    '  --once            print one plain summary and exit',
    '  --json            print one JSON object (no ANSI) and exit',
    '  -web, --web       serve the interactive read-only web monitor on 127.0.0.1',
    '  --port <n>        web port 0..65535 (default 0: free loopback port)',
    '  --no-open         do not open the default browser when the web monitor starts',
    '  --interval <ms>   refresh every 250..10000 ms (default 1000)',
    '  --no-mouse        do not track the mouse',
    '  --help            show this help',
    '',
    'The web monitor serves the Project Monitor UI and GET /api/snapshot over',
    'loopback only, with a strict Content-Security-Policy and zero writes.',
    'It cannot be combined with --once or --json.',
    '',
    'In a terminal the monitor opens the interactive view; piped or redirected',
    'it prints one readable snapshot instead. NO_COLOR and TERM=dumb disable',
    'the colors. A usage error exits 2; outside a project it exits 1.',
    '',
    'Views: 1..6 switch Overview, Agents, Activity, Files, Plan and Tasks;',
    'Tab / Shift-Tab cycle them; ? opens the Help view.',
    'Keys: up/down select a row or scroll a document, left/right focus the',
    'list or detail pane for the arrows, PageUp/PageDown scroll a page,',
    'Home/End jump to the first/last row or line, Enter opens the details,',
    'Esc goes back, r refreshes, space pauses and resumes, f toggles follow',
    'of the newest activity, q quits.',
    'Mouse: click a tab, a row or a footer button (Refresh, Pause/Resume,',
    'Follow/Unfollow, Help, Back, Quit); the wheel scrolls the pane under',
    'the pointer.',
    '',
    'Sources: .maestro/project/ (state.json, phases.json, history.jsonl,',
    'delegation.json, PLAN.md, PHASE files), the task contracts and briefs',
    'under .maestro/evidence/, .maestro/audit/changes.jsonl,',
    '.maestro/session/ (current.json, active-runs.json,',
    'monitor-events.jsonl) and the run logs (dispatch.json, result.json,',
    'events.jsonl) under .maestro/evidence/<phase>/<task>/run/.',
    '',
    'Limitations: the monitor reports what the project records say, never what',
    'a process does right now. A host without hooks records nothing, so an',
    'agent that is missing is unknown, not idle. No message, no tool argument,',
    'no command line and no token is ever shown.',
  ].join('\n');
}

function usageError(message) {
  const err = new Error(`maestro monitor: ${message}`);
  err.code = 'USAGE';
  return err;
}

// The options of the command. A wrong value is a usage error (exit 2).
function parseOptions(rest) {
  const opts = {
    json: false,
    once: false,
    help: false,
    mouse: true,
    interval: INTERVAL_DEFAULT,
    web: false,
    port: 0,
    noOpen: false,
  };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--once') {
      opts.once = true;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--no-mouse') {
      opts.mouse = false;
    } else if (arg === '-web' || arg === '--web') {
      opts.web = true;
    } else if (arg === '--no-open') {
      opts.noOpen = true;
    } else if (arg === '--port') {
      const value = rest[i + 1];
      i += 1;
      if (value === undefined) throw usageError('--port needs a value (0..65535)');
      if (!/^\d+$/.test(value)) {
        throw usageError(`--port must be an integer between 0 and 65535 (got "${value}")`);
      }
      const port = Number(value);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw usageError(`--port must be between 0 and 65535 (got ${value})`);
      }
      opts.port = port;
    } else if (arg === '--interval') {
      const value = rest[i + 1];
      i += 1;
      if (value === undefined) throw usageError(`--interval needs a value (${INTERVAL_MIN}..${INTERVAL_MAX} ms)`);
      if (!/^\d+$/.test(value)) {
        throw usageError(`--interval must be an integer number of milliseconds (got "${value}")`);
      }
      const ms = Number(value);
      if (ms < INTERVAL_MIN || ms > INTERVAL_MAX) {
        throw usageError(`--interval must be between ${INTERVAL_MIN} and ${INTERVAL_MAX} ms (got ${ms})`);
      }
      opts.interval = ms;
    } else {
      throw usageError(`unknown option "${arg}". Run "maestro monitor --help" for usage.`);
    }
  }
  if (opts.web && (opts.once || opts.json)) {
    throw usageError('-web/--web cannot be combined with --once or --json');
  }
  return opts;
}

// Both ends of the pipe are a terminal: the interactive view can run.
function isInteractive() {
  return Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY);
}

// One line of text, short enough for a terminal.
function short(value, max = 120) {
  const text = String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

// The readable snapshot: the same picture as the JSON, in plain text.
function render(snap) {
  const lines = [];
  lines.push(`MAESTRO monitor — ${snap.root}`);
  const hostLabel = snap.host
    ? `${snap.host}${snap.hostSource && snap.hostSource !== '.maestro/session/current.json' ? ` (last event in ${snap.hostSource})` : ''}`
    : 'unknown';
  lines.push(
    `state: ${snap.state}   plan: ${snap.plan.status}   host: ${hostLabel}   delegation: ${snap.delegation}`,
  );
  if (snap.latestTransition) {
    const t = snap.latestTransition;
    lines.push(`last transition: ${t.from || '(none)'} -> ${t.to} at ${t.ts || '(no time)'} by ${t.actor || '(unknown)'}`);
  }

  lines.push('');
  lines.push(`PHASES (${snap.phases.length})`);
  for (const phase of snap.phases) {
    lines.push(`  ${phase.id}  ${phase.status}  ${phase.file}`);
    if (phase.objective) lines.push(`      objective: ${short(phase.objective)}`);
    if (phase.outOfScope && phase.outOfScope.length) {
      lines.push(`      out of scope: ${short(phase.outOfScope.join(' · '))}`);
    }
    if (phase.verification.length) lines.push(`      verification: ${short(phase.verification.join(' | '))}`);
  }

  lines.push('');
  lines.push(`TASKS (${snap.tasks.length})`);
  for (const task of snap.tasks) {
    lines.push(`  ${task.id}  phase ${task.phase}  ${task.status}${task.implementer ? `  implementer ${task.implementer}` : ''}`);
    if (task.objective) lines.push(`      objective: ${short(task.objective)}`);
    for (const constraint of task.constraints.slice(0, 3)) lines.push(`      constraint: ${short(constraint)}`);
    for (const command of task.verification.slice(0, 3)) lines.push(`      verification: ${short(command)}`);
    if (task.outOfScope && task.outOfScope.length) {
      lines.push(`      out of scope: ${short(task.outOfScope.map((item) => item.path).join(', '))}`);
    }
    const review = task.review;
    if (review && (review.diff || review.verify || review.independent || review.verifyOutcome || review.reviewer)) {
      const paths = [review.diff, review.verify, review.independent].filter(Boolean).join(' · ');
      const outcome = review.verifyOutcome ? ` (${review.verifyOutcome})` : '';
      const reviewer = review.reviewer ? `  reviewer ${review.reviewer}` : '';
      lines.push(`      review: ${short(paths || '(no path)')}${outcome}${reviewer}`);
    }
    if (task.brief.path) lines.push(`      brief: ${task.brief.path}`);
  }

  lines.push('');
  lines.push(`AGENTS (${snap.agents.length})`);
  for (const agent of snap.agents) {
    const when = agent.startedAt ? ` since ${agent.startedAt}` : '';
    const model = agent.model ? `  model ${agent.model}` : '';
    const host = agent.host ? `  host ${agent.host}` : '';
    lines.push(
      `  ${agent.id}  ${agent.engine || 'unknown engine'}  ${agent.taskId ? `task ${agent.taskId}` : 'no task'}  ${agent.status}${model}${host}${when}`,
    );
    if (agent.actor && agent.actor !== agent.id) lines.push(`      actor: ${short(agent.actor)}`);
    if (agent.lastTool) {
      lines.push(`      last tool: ${agent.lastTool.tool}${agent.lastTool.path ? ` on ${short(agent.lastTool.path)}` : ''}`);
    }
    if (agent.lastStage) lines.push(`      last stage: ${agent.lastStage}${agent.stale ? ' (stale)' : ''}`);
    if (agent.run) lines.push(`      run: ${short(agent.run, 200)}`);
    if (agent.exit !== null && agent.exit !== undefined) lines.push(`      exit: ${agent.exit}`);
  }

  lines.push('');
  lines.push(`ACTIVITY (${snap.activity.length}, newest first)`);
  const dated = snap.activity.filter((event) => event.ts);
  const undated = snap.activity.filter((event) => !event.ts);
  for (const event of dated.slice(0, 12)) {
    const stage = event.stage ? ` ${event.stage}` : '';
    const host = event.host ? ` ${event.host}` : '';
    const failed = event.ok === false ? ' (failed)' : '';
    lines.push(`  ${event.ts}  ${event.actor}  ${event.tool}${stage}${host}${failed}  ${short(event.paths.join(', ') || '(no file)')}`);
  }
  if (undated.length) {
    lines.push('  -- intended use, from the run logs (live / history):');
    for (const event of undated.slice(0, 8)) {
      const tag = event.live === true ? 'live' : 'history';
      lines.push(`  ${tag}  ${short(event.actor)}  ${event.tool}  ${short(event.paths.join(', ') || '(no file)')}`);
    }
  }

  lines.push('');
  lines.push(`FILES (${snap.files.length})`);
  for (const file of snap.files.slice(0, 20)) {
    lines.push(`  ${file.path}  ${file.actor || 'unknown actor'}  ${file.tool || 'unknown tool'}  ${file.edits} edit(s)`);
  }

  if (snap.warnings.length) {
    lines.push('');
    lines.push(`WARNINGS (${snap.warnings.length})`);
    for (const warning of snap.warnings) lines.push(`  ${short(warning, 160)}`);
  }
  return lines.join('\n');
}

function run(ctx) {
  const rest = Array.isArray(ctx && ctx.rest) ? ctx.rest : [];
  const opts = parseOptions(rest);
  if (opts.help) {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }

  const root = paths.projectRoot();
  if (!reader.isProject(root)) {
    const err = new Error(`no MAESTRO project at ${root} (run "maestro init" first)`);
    err.code = 'NO_PROJECT';
    throw err;
  }

  if (opts.web) {
    // The web monitor is loaded only here so the plain modes never pay for it.
    const { startWeb } = require('../monitor/web.js');
    startWeb({
      root,
      port: opts.port,
      interval: opts.interval,
      noOpen: opts.noOpen,
      output: process.stdout,
      onError: (err) => {
        process.stderr.write(`maestro monitor: ${err && err.message ? err.message : err}\n`);
        process.exit(1);
      },
    });
    return 0;
  }

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(readSnapshot(root), null, 2)}\n`);
    return 0;
  }

  if (opts.once || !isInteractive()) {
    process.stdout.write(`${render(readSnapshot(root))}\n`);
    return 0;
  }

  // The interactive monitor lives in its own module; it is loaded only here,
  // so the plain modes never pay for it.
  const { startMonitor } = require('../monitor/tui.js');
  startMonitor({
    input: process.stdin,
    output: process.stdout,
    read: () => readSnapshot(root),
    interval: opts.interval,
    mouse: opts.mouse,
  });
  return 0;
}

module.exports = { name: 'monitor', run, usage, parseOptions, render, isInteractive };
