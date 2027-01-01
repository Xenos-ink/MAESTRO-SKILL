'use strict';

// The project monitor's read model.
//
// readSnapshot(root) is the one place the whole picture is assembled:
// the mission state, the plan, the phases and their tasks, the agents that
// are alive or that finished, what they did, which files they touched and
// what could not be read.
//
// The snapshot is observational only: it reports what the project's records
// say, never what a process is doing right now, and it never writes.

const fs = require('node:fs');
const path = require('node:path');

const events = require('./events.js');
const reader = require('./reader.js');
const safe = require('./safe.js');
const tasks = require('./tasks.js');

const SCHEMA = 'maestro-monitor.v1';
const MAX_WARNINGS = 50;
const MAX_UNDATED = 50; // the intended uses without a timestamp
// How long a native tool event still says something about the present. An
// event older than this is stale: it is history, not a live actor.
const NATIVE_FRESH_MS = 15 * 60 * 1000;
// Audit lines of these tools with no path are shell activity, never edits.
const SHELL_TOOLS = new Set(['bash', 'powershell', 'shell', 'local_shell', 'exec_command', 'run_command']);

// The actor of a record: cli:<engine>:<run id>, subagent:<id>, main, owner.
function parseActor(actor) {
  if (typeof actor !== 'string' || actor === '') return null;
  if (actor.startsWith('cli:')) {
    const parts = actor.split(':');
    return { kind: 'cli', engine: parts[1] || null, runId: parts[2] || null };
  }
  if (actor.startsWith('subagent:')) return { kind: 'subagent', agentId: actor.slice('subagent:'.length) };
  if (actor === 'main') return { kind: 'main' };
  if (actor === 'owner') return { kind: 'owner' };
  return { kind: 'unknown' };
}

// The lifecycle a recorded run ended with.
function normalizeStatus(status) {
  if (status === 'completed') return 'finished';
  if (status === 'timeout') return 'failed';
  if (status === 'INTERRUPTED') return 'interrupted';
  if (typeof status === 'string' && status !== '') return safe.sanitizeText(status, 40);
  return 'unknown';
}

// The key of an agent: the run id of a CLI actor, so the run of a dispatch
// record and the events of the same run are one agent.
function agentKey(id) {
  const parsed = parseActor(id);
  if (parsed && parsed.kind === 'cli' && parsed.runId) return parsed.runId;
  return id;
}

// The age of a timestamp in milliseconds, or null when it is not one.
function ageOf(ts, now) {
  if (typeof ts !== 'string' || ts === '') return null;
  const at = Date.parse(ts);
  if (Number.isNaN(at)) return null;
  return Math.max(0, now - at);
}

// A host that is truly known: empty and "unknown" are not a host.
function knownHost(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text === '' || text.toLowerCase() === 'unknown') return null;
  return safe.sanitizeText(text, 40);
}

// The architecture summary of .maestro/setup/ (D-003/D-004). Read-only: the
// setup files are read through the bounded adapter of safe.js, inside the
// containment gate, so nothing outside the project or beyond the read bound
// is read and nothing is written.
function readArchitecture(abs) {
  try {
    const setup = safe.readSetup(abs);
    const manifest = setup.manifest;
    const configured = !!manifest;
    const pending = configured && Array.isArray(manifest.adrs)
      ? manifest.adrs
          .filter((entry) => entry && typeof entry === 'object' && String(entry.status || '').toLowerCase() === 'proposed')
          .map((entry) => ({
            id: entry.id,
            title: entry.title,
            status: entry.status,
            domain: entry.domain,
            file: entry.file,
          }))
      : [];
    return {
      configured,
      path: '.maestro/setup',
      version: configured && typeof manifest.version === 'string' ? manifest.version : null,
      mode: configured && typeof manifest.mode === 'string' ? manifest.mode : null,
      status: configured && typeof manifest.status === 'string' ? manifest.status : null,
      policy: setup.policy,
      protection: setup.protection,
      pending_adrs: pending,
    };
  } catch {
    return {
      configured: false,
      path: '.maestro/setup',
      version: null,
      mode: null,
      status: null,
      policy: 'advisory',
      protection: true,
      pending_adrs: [],
    };
  }
}

