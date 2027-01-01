'use strict';

// P7 — `maestro [-d] delegate --contract <file> --tier light|specialized|heavy
//        [--mode write|read-only] [--cli <key>] [--timeout <duration|seconds>]
//        [--retry-note <text> | --retry-note-file <path>] [--resume]
//        [--accept-limitation]`
// (master mission §6.2, §6.4, §6.6).
//
// Order: usage (--cli <key> in the engine matrix on BOTH routes,
// UNSUPPORTED_ENGINE exit 2) -> chain check (state.load) -> contract valid for the tier
// (CONTRACT_INVALID) -> task registered and contract unchanged -> plan gate
// (PLAN_NOT_APPROVED: executing, plan approved|frozen, the task's phase
// in_progress) -> route (lib/delegation/tiers.js; CLI only for heavy with
// -d or a session recorded by bare `maestro -d`) -> CLI pre-checks
// (UNSUPPORTED_ENGINE, READ_ONLY_UNSUPPORTED) -> only then brief.md and
// contract.json are written to .maestro/evidence/<phase>/<task>/ and the task
// moves to delegated. Native: print a launch instruction (<=20 lines); the
// task comes back with `maestro task returned <id> --report <the report the
// brief names>` (Track S2 N11). CLI: lib/delegation/dispatch.js spawns the
// relay and marks the task returned on completion.

const fs = require('node:fs');
const path = require('node:path');

const audit = require('../core/audit.js');
const contract = require('../core/contract.js');
const evidence = require('../core/evidence.js');
const { sha256 } = require('../core/fsx.js');
const { gateError, runtimeError } = require('../core/history.js');
const { requireOwnerTerminal } = require('../core/owner.js');
const { isTestPath } = require('../core/testpaths.js');
const paths = require('../core/paths.js');
const phases = require('../core/phases.js');
const review = require('../core/review.js');
const setup = require('../core/setup.js');
const state = require('../core/state.js');
const capabilities = require('../delegation/capabilities.js');
const dispatch = require('../delegation/dispatch.js');
const tiers = require('../delegation/tiers.js');
const { ADVISORY, briefMemory, recordBrief } = require('../core/learning-workflow.js');
const session = require('./session.js');
const cli = require('./shared/cli.js');

const USAGE = [
  'usage: maestro [-d] delegate --contract <file> --tier light|specialized|heavy [--mode write|read-only] [--cli <key>] [--model <m>] [--variant <v>] [--timeout <duration|seconds>] [--retry-note <text> | --retry-note-file <path>] [--resume] [--accept-limitation]',
  '  --timeout <duration|seconds>  duration like 30m, 1h, 1800s, or bare positive seconds like 1800 (normalized to 1800s; default 3600s)',
  '  --retry-note <text>           append retry note and previous run context to brief.md',
  '  --retry-note-file <path>      read retry note from a non-empty file and append to brief.md',
  '  --resume                      resume prior session (sessionId or codex threadId from last result.json) via --session <id>',
].join('\n');
const MODES = ['write', 'read-only'];

function parse(args) {
  const { opts: raw, positional } = cli.parseOptions(args, {
    values: ['contract', 'tier', 'mode', 'cli', 'model', 'variant', 'timeout', 'retry-note', 'retry-note-file'],
    flags: ['accept-limitation', 'resume'],
    command: 'delegate',
    usage: USAGE,
  });
  if (positional.length) throw cli.usageError('delegate', `unexpected argument "${positional[0]}"`, USAGE);
  const opts = {
    ...raw,
    mode: raw.mode === undefined ? 'write' : raw.mode,
    acceptLimitation: Boolean(raw['accept-limitation']),
    resume: Boolean(raw.resume),
  };
  delete opts['accept-limitation'];
  if (!opts.contract || !opts.tier) throw cli.usageError('delegate', undefined, USAGE);
  if (!contract.TIERS.includes(opts.tier)) {
    throw cli.usageError('delegate', `unknown tier "${opts.tier}" (expected ${contract.TIERS.join('|')})`, USAGE);
  }
  if (!MODES.includes(opts.mode)) {
    throw cli.usageError('delegate', `unknown mode "${opts.mode}" (expected ${MODES.join('|')})`, USAGE);
  }
  // --cli is checked against the engine matrix on BOTH routes (audit2 F5): a
  // native delegation never silently ignores an unsupported engine.
  if (opts.cli !== undefined) capabilities.assertSupported(opts.cli);
  return opts;
}

