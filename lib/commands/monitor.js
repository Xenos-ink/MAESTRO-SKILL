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
const { noProjectError } = require('../core/history.js');
const reader = require('../monitor/reader.js');
const { readSnapshot } = require('../monitor/snapshot.js');
const cli = require('./shared/cli.js');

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
    'the colors. A usage error exits 2; outside a project it exits 2.',
    '',
    'Views: 1..6 switch Overview, Agents, Activity, Files, Plan and Tasks;',
    '8 opens Learning. 7 or ? opens Help.',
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

// The options of the command. A wrong value is a usage error (exit 2).
function parseOptions(rest, jsonDefault = false) {
  const { opts, positional } = cli.parseOptions(rest, {
    values: ['port', 'interval'],
    flags: ['json', 'once', 'help', 'no-mouse', 'web', 'no-open'],
    aliases: { '-h': 'help', '-web': 'web' },
    command: 'monitor',
    usage: usage(),
  });
  if (positional.length) throw cli.usageError('monitor', `unknown option "${positional[0]}". Run "maestro monitor --help" for usage.`, usage());
  const out = {
    json: Boolean(opts.json) || Boolean(jsonDefault),
    once: Boolean(opts.once),
    help: Boolean(opts.help),
    mouse: !opts['no-mouse'],
    interval: INTERVAL_DEFAULT,
    web: Boolean(opts.web),
    port: 0,
    noOpen: Boolean(opts['no-open']),
  };
  if (opts.port !== undefined) {
    if (!/^\d+$/.test(opts.port)) {
      throw cli.usageError('monitor', `--port must be an integer between 0 and 65535 (got "${opts.port}")`, usage());
    }
    const port = Number(opts.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw cli.usageError('monitor', `--port must be between 0 and 65535 (got ${opts.port})`, usage());
    }
    out.port = port;
  }
  if (opts.interval !== undefined) {
    if (!/^\d+$/.test(opts.interval)) {
      throw cli.usageError('monitor', `--interval must be an integer number of milliseconds (got "${opts.interval}")`, usage());
    }
    const ms = Number(opts.interval);
    if (ms < INTERVAL_MIN || ms > INTERVAL_MAX) {
      throw cli.usageError('monitor', `--interval must be between ${INTERVAL_MIN} and ${INTERVAL_MAX} ms (got ${ms})`, usage());
    }
    out.interval = ms;
  }
  if (out.web && (out.once || out.json)) {
    throw cli.usageError('monitor', '-web/--web cannot be combined with --once or --json', usage());
  }
  return out;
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
  const opts = parseOptions(rest, cli.wantsJson(ctx));
  if (opts.help) {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }

  const root = paths.projectRoot();
  if (!reader.isProject(root)) throw noProjectError(root);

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
        process.exitCode = 1;
      },
    });
    return 0;
  }

  if (opts.json) {
    // The published JSON carries the root relative to the project, never the
    // absolute path of the machine (deviation 37, D-008: the field stays).
    cli.printJson(readSnapshot(root, { relativeRoot: true }));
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
    read: () => readSnapshot(root, { learning: true }),
    interval: opts.interval,
    mouse: opts.mouse,
  });
  return 0;
}

module.exports = { name: 'monitor', run, usage, parseOptions, render, isInteractive };