// The records of the project a snapshot reads, besides the ones a phase, a
// task or a run adds below .maestro/project/phases/ and .maestro/evidence/.
const SNAPSHOT_RECORDS = [
  '.maestro/project/state.json',
  '.maestro/project/phases.json',
  '.maestro/project/PLAN.md',
  '.maestro/project/history.jsonl',
  '.maestro/project/delegation.json',
  '.maestro/project/effort.json',
  '.maestro/project/guard-pause.json',
  '.maestro/session/current.json',
  '.maestro/session/active-runs.json',
  '.maestro/session/monitor-events.jsonl',
  '.maestro/audit/changes.jsonl',
  '.maestro/setup/manifest.json',
  '.maestro/setup/policy.json',
  '.maestro/setup/protection.json',
];

// The per-task records the monitor reads below .maestro/evidence/: the
// directive of a task and the records of its runs.
const EVIDENCE_RECORDS = new Set(['contract.json', 'brief.md', 'dispatch.json', 'result.json', 'events.jsonl']);

// The project-relative paths of the files under `rel`, at most `depth`
// directories below it, whose name `keep` accepts.
function filesUnder(abs, rel, depth, keep, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(path.join(abs, ...rel.split('/')), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const child = `${rel}/${entry.name}`;
    if (entry.isDirectory()) {
      if (depth > 0) filesUnder(abs, child, depth - 1, keep, out);
    } else if (keep(entry.name)) {
      out.push(child);
    }
  }
  return out;
}