const list = (items) => items.map((item) => `- ${item}`).join('\n');

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function readRetryNote(opts) {
  const parts = [];
  if (opts['retry-note'] !== undefined) {
    const inline = String(opts['retry-note']).trim();
    if (!inline) throw cli.usageError('delegate', '--retry-note must be non-empty', USAGE);
    parts.push(inline);
  }
  if (opts['retry-note-file'] !== undefined) {
    const file = path.resolve(opts['retry-note-file']);
    let text;
    try {
      if (!fs.statSync(file).isFile()) throw new Error('not a file');
      text = fs.readFileSync(file, 'utf8');
    } catch {
      throw cli.usageError('delegate', `--retry-note-file ${opts['retry-note-file']}: missing or unreadable`, USAGE);
    }
    const trimmed = text.trim();
    if (!trimmed) throw cli.usageError('delegate', `--retry-note-file ${opts['retry-note-file']}: file is empty`, USAGE);
    parts.push(trimmed);
  }
  return parts.length ? parts.join('\n\n') : null;
}

function listPreviousRunDirs(taskDir) {
  if (!fs.existsSync(taskDir)) return [];
  const dirs = [];
  const current = path.join(taskDir, 'run');
  try {
    if (fs.existsSync(current) && fs.statSync(current).isDirectory()) dirs.push(current);
  } catch {
    // ignore unreadable entry
  }
  const previous = fs.readdirSync(taskDir, { withFileTypes: true })
    .filter((ent) => ent.isDirectory() && /^run-.*-previous$/.test(ent.name))
    .map((ent) => ent.name)
    .sort()
    .reverse()
    .map((name) => path.join(taskDir, name));
  dirs.push(...previous);
  return dirs;
}

function readPreviousRunContext(root, taskDir) {
  const prevDir = listPreviousRunDirs(taskDir)[0] || null;
  if (!prevDir) return null;
  const result = readJsonFile(path.join(prevDir, 'result.json'));
  const dispatchDoc = readJsonFile(path.join(prevDir, 'dispatch.json'));
  const stderrFile = path.join(prevDir, 'stderr.txt');
  const hasStderr = fs.existsSync(stderrFile);
  if (!result && !dispatchDoc && !hasStderr) return null;

  const status = (dispatchDoc && dispatchDoc.status) || (result && result.status) || 'unknown';
  const touchedFiles = [];
  const addTouched = (item) => {
    if (typeof item !== 'string') return;
    const trimmed = item.trim();
    if (trimmed && !touchedFiles.includes(trimmed)) touchedFiles.push(trimmed);
  };
  if (result && Array.isArray(result.touchedFiles)) {
    for (const item of result.touchedFiles) addTouched(item);
  }
  if (dispatchDoc && Array.isArray(dispatchDoc.out_of_scope)) {
    for (const item of dispatchDoc.out_of_scope) addTouched(item);
  }
  if (dispatchDoc && typeof dispatchDoc.actor === 'string' && dispatchDoc.actor) {
    for (const line of audit.readChanges(root)) {
      if (line && line.actor === dispatchDoc.actor && Array.isArray(line.paths)) {
        for (const item of line.paths) addTouched(item);
      }
    }
  }

  let stderrTail = [];
  if (result && Array.isArray(result.stderrTail)) {
    stderrTail = result.stderrTail.map((l) => String(l)).filter((l) => l.trim() !== '').slice(-10);
  } else if (result && typeof result.stderrTail === 'string') {
    stderrTail = result.stderrTail.split(/\r?\n/).filter((l) => l.trim() !== '').slice(-10);
  }
  if (stderrTail.length === 0 && hasStderr) {
    try {
      stderrTail = fs.readFileSync(stderrFile, 'utf8').split(/\r?\n/).filter((l) => l.trim() !== '').slice(-10);
    } catch {
      stderrTail = [];
    }
  }

  return {
    dir: prevDir,
    runRel: evidence.rel(root, prevDir),
    result,
    dispatch: dispatchDoc,
    status: String(status),
    touchedFiles,
    stderrTail,
  };
}

function resolveResumeSessionId(taskId, prevCtx, engineKey) {
  if (!prevCtx || !prevCtx.result || typeof prevCtx.result !== 'object') {
    throw runtimeError(`--resume: no previous run result.json found for task ${taskId}`);
  }
  const field = engineKey === 'codex' ? 'threadId' : 'sessionId';
  const value = prevCtx.result[field];
  if (typeof value !== 'string' || value.trim() === '') {
    throw runtimeError(
      `--resume: previous run result.json (${prevCtx.runRel}/result.json) has no ${field} for engine ${engineKey}`,
    );
  }
  return value.trim();
}

// Normalized contract domain tags: a string is one tag, an array its entries.
function domainTags(value) {
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (Array.isArray(value)) {
    return value.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim());
  }
  return [];
}

// The phase file's objective and `## Goal criteria` items: what the brief's
// "Why this task exists" section states, by path only (context economy).
function phaseWhy(root, phaseId, phase) {
  const sections = {};
  let current = null;
  let text = '';
  try {
    text = fs.readFileSync(path.join(root, phase.file), 'utf8');
  } catch {
    // The brief then points at the phase file instead of quoting it.
  }
  for (const line of text.split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) {
      current = h[1].toLowerCase();
      sections[current] = [];
    } else if (/^#\s/.test(line)) {
      current = null;
    } else if (current) {
      sections[current].push(line);
    }
  }
  const objective = (sections.objective || []).join(' ').replace(/\s+/g, ' ').trim();
  const goalCriteria = (sections['goal criteria'] || [])
    .map((line) => /^\s*[-*]\s+(.+?)\s*$/.exec(line))
    .filter(Boolean)
    .map((m) => m[1].trim());
  return { phase: phaseId, objective, goalCriteria };
}

// Concise path-only Architecture Source of Truth pointer (D-004): the setup
// directory and the documents relevant to the contract's objective, scope and
// context, never their contents. null when the architecture is not configured.
function architecturePointer(root, doc) {
  try {
    const manifest = setup.readManifest(root);
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return null;
    const haystack = [
      doc.objective,
      doc.context,
      ...(Array.isArray(doc.scope) ? doc.scope : []),
      doc.constraints,
      ...domainTags(doc.domain),
    ]
      .filter((value) => typeof value === 'string')
      .join(' ')
      .toLowerCase();
    const docs = setup.DOCS.filter((spec) => {
      const tokens = [spec.title, ...spec.topics, ...spec.domains]
        .join(' ')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((word) => word.length >= 4);
      return tokens.some((word) => new RegExp(`\\b${word}\\b`).test(haystack));
    }).map((spec) => spec.file);
    const files = docs.length ? docs : ['01-system-architecture.md'];
    return [
      '## 3a. Architecture Source of Truth',
      `Project architecture lives at \`.maestro/setup/\` (v${manifest.version || '?'}, ${manifest.mode || 'unknown mode'}, status ${manifest.status || '?'}, policy ${setup.getPolicy(root)}). Read the relevant documents by path; their contents are not inlined here.`,
      ...['INDEX.md', ...files].map((file) => `- \`.maestro/setup/${file}\``),
      '',
    ];
  } catch {
    return null;
  }
}