// The stat of one record, its size and modification time, or `-` when it is
// missing: a record added, removed or rewritten changes the line.
function statLine(abs, rel) {
  try {
    const stat = fs.statSync(path.join(abs, ...rel.split('/')));
    if (!stat.isFile()) return `${rel}:-`;
    return `${rel}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return `${rel}:-`;
  }
}

// snapshotFingerprint(root): the fingerprint of the project records a
// snapshot reads. The web layer keys a snapshot cache on it: a record
// changed, added or removed changes the fingerprint and is read again, and an
// unchanged project keeps the same one. Nothing is opened, only stat'd.
function snapshotFingerprint(root, options = {}) {
  const abs = path.resolve(String(root || ''));
  const records = [
    ...SNAPSHOT_RECORDS,
    ...filesUnder(abs, '.maestro/project/phases', 1, () => true),
    ...filesUnder(abs, '.maestro/evidence', 3, (name) => EVIDENCE_RECORDS.has(name)),
  ];
  records.sort();
  const fingerprint = records.map((rel) => statLine(abs, rel)).join('\n');
  return options.learning === true
    ? fingerprint + '\n' + require('../core/learning-monitor.js').learningFingerprint(abs)
    : fingerprint;
}

// readSnapshot(root, {relativeRoot}): {relativeRoot: true} publishes the root
// field relative to the project ('.') instead of the absolute path of the
// machine (deviation 37, D-008: the field keeps its place).
function readSnapshot(root, options = {}) {
  const abs = path.resolve(String(root || ''));
  const warnings = [];

  const state = reader.readState(abs, warnings);
  const store = reader.readPhases(abs, warnings);
  const session = reader.readSession(abs, warnings);
  const delegation = reader.readDelegation(abs, warnings, session);
  const activeRuns = reader.readActiveRuns(abs, warnings);
  const changes = reader.readChanges(abs, warnings);
  const history = reader.readHistory(abs, warnings);
  const effort = reader.readEffort(abs, warnings, history);
  const guardPause = reader.readGuardPause(abs, warnings, history);
  const nativeEvents = events.readMonitorEvents(abs, warnings);
  const plan = tasks.readPlan(abs, warnings);

  // The paths of a record, kept inside the project. A refused path is
  // reported and never published.
  const relative = (item) => {
    if (typeof item !== 'string') return null;
    const rel = safe.safeRelativePath(abs, item);
    if (rel) return rel;
    if (warnings.length < MAX_WARNINGS) {
      warnings.push(`refused a path outside the project: ${safe.basenameOf(item)}`);
    }
    return null;
  };
  const safePaths = (list) => {
    const out = [];
    if (!Array.isArray(list)) return out;
    for (const item of list) {
      const rel = relative(item);
      if (rel) out.push(rel);
    }
    return out;
  };
  // The review records of a task hold objects ({path, sha256, overall,
  // reviewer}). The monitor publishes only the safe path, the verification
  // outcome and the reviewer.
  const reviewRecord = (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const pathOf = (item) => {
      if (typeof item === 'string') return item.trim() === '' ? null : relative(item);
      if (item && typeof item === 'object' && typeof item.path === 'string') return relative(item.path);
      return null;
    };
    const verify = value.verify && typeof value.verify === 'object' && !Array.isArray(value.verify)
      ? value.verify
      : null;
    const independent = value.independent && typeof value.independent === 'object' && !Array.isArray(value.independent)
      ? value.independent
      : null;
    const overall = verify && typeof verify.overall === 'number' && Number.isFinite(verify.overall)
      ? verify.overall
      : null;
    let verifyOutcome = null;
    if (overall !== null) {
      const failed = verify && Array.isArray(verify.exits)
        ? verify.exits.filter((entry) => entry && typeof entry.code === 'number' && entry.code !== 0).length
        : 0;
      verifyOutcome = overall === 0
        ? 'passed (overall 0)'
        : `failed (overall ${overall}${failed ? `, ${failed} failed` : ''})`;
    }
    const reviewerRaw = typeof value.reviewer === 'string' && value.reviewer.trim() !== ''
      ? value.reviewer
      : independent && typeof independent.reviewer === 'string' && independent.reviewer.trim() !== ''
        ? independent.reviewer
        : null;
    const review = {
      diff: pathOf(value.diff),
      verify: pathOf(value.verify),
      verifyOutcome,
      independent: pathOf(value.independent),
      reviewer: reviewerRaw ? safe.sanitizeText(reviewerRaw, 80) : null,
    };
    if (!review.diff && !review.verify && !review.verifyOutcome && !review.independent && !review.reviewer) return null;
    return review;
  };

  // --- phases --------------------------------------------------------------
  const phases = [];
  for (const [id, phase] of Object.entries(store.phases)) {
    if (!phase || typeof phase !== 'object') continue;
    const details = tasks.readPhase(abs, id, phase, warnings);
    phases.push({
      id: safe.sanitizeText(id, 40),
      title: details.title,
      status: safe.sanitizeText(phase.status || 'unknown', 40),
      file: details.path,
      objective: details.objective,
      scope: details.scope,
      outOfScope: details.outOfScope,
      verification: details.verification,
      acceptanceTests: details.acceptanceTests,
      ownedFiles: details.ownedFiles,
      atomicTasks: details.atomicTasks,
      evidence: details.evidence,
      source: '.maestro/project/phases.json',
    });
  }

  // --- tasks ---------------------------------------------------------------
  const taskList = [];
  for (const [id, task] of Object.entries(store.tasks)) {
    if (!task || typeof task !== 'object') continue;
    const contract = tasks.readContract(abs, id, task, warnings);
    const phaseId = safe.sanitizeText(task.phase || '', 40);
    const brief = tasks.readBrief(abs, phaseId, safe.sanitizeText(id, 60), warnings);
    const review = reviewRecord(task.review);
    taskList.push({
      id: safe.sanitizeText(id, 60),
      phase: phaseId,
      status: safe.sanitizeText(task.status || 'unknown', 40),
      implementer: safe.sanitizeText(task.implementer || '', 40),
      objective: contract.objective,
      context: contract.context,
      scope: contract.scope,
      constraints: contract.constraints,
      assumptions: contract.assumptions,
      verification: contract.verification,
      expectedOutput: contract.expectedOutput,
      completionCriteria: contract.completionCriteria,
      contract: { path: contract.path },
      brief: { path: brief.path, text: brief.text },
      review,
      returned: task.returned && typeof task.returned === 'object'
        ? {
            via: safe.sanitizeText(task.returned.via || '', 40),
            actor: safe.sanitizeText(task.returned.actor || '', 120),
            run: safe.sanitizeText(task.returned.run || '', 200),
            report: safe.sanitizeText((task.returned.report && task.returned.report.path) || '', 200),
          }
        : null,
      outOfScope: Array.isArray(task.out_of_scope)
        ? task.out_of_scope
            .filter((item) => item && typeof item.path === 'string')
            .map((item) => ({
              path: relative(item.path),
              contract: item.contract ? safe.sanitizeText(item.contract, 80) : null,
            }))
            .filter((item) => item.path !== null)
        : [],
      evidence: `.maestro/evidence/${phaseId}/${safe.sanitizeText(id, 60)}`,
      source: '.maestro/project/phases.json',
    });
  }

  // --- the runs on disk ----------------------------------------------------
  const runRecords = [];
  for (const runDir of reader.findRunDirs(abs)) {
    const dispatch = events.readDispatch(abs, runDir.dir, warnings);
    const result = events.readResult(abs, runDir.dir, warnings);
    const calls = events.readRunEvents(abs, runDir.dir, warnings);
    runRecords.push({
      rel: runDir.rel,
      phase: runDir.phase,
      task: runDir.task,
      dispatch,
      result,
      calls,
      live: null,
      actor: null,
    });
  }

  // --- the runs alive right now --------------------------------------------
  // A live run is linked to the run directory of its task, even before the
  // dispatch record lands: that directory is where the engine writes.
  const liveRuns = [];
  for (const run of activeRuns) {
    const runId = typeof run.run_id === 'string' && run.run_id !== '' ? run.run_id : null;
    const phase = typeof run.phase === 'string' && safe.validId(run.phase) ? run.phase : null;
    const task = typeof run.task_id === 'string' && safe.validId(run.task_id) ? run.task_id : null;
    const live = {
      runId,
      phase,
      task,
      engine: typeof run.engine === 'string' && run.engine ? safe.sanitizeText(run.engine, 40) : 'unknown',
      model: typeof run.model === 'string' && run.model ? safe.sanitizeText(run.model, 60) : null,
      host: knownHost(run.host),
      startedAt: typeof run.started_at === 'string' ? safe.sanitizeText(run.started_at, 40) : null,
      stale: Boolean(run.stale),
      rel: reader.currentRunRel(phase, task),
      record: null,
    };
    if (live.rel) {
      const record = runRecords.find((item) => item.rel === live.rel);
      // The directory is this run's when it holds no dispatch record yet (the
      // record is written when the run ends) or the record of this very run.
      if (record && (!record.dispatch || record.dispatch.run_id === live.runId)) {
        live.record = record;
        record.live = live;
      }
    }
    liveRuns.push(live);
  }

  // --- agents --------------------------------------------------------------
  const agents = [];
  const byId = new Map();
  const agentOf = (id) => {
    const key = safe.sanitizeText(agentKey(id), 120);
    if (!key) return null;
    let entry = byId.get(key);
    if (!entry) {
      // The original actor is kept when it names a CLI run: the key is the
      // run id, the actor is cli:<engine>:<run id>, and the engine comes from it.
      const parsed = parseActor(id);
      entry = {
        id: key,
        actor: safe.sanitizeText(id, 120) || key,
        engine: parsed && parsed.kind === 'cli' ? safe.sanitizeText(parsed.engine, 40) || null : null,
        taskId: null,
        phase: null,
        status: 'unknown',
        outcome: null,
        model: null,
        host: null,
        source: null,
        active: false,
        startedAt: null,
        lastActionAt: null,
        endedAt: null,
        elapsedMs: null,
        run: null,
        lastTool: null,
        lastStage: null,
        stale: false,
        exit: null,
      };
      byId.set(key, entry);
      agents.push(entry);
    }
    return entry;
  };

  // The recorded runs of the project (a finished CLI run keeps its trace).
  const runs = [];
  for (const record of runRecords) {
    const dispatch = record.dispatch;
    const result = record.result;
    const live = record.live;
    const runId = live && live.runId
      ? live.runId
      : dispatch && typeof dispatch.run_id === 'string'
        ? dispatch.run_id
        : path.basename(record.rel);
    const actor = live
      ? live.engine && live.runId
        ? `cli:${live.engine}:${live.runId}`
        : null
      : dispatch && typeof dispatch.actor === 'string'
        ? dispatch.actor
        : null;
    record.actor = actor;

    const model = dispatch && typeof dispatch.model === 'string'
      ? dispatch.model
      : result && result.model
        ? result.model
        : live && live.model
          ? live.model
          : null;
    const startedAt = (result && result.startedAt) || (live && live.startedAt) || null;
    const endedAt = (dispatch && typeof dispatch.ts === 'string' ? dispatch.ts : null)
      || (result && result.finishedAt)
      || null;
    const exit = dispatch && typeof dispatch.relay_exit === 'number' && Number.isFinite(dispatch.relay_exit)
      ? dispatch.relay_exit
      : result && typeof result.exitCode === 'number'
        ? result.exitCode
        : null;
    const dispatchHost = dispatch ? knownHost(dispatch.host) : null;

    runs.push({
      runId: safe.sanitizeText(runId, 120),
      actor: actor ? safe.sanitizeText(actor, 120) : null,
      engine: safe.sanitizeText(
        (dispatch && dispatch.engine) || (live && live.engine) || (result && result.tool) || '',
        40,
      ) || null,
      model: model ? safe.sanitizeText(model, 60) : null,
      status: safe.sanitizeText(
        live ? (live.stale ? 'stale' : 'running') : (dispatch && dispatch.status) || (result && result.status) || 'unknown',
        40,
      ),
      ts: dispatch && typeof dispatch.ts === 'string' ? safe.sanitizeText(dispatch.ts, 40) : null,
      startedAt: startedAt ? safe.sanitizeText(startedAt, 40) : null,
      endedAt: endedAt ? safe.sanitizeText(endedAt, 40) : null,
      exit,
      phase: record.phase,
      task: record.task,
      dir: record.rel,
      host: (live && knownHost(live.host)) || dispatchHost,
      active: Boolean(live && !live.stale),
      stale: Boolean(live && live.stale),
      // The tool calls, with their paths kept inside the project: they are
      // what the engine INTENDED to touch, never a recorded edit.
      calls: record.calls.map((call) => ({ tool: call.tool, paths: safePaths(call.paths) })),
      latestCall: record.calls.length
        ? {
            tool: record.calls[record.calls.length - 1].tool,
            paths: safePaths(record.calls[record.calls.length - 1].paths),
          }
        : null,
      outOfScope:
        dispatch && Array.isArray(dispatch.out_of_scope)
          ? dispatch.out_of_scope
              .filter((item) => item && typeof item.path === 'string')
              .map((item) => ({ path: relative(item.path), contract: item.contract ? safe.sanitizeText(item.contract, 80) : null }))
              .filter((item) => item.path !== null)
          : [],
    });

    if (!actor) continue;
    const parsed = parseActor(actor);
    const entry = agentOf(runId);
    if (!entry) continue;
    entry.actor = safe.sanitizeText(actor, 120);
    entry.engine = safe.sanitizeText((dispatch && dispatch.engine) || (live && live.engine) || '', 40) || null;
    entry.taskId = safe.sanitizeText(record.task, 60);
    entry.phase = safe.sanitizeText(record.phase, 40);
    entry.status = live ? (live.stale ? 'stale' : 'running') : normalizeStatus(dispatch && dispatch.status);
    entry.outcome = dispatch && typeof dispatch.status === 'string' ? safe.sanitizeText(dispatch.status, 40) : null;
    entry.model = model ? safe.sanitizeText(model, 60) : null;
    entry.host = live && live.host ? live.host : dispatchHost || entry.host;
    entry.source = live ? '.maestro/session/active-runs.json' : `${record.rel}/dispatch.json`;
    entry.run = record.rel;
    entry.startedAt = startedAt ? safe.sanitizeText(startedAt, 40) : null;
    entry.endedAt = live ? null : endedAt ? safe.sanitizeText(endedAt, 40) : null;
    entry.lastActionAt = entry.endedAt || entry.startedAt;
    entry.exit = exit;
    entry.active = Boolean(live && !live.stale);
    entry.stale = Boolean(live && live.stale);
    if (live && record.calls.length) {
      const newest = record.calls[record.calls.length - 1];
      entry.lastTool = { tool: newest.tool, path: safePaths(newest.paths)[0] || null };
    }
    if (parsed && parsed.engine && !entry.engine) entry.engine = safe.sanitizeText(parsed.engine, 40);
  }

  // The CLI runs that are alive right now and left no run directory behind.
  for (const live of liveRuns) {
    if (live.record) continue;
    const key = live.runId || `run-${agents.length}`;
    const entry = agentOf(key);
    if (!entry) continue;
    entry.actor = `cli:${live.engine}:${safe.sanitizeText(key, 120)}`;
    entry.engine = live.engine;
    entry.taskId = live.task ? safe.sanitizeText(live.task, 60) : null;
    entry.phase = live.phase ? safe.sanitizeText(live.phase, 40) : null;
    entry.status = live.stale ? 'stale' : 'running';
    entry.outcome = null;
    entry.model = live.model;
    entry.host = live.host;
    entry.source = '.maestro/session/active-runs.json';
    entry.active = !live.stale;
    entry.stale = live.stale;
    entry.startedAt = live.startedAt;
    entry.endedAt = null;
    entry.run = live.rel;
  }

  // The native tool events: the newest stage of an actor decides whether it
  // is alive, and only a recent event still says something about now. A
  // finished TOOL is not a finished agent.
  const now = Date.now();
  const nativeByActor = new Map();
  for (const event of nativeEvents) {
    const actor = typeof event.actor === 'string' ? event.actor : null;
    if (!actor) continue;
    const list = nativeByActor.get(actor) || [];
    list.push({
      ts: typeof event.ts === 'string' ? event.ts : null,
      stage: typeof event.stage === 'string' ? event.stage : null,
      tool: typeof event.tool === 'string' ? event.tool : null,
      paths: safePaths(event.paths),
      ok: event.ok === true ? true : event.ok === false ? false : null,
      host: typeof event.host === 'string' ? event.host : null,
      order: list.length,
    });
    nativeByActor.set(actor, list);
  }

  for (const [actor, list] of nativeByActor) {
    const entry = agentOf(actor);
    if (!entry) continue;
    // The newest event of the actor: the last one of the log, or the one
    // with the newest timestamp.
    const newest = list.reduce((best, item) => {
      if (!best) return item;
      if (item.ts && best.ts) return item.ts >= best.ts ? item : best;
      return item.order >= best.order ? item : best;
    }, null);
    if (!newest) continue;
    const newestHost = knownHost(newest.host);
    if (newestHost && !entry.host) entry.host = newestHost;
    if (!entry.source) entry.source = '.maestro/session/monitor-events.jsonl';
    const ts = typeof newest.ts === 'string' ? safe.sanitizeText(newest.ts, 40) : null;
    if (ts) entry.lastActionAt = ts;
    entry.lastStage = newest.stage ? safe.sanitizeText(newest.stage, 20) : null;
    if (typeof newest.tool === 'string' && newest.tool) {
      entry.lastTool = { tool: safe.safeLabel(newest.tool), path: newest.paths[0] || null };
    }
    const age = ageOf(newest.ts, now);
    const fresh = age !== null && age <= NATIVE_FRESH_MS;
    entry.stale = !fresh;
    if (newest.stage === 'start') {
      // A tool that started and is not finished yet: the actor is busy.
      entry.status = fresh ? 'running' : 'stale';
      entry.active = fresh;
      if (!entry.startedAt && ts) entry.startedAt = ts;
    } else if (newest.stage === 'finish') {
      // The last tool ended; the agent has not ended, and the records do not
      // say that it is alive either.
      entry.status = fresh ? 'idle' : 'stale';
      entry.active = false;
    } else {
      entry.status = 'unknown';
      entry.active = false;
    }
  }

  // --- activity and files ---------------------------------------------------
  const activity = [];
  const fileMap = new Map();
  for (const line of changes) {
    if (!line || typeof line !== 'object') continue;
    const paths = safePaths(line.paths);
    const actor = safe.sanitizeText(line.actor, 120) || 'unknown';
    const ts = typeof line.ts === 'string' ? safe.sanitizeText(line.ts, 40) : null;
    const tool = safe.safeLabel(line.tool);
    const ok = line.ok === true ? true : line.ok === false ? false : null;
    const shellTool = SHELL_TOOLS.has(String(line.tool || '').toLowerCase());
    // A refused attempt is activity, never a recorded file. An audit line
    // without a project path (a shell command) is not an edit either.
    const kind = ok === false
      ? 'failed-attempt'
      : paths.length === 0
        ? (shellTool ? 'shell-event' : 'tool-event')
        : 'recorded-edit';
    activity.push({
      ts,
      actor,
      tool,
      paths,
      ok,
      kind,
      live: false,
      source: '.maestro/audit/changes.jsonl',
      run: null,
      stage: null,
      host: null,
    });
    const entry = agentOf(actor);
    if (entry && ts && (!entry.lastActionAt || ts > entry.lastActionAt)) entry.lastActionAt = ts;
    if (ok === false) continue;
    for (const item of paths) {
      const file = fileMap.get(item) || {
        path: item,
        actor: null,
        tool: null,
        ts: null,
        ok: null,
        edits: 0,
        history: [],
      };
      file.edits += 1;
      file.history.push({ ts, actor, tool, ok });
      file.actor = actor;
      file.tool = tool;
      file.ts = ts;
      file.ok = ok;
      fileMap.set(item, file);
    }
  }

  // The tool calls of the recorded runs: what an engine INTENDED to touch.
  // They are activity, never a recorded edit. The newest call of a live run
  // comes first: it is the live signal of the engine.
  const liveIntended = [];
  const otherIntended = [];
  for (const record of runRecords) {
    // A run without a dispatch record yet has no actor: it is named after
    // the task it belongs to.
    const actor = record.actor || `${record.phase}/${record.task}/${path.basename(record.rel)}`;
    const target = record.live && !record.live.stale ? liveIntended : otherIntended;
    for (let i = record.calls.length - 1; i >= 0; i -= 1) {
      const call = record.calls[i];
      target.push({
        ts: null,
        actor: safe.sanitizeText(actor, 120),
        tool: call.tool,
        paths: safePaths(call.paths),
        ok: null,
        kind: 'intended-use',
        live: Boolean(record.live && !record.live.stale),
        source: `${record.rel}/events.jsonl`,
        run: record.rel,
        stage: null,
        host: null,
      });
    }
  }

  // The native tool events.
  for (const event of nativeEvents) {
    activity.push({
      ts: typeof event.ts === 'string' ? safe.sanitizeText(event.ts, 40) : null,
      actor: safe.sanitizeText(event.actor, 120) || 'unknown',
      tool: safe.safeLabel(event.tool || 'tool'),
      paths: safePaths(event.paths),
      ok: event.ok === true ? true : event.ok === false ? false : null,
      kind: 'native-event',
      live: false,
      source: '.maestro/session/monitor-events.jsonl',
      run: null,
      stage: typeof event.stage === 'string' ? safe.sanitizeText(event.stage, 20) : null,
      host: knownHost(event.host),
    });
  }

  // The tool calls of the active runs come first, then the recent dated
  // changes, then the tool calls of the finished runs: the old intents are
  // history and never push a recent change out of the list.
  const dated = activity.filter((item) => item.ts).sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
  const liveIntents = liveIntended.slice(0, MAX_UNDATED);
  const oldIntents = otherIntended.slice(0, Math.max(0, MAX_UNDATED - liveIntents.length));
  const datedBudget = Math.max(0, safe.MAX_LIST - liveIntents.length - oldIntents.length);
  const recent = [...liveIntents, ...dated.slice(0, datedBudget), ...oldIntents];

  const files = [...fileMap.values()].map((file) => ({
    ...file,
    history: file.history.slice(-5),
  }));

  // --- the last recorded transition ----------------------------------------
  let latestTransition = null;
  for (const line of history) {
    if (!line || typeof line.to !== 'string') continue;
    latestTransition = {
      ts: typeof line.ts === 'string' ? safe.sanitizeText(line.ts, 40) : null,
      from: typeof line.from === 'string' ? safe.sanitizeText(line.from, 40) : null,
      to: safe.sanitizeText(line.to, 40),
      actor: typeof line.actor === 'string' ? safe.sanitizeText(line.actor, 60) : null,
      reason: typeof line.reason === 'string' ? safe.sanitizeText(line.reason, safe.MAX_TEXT) : null,
    };
  }

  // --- the type and the elapsed time of every agent -------------------------
  for (const entry of agents) {
    entry.type = typeof entry.actor === 'string' && entry.actor.startsWith('cli:') ? 'delegate' : 'agent';
    if (!entry.startedAt) continue;
    const start = Date.parse(entry.startedAt);
    const end = entry.endedAt ? Date.parse(entry.endedAt) : now;
    if (Number.isNaN(start) || Number.isNaN(end)) continue;
    entry.elapsedMs = Math.max(0, end - start);
  }

  // The host of the session, or the host of the newest native event that
  // knows one. The source is labelled honestly.
  let lastEventHost = null;
  for (const event of nativeEvents) {
    if (!event || typeof event !== 'object') continue;
    const host = knownHost(event.host);
    if (host) lastEventHost = host;
  }
  const sessionHost = session ? knownHost(session.host) : null;

  const snapshot = {
    version: SCHEMA,
    generatedAt: new Date(now).toISOString(),
    root: options && options.relativeRoot ? '.' : abs,
    state: state && typeof state.state === 'string' ? safe.sanitizeText(state.state, 40) : 'unknown',
    plan: {
      path: plan.path,
      status: state && typeof state.plan === 'string' ? safe.sanitizeText(state.plan, 40) : 'unknown',
      revision: state && state.plan_revision ? safe.sanitizeText(state.plan_revision, 40) : null,
      text: plan.text,
      source: '.maestro/project/PLAN.md',
    },
    host: sessionHost || lastEventHost || null,
    hostSource: sessionHost
      ? '.maestro/session/current.json'
      : lastEventHost
        ? '.maestro/session/monitor-events.jsonl'
        : null,
    delegation: safe.sanitizeText(delegation, 40) || 'unknown',
    effort: {
      effort: safe.sanitizeText(effort.effort, 20) || 'medium',
      source: safe.sanitizeText(effort.source, 20) || 'default',
      set_by: effort.set_by ? safe.sanitizeText(effort.set_by, 40) : null,
      ts: effort.ts ? safe.sanitizeText(effort.ts, 40) : null,
      note: effort.note ? safe.sanitizeText(effort.note, safe.MAX_TEXT) : null,
      ignored: effort.ignored ? safe.sanitizeText(effort.ignored, 200) : null,
    },
    guard: {
      paused: Boolean(guardPause.paused),
      status: guardPause.paused ? 'paused' : 'active',
      set_by: guardPause.set_by ? safe.sanitizeText(guardPause.set_by, 40) : null,
      ts: guardPause.ts ? safe.sanitizeText(guardPause.ts, 40) : null,
      note: guardPause.note ? safe.sanitizeText(guardPause.note, safe.MAX_TEXT) : null,
      ignored: guardPause.ignored ? safe.sanitizeText(guardPause.ignored, 200) : null,
    },
    architecture: readArchitecture(abs),
    session: session ? { startedAt: session.startedAt, closed: session.closed } : null,
    latestTransition,
    phases,
    tasks: taskList,
    agents,
    runs,
    activity: recent,
    files,
    warnings: warnings.slice(0, MAX_WARNINGS),
  };

  if (options.learning === true) {
    const { readLearningMonitor } = require('../core/learning-monitor.js');
    snapshot.version = 'maestro-monitor.v2';
    snapshot.learning = readLearningMonitor(abs);
  }
  return safe.sanitizeDeep(snapshot);
}

module.exports = { readSnapshot, snapshotFingerprint, SCHEMA, parseActor, normalizeStatus, NATIVE_FRESH_MS };