function renderBrief(doc, { tier, mode, reportRel, summaryRel, why, rework, retry, architecture, memory }) {
  const lines = [
    `# Brief — task ${doc.task_id} (tier ${tier}, mode ${mode})`,
    '',
    '## 0. Why this task exists',
    `Phase ${why.phase} objective: ${why.objective || 'see the phase file'}`,
    `Goal criteria served: ${why.goalCriteria.length ? why.goalCriteria.join(', ') : 'see the phase file'}`,
    `Mission goal: ${why.goalRel} (read ## Intent and ## Success criteria if a choice is not covered by the contract)`,
    '',
    '## 1. Task ID',
    doc.task_id,
    '',
    '## 2. Objective',
    doc.objective,
    '',
    '## 3. Context & References',
    doc.context,
    '',
    ...(Array.isArray(architecture) ? architecture : []),
    '## 4. Scope (allowed files)',
    doc.scope.length ? list(doc.scope) : '- none: read and analysis only, write no product files',
    '',
    '## 5. Constraints & Non-Goals',
    doc.constraints,
    '',
    '## 6. Assumptions',
    doc.assumptions,
    '',
    '## 7. Acceptance Tests / Verification Commands',
    list(doc.verification),
    '',
    '## 8. Expected Output & Evidence Path',
    doc.expected_output,
    `Write your full report to ${reportRel}.`,
    '',
    '## 9. Completion Criteria',
    list(doc.completion_criteria),
    '',
    '## 10. Relevant engineering lessons',
    ADVISORY,
    ...(memory && memory.unavailable ? ['Memory search unavailable; delegation can continue.'] :
      memory && memory.body ? [memory.body.split('\n').slice(1).join('\n')] : ['No applicable lessons found.']),
    '',
    '## Working rules (Karpathy)',
    '- State your assumptions explicitly before acting; if something is unclear, say so instead of guessing.',
    '- Choose the simplest solution that meets the objective; no speculative features or abstractions.',
    '- Make surgical changes: touch only the files in scope and only the lines the task needs.',
    '- Verify with the commands listed in section 7 and report their actual output.',
    '',
  ];
  if (rework) {
    const evidence = rework.evidence || {};
    lines.push('## Rework Instructions');
    if (rework.reason) lines.push(`- Reason: ${rework.reason}`);
    if (rework.contractReplaced) {
      lines.push(`- The contract was replaced since the rework (revision ${rework.revision}); follow the new contract.`);
    } else {
      if (evidence.review) lines.push(`- Review to address: \`${evidence.review}\`; fix every finding marked blocking.`);
      if (evidence.verify && evidence.verify_overall !== 0) lines.push(`- Failed verification: \`${evidence.verify}\`.`);
      if (evidence.diff) lines.push(`- Your previous diff: \`${evidence.diff}\`; it is still in the working tree, so change it rather than starting over.`);
    }
    lines.push('');
  }
  if (retry && (retry.note || retry.hasPrev)) {
    lines.push('## Retry Context');
    if (retry.hasPrev) {
      lines.push(`- Previous run: \`${retry.runRel}/\``);
      lines.push(`- Previous status: ${retry.status || 'unknown'}`);
      if (retry.touchedFiles && retry.touchedFiles.length) {
        lines.push(`- Touched files: ${retry.touchedFiles.join(', ')}`);
      }
      if (retry.stderrTail && retry.stderrTail.length) {
        lines.push('- Stderr tail:');
        for (const line of retry.stderrTail) lines.push(`  - ${line}`);
      }
    }
    if (retry.note) {
      lines.push('- Retry note:');
      lines.push(retry.note);
    }
    lines.push('');
  }
  lines.push(
    '## Report format',
    `Write the full report to ${reportRel} with these sections:`,
    '- Changes: each file changed and why (file:line where useful)',
    '- Verification: each section-7 command, its actual exit code and the last lines of output',
    '- Assumptions made: anything you decided that the contract did not state',
    '- Deviations and open issues: anything not done, out of scope, or uncertain',
    `Write a summary of at most 20 lines to ${summaryRel}, then reply with that summary only.`,
    '',
    '## Reply',
    `Put the full report in ${reportRel}; reply with the summary from ${summaryRel} (at most 20 lines).`,
    'If your host does not let you write that file (some hosts tell a subagent to return findings as text), reply with the full report instead; the orchestrator saves your reply verbatim at that path.',
    '',
  );
  return lines.join('\n');
}

function run(ctx) {
  const opts = parse(ctx.rest || []);
  const retryNote = readRetryNote(opts);
  const timeout = opts.timeout !== undefined ? dispatch.normalizeTimeout(opts.timeout) : undefined;
  const root = paths.projectRoot();
  // ADR-009 (D-001): -d is the owner's terminal act only. An agent attempting
  // -d when the trusted owner setting is not already on is refused before any
  // contract, state or evidence work. The persistent setting (and its
  // hash-chained DELEGATION_ENABLED event) is recorded only once the plan gate
  // accepts the delegation, so a refused dispatch changes nothing.
  const enabling = Boolean(ctx.flags && ctx.flags.delegate) && !session.settingEnabled(root);
  if (enabling) requireOwnerTerminal('maestro -d');
  const { state: current } = state.load(root);

  const file = path.resolve(opts.contract);
  if (!fs.existsSync(file)) throw cli.usageError('delegate', `--contract ${opts.contract}: no such file`);
  const doc = contract.validate(contract.readContract(file), opts.tier);
  const registry = phases.load(root);
  const task = phases.getTask(registry, doc.task_id);
  if (task.contract && task.contract.sha256 !== sha256(fs.readFileSync(file))) {
    throw gateError('CONTRACT_INVALID', `${opts.contract} differs from the contract registered for task ${task.id} (${task.contract.path})`);
  }
  const phase = phases.getPhase(registry, task.phase);
  tiers.assertPlanGate(current, opts.tier, doc, { phaseId: task.phase, phaseStatus: phase.status });
  // D-002: architecture compliance blocks only under the opt-in strict
  // policy; the advisory default never blocks delegation.
  if (setup.getPolicy(root) === 'strict') {
    const scopes = Array.isArray(doc.scope) ? doc.scope.filter((p) => typeof p === 'string') : [];
    const domains = domainTags(doc.domain);
    if (scopes.length === 0 && domains.length === 0) setup.verifySetup(root, {});
    else if (domains.length === 0) for (const scope of scopes) setup.verifySetup(root, { scope });
    else if (scopes.length === 0) for (const domain of domains) setup.verifySetup(root, { task: domain });
    else for (const scope of scopes) for (const domain of domains) setup.verifySetup(root, { scope, task: domain });
  }
  if (enabling) session.enableOwner(root);

  const cliMode = Boolean(ctx.flags && ctx.flags.delegate) || session.delegationEnabled(root);
  // With -d coding belongs to a CLI implementer: a native contract may write
  // test files only (light tests under the main agent's direction).
  const code = cliMode && opts.tier !== 'heavy' ? (doc.scope || []).filter((p) => !isTestPath(p)) : [];
  if (code.length) {
    throw gateError(
      'CLI_REQUIRED',
      `CLI delegation is on (-d): a ${opts.tier} task may write test files only, and ${code.join(', ')} is code. Send the coding through a CLI implementer: maestro delegate --contract ${opts.contract} --tier heavy (never add -d yourself; the owner has turned CLI delegation on)`,
    );
  }
  const route = tiers.route(opts.tier, cliMode);
  const plan = route.executor === 'cli' ? dispatch.prepare(root, opts) : null;
  if (opts.resume && !plan) {
    throw cli.usageError('delegate', '--resume requires CLI delegation (-d)', USAGE);
  }

  const dir = evidence.taskDir(root, task.phase, task.id);
  const prevRun = readPreviousRunContext(root, dir);
  const resumeSessionId = opts.resume ? resolveResumeSessionId(task.id, prevRun, plan.key) : null;
  const retry = prevRun || retryNote
    ? {
        hasPrev: Boolean(prevRun),
        runRel: prevRun ? prevRun.runRel : null,
        status: prevRun ? prevRun.status : null,
        touchedFiles: prevRun ? prevRun.touchedFiles : [],
        stderrTail: prevRun ? prevRun.stderrTail : [],
        note: retryNote,
      }
    : null;
  const briefFile = path.join(dir, 'brief.md');
  const reportRel = evidence.rel(root, evidence.reportPath(root, task.phase, task.id));
  const summaryRel = evidence.rel(root, path.join(dir, 'summary.md'));
  const why = { ...phaseWhy(root, task.phase, phase), goalRel: evidence.rel(root, paths.goalPath(root)) };
  // Cite the rework evidence only while the registered contract is the one the
  // round reviewed: `task recontract` makes it stale (M2).
  const roundEvidence = task.rework_evidence || null;
  const rework =
    task.status === 'rework'
      ? {
          reason: task.rework_reason || null,
          evidence: roundEvidence || {},
          contractReplaced:
            Boolean(roundEvidence && roundEvidence.contract) &&
            roundEvidence.contract !== (task.contract || {}).sha256,
          revision: task.contract_revision || 0,
        }
      : null;
  const memory = briefMemory(root, doc);
  evidence.storeContent(
    root,
    briefFile,
    renderBrief(doc, {
      tier: opts.tier,
      mode: opts.mode,
      reportRel,
      summaryRel,
      why,
      rework,
      retry,
      architecture: architecturePointer(root, doc),
      memory,
    }),
  );
  recordBrief(root, memory, task.id, (task.contract || {}).sha256, task.attempt);
  evidence.store(root, file, path.join(dir, 'contract.json'));
  if (task.status !== 'delegated') {
    const baselineTree = review.captureBaselineTree(root);
    phases.mutate(
      root,
      (store) => {
        const record = store.tasks[task.id];
        if (!record) phases.getTask(store, task.id);
        const from = record.status;
        if (from === 'delegated') return phases.NO_SAVE;
        if (!phases.TASK_NEXT[from].includes('delegated')) {
          throw gateError('ILLEGAL_TRANSITION', `task ${task.id}: ${from} -> delegated is not an allowed transition`);
        }
        // A reviewed task delegated again (R7): its old review predates the new work.
        if (from === 'reviewed') record.review = {};
        if (baselineTree) record.baseline_tree = baselineTree;
        else delete record.baseline_tree;
        record.status = 'delegated';
        return { from, phase: record.phase };
      },
      'TASK_STATUS',
      (_store, res) => ({ task: task.id, phase: res.phase, from: res.from, to: 'delegated', reason: `tier ${opts.tier} via ${route.executor}` }),
    );
  }

  if (plan) {
    return dispatch.dispatch(root, task, {
      brief: briefFile,
      plan,
      timeout,
      scope: doc.scope || [],
      mode: opts.mode,
      resumeSessionId,
    });
  }

  const lines = [
    `maestro: task ${task.id} (phase ${task.phase}) delegated — tier ${opts.tier}, native subagent, mode ${opts.mode}`,
    `subagent: ${route.subagent}`,
    `brief: ${evidence.rel(root, briefFile)}`,
    `contract: ${evidence.rel(root, path.join(dir, 'contract.json'))}`,
    `launch: start the ${opts.tier} subagent with the brief above as its instructions`,
    'context: pass the brief path only, with fork_turns="none" when available. Do not forward the parent history.',
    `the subagent must write its full report to ${reportRel} and reply with a summary of at most 20 lines`,
    `then: maestro task returned ${task.id} --report ${reportRel} (task accept refuses NOT_DELEGATED without it)`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

module.exports = { name: 'delegate', run, renderBrief, usage: USAGE };
