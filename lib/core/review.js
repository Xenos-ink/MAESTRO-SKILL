'use strict';

// P4 — the review gate (master mission §6.3 tasks, §7/P4). The CLI produces
// every artifact itself; nothing is taken from the implementer's report:
//   diff         `git diff` run in the project root, plus a new-file hunk per
//                untracked file in the contract scope -> diff.patch + sha256
//   verify       contract field 7 commands run with the system shell, cwd =
//                project root -> verify.log (evidence.js format) + exit codes
//   independent  a reviewer other than the contract's implementer -> review.md
// Required task artifacts depend on effort.effective(root): `max` requires
// diff + verify + independent; `high`, `medium`, and `low` require diff +
// verify (independent optional per task, checked at phase/group/final review).
// `task accept` needs the required artifacts (REVIEW_INCOMPLETE), a passing
// verify log (VERIFY_FAILED) and a task that came back from a delegation — the
// `returned` record set only by phases.markReturned (NOT_DELEGATED, Track S2
// N11). Once the required artifacts are recorded the task moves to reviewed.
// Every step (diff, verify, independent, accept) runs only while the mission
// is executing and the task's phase is in_progress (M2, PLAN_NOT_APPROVED;
// the state is checked before the task lookup).

const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const audit = require('./audit.js');
const effort = require('./effort.js');
const evidence = require('./evidence.js');
const { gateError } = require('./history.js');
const { withLock } = require('./lock.js');
const paths = require('./paths.js');
const phases = require('./phases.js');
const state = require('./state.js');

const ARTIFACTS = ['diff', 'verify', 'independent'];
const TASK_ARTIFACTS_BASE = ['diff', 'verify'];
const PHASE_REVIEW_STATUSES = ['in_progress', 'evidence_collected', 'under_review'];
const MAX_BUFFER = 256 * 1024 * 1024;

function requiredArtifacts(root) {
  return effort.effective(root) === 'max' ? ARTIFACTS : TASK_ARTIFACTS_BASE;
}

// Loads a task for a review step or acceptance (`why`), applying the M2
// planning gate; an accepted task is never re-reviewed.
function openTask(root, id, why) {
  const { state: current } = state.load(root);
  phases.assertWorkOpen(current, why);
  const store = phases.load(root);
  const task = phases.getTask(store, id);
  phases.assertWorkOpen(current, why, task.phase, (store.phases[task.phase] || {}).status);
  if (task.status === 'accepted') throw gateError('ILLEGAL_TRANSITION', `task ${id} is already accepted`);
  return { store, task, dir: evidence.taskDir(root, task.phase, id) };
}

// Stores one review record atomically under the project lock; moves the task
// to reviewed when the effort-required artifacts exist.
function saveReview(root, _store, id, kind, recordObj) {
  return withLock(root, () => {
    const store = phases.mutate(
      root,
      (s) => {
        const task = s.tasks[id];
        if (!task) phases.getTask(s, id);
        if (task.status === 'accepted') {
          throw gateError('ILLEGAL_TRANSITION', `task ${id} is already accepted`);
        }
        task.review = { ...task.review, [kind]: recordObj };
        return s;
      },
      'TASK_REVIEW',
      (s) => {
        const task = s.tasks[id];
        return { task: id, phase: task.phase, kind, path: recordObj.path, sha256: recordObj.sha256 };
      },
    );
    const task = store.tasks[id];
    const needed = requiredArtifacts(root);
    if (task.status !== 'reviewed' && needed.every((k) => task.review[k])) {
      phases.setTaskStatus(root, store, id, 'reviewed', `${needed.join(', ')} review recorded`);
    }
    return store;
  });
}

// The task's contract, refusing one that changed since `task add`.
function storedContract(root, task) {
  if (!evidence.intact(root, task.contract)) {
    throw gateError('TAMPER_DETECTED', `${task.contract.path} changed since "maestro task add"`);
  }
  return JSON.parse(fs.readFileSync(path.join(root, task.contract.path), 'utf8'));
}

// Runs git in the project root (no optional index-refresh writes), hardened
// like the audit (audit.gitSpawn: no replace refs, no fsmonitor, no hooks, no
// system config); `okCodes` lists the accepted exit codes.
// Ignore ambient Git configuration and redirection for review subprocesses.
function reviewEnv(internalGit = true) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  return { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    ...(internalGit ? { GIT_NO_REPLACE_OBJECTS: '1' } : {}) };
}

function reviewGit(root, args, options = {}) {
  const { indexFile, ...spawnOptions } = options;
  return spawnSync(paths.gitExecutable(), [
    '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'core.hooksPath=/dev/null',
    '--no-pager', ...args,
  ], { maxBuffer: MAX_BUFFER, ...spawnOptions, cwd: root,
    env: { ...reviewEnv(), ...(indexFile ? { GIT_INDEX_FILE: indexFile } : {}) }, shell: false });
}

function assertGitContext(root) {
  let gitDir;
  try { gitDir = fs.lstatSync(path.join(root, '.git')); } catch { /* rejected below */ }
  if (!gitDir || !gitDir.isDirectory() || gitDir.isSymbolicLink()) {
    throw gateError('VERIFY_FAILED', 'review requires a local Git directory without redirection');
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^GIT_/i.test(key) || !value) continue;
    if (/^GIT_(CONFIG_NOSYSTEM|TEMPLATE_DIR|TERMINAL_PROMPT)$/i.test(key)) continue;
    if (/^GIT_CONFIG_GLOBAL$/i.test(key) && (value === (process.platform === 'win32' ? 'NUL' : '/dev/null') || !fs.existsSync(value))) continue;
    if (/^GIT_PAGER$/i.test(key) && value === 'cat') continue;
    if (/^GIT_NO_REPLACE_OBJECTS$/i.test(key) && value === '1') continue;
    throw gateError('VERIFY_FAILED', 'Git environment overrides are not supported for review');
  }
  const top = reviewGit(root, ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (top.status !== 0 || paths.norm(top.stdout.trim()) !== paths.norm(root)) {
    throw gateError('VERIFY_FAILED', 'review requires the project Git worktree');
  }
  const config = reviewGit(root, ['config', '--get-regexp', '^(core\\.worktree|diff\\..*\\.textconv|diff\\.external|filter\\..*\\.(clean|process))$'], { encoding: 'utf8' });
  if (config.status !== 1) throw gateError('VERIFY_FAILED', 'Git worktree redirection and diff or filter drivers are unsupported for review');
}

function git(root, args, okCodes = [0], indexFile) {
  const res = reviewGit(root, ['--no-optional-locks', ...args], { indexFile });
  if (res.error || !okCodes.includes(res.status)) {
    const why = res.error ? res.error.message : String(res.stderr).trim();
    throw new Error(`git ${args[0]} failed in ${root}: ${why}`);
  }
  return res.stdout;
}

// The CLI actors of the runs of the accepted tasks: a file an accepted task
// created is explained and is not listed again by every later task.
function acceptedActors(root, store) {
  const actors = new Set();
  for (const [id, task] of Object.entries((store && store.tasks) || {})) {
    if (task.status !== 'accepted') continue;
    const dir = evidence.taskDir(root, task.phase, id);
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        const rec = JSON.parse(fs.readFileSync(path.join(dir, entry.name, 'dispatch.json'), 'utf8'));
        if (rec && typeof rec.actor === 'string') actors.add(rec.actor);
      } catch {
        // no dispatch.json in this directory
      }
    }
  }
  return actors;
}

// The untracked paths outside the contract scope that a CLI run touched and
// that no owner attribution and no accepted task explains. A file no run
// touched (the owner's own notes) is not the executor's business and stays
// out of the patch.
function unexplained(root, store, scope, untracked) {
  const actors = acceptedActors(root, store);
  const lines = audit.readChanges(root);
  const out = [];
  for (const rel of untracked) {
    if (phases.inScope(rel, scope)) continue;
    const touched = lines.some((l) => l.tool === 'delegate' && Array.isArray(l.paths) && l.paths.includes(rel));
    if (!touched) continue;
    const sha = audit.contentSha(path.join(root, rel));
    const explained = lines.some(
      (l) => l.sha256 && l.sha256[rel] === sha && (l.actor === 'owner' || actors.has(l.actor)),
    );
    if (!explained) out.push(rel);
  }
  return out;
}

const TREE_SHA = /^[0-9a-f]{40,64}$/i;

// Runs git with GIT_INDEX_FILE pointed at a temporary index path so the
// repository's real index and working tree are never modified.
function gitWithIndex(root, tmpIndex, args, okCodes = [0]) {
  return git(root, args, okCodes, tmpIndex);
}

// Stages the current state (excluding .maestro/) into a temporary index in
// os.tmpdir() and returns the `git write-tree` SHA, or null if not a git repo
// or git fails. When opts.untrackedScope is provided, only tracked changes
// (add -u) plus in-scope untracked files are added.
function captureTree(root, opts = {}) {
  const probe = audit.gitSpawn(['--no-optional-locks', 'rev-parse', '--git-path', 'index'], root, {
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER,
  });
  if (probe.error || probe.status !== 0) return null;
  const indexRel = String(probe.stdout || '').trim();
  if (!indexRel) return null;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-tree-'));
  const tmpIndex = path.join(tmpDir, 'index');
  try {
    const realIndex = path.resolve(root, indexRel);
    if (fs.existsSync(realIndex)) fs.copyFileSync(realIndex, tmpIndex);
    if (Array.isArray(opts.untrackedScope)) {
      const tracked = String(gitWithIndex(root, tmpIndex, ['ls-files', '-z']));
      if (tracked !== '') {
        gitWithIndex(root, tmpIndex, ['add', '-u', '--', '.', ':(exclude).maestro']);
      }
      const inScopeUntracked = (opts.untracked || []).filter((r) => phases.inScope(r, opts.untrackedScope));
      const CHUNK = 100;
      for (let i = 0; i < inScopeUntracked.length; i += CHUNK) {
        const specs = inScopeUntracked.slice(i, i + CHUNK).map((r) => `:(literal)${r}`);
        gitWithIndex(root, tmpIndex, ['add', '--', ...specs]);
      }
    } else {
      gitWithIndex(root, tmpIndex, ['add', '-A', '--', '.', ':(exclude).maestro']);
    }
    gitWithIndex(root, tmpIndex, ['rm', '-rf', '--cached', '--ignore-unmatch', '-q', '--', '.maestro']);
    const sha = String(gitWithIndex(root, tmpIndex, ['write-tree'])).trim();
    return TREE_SHA.test(sha) ? sha : null;
  } catch {
    return null;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function captureBaselineTree(root) {
  return captureTree(root);
}

// Tracked changes (`git diff`) plus one new-file hunk per untracked file inside
// the contract scope (`git diff --no-index /dev/null <file>`); untracked files
// outside the scope and under .maestro/ are left out of the hunks. When the
// task has a captured `baseline_tree` and `opts.againstHead` is not set, diffs
// `baseline_tree` against a temporary write-tree of the current state (so
// staged, committed, working-tree, and in-scope untracked edits are isolated
// to this task). The patch also names, as comments, the out-of-scope paths the
// delegated runs touched (the task record's out_of_scope set) and the untracked
// paths outside the scope that a run touched and that no owner or accepted task
// explains. Neither the index nor the working tree is touched.
function diff(root, id, opts = {}) {
  const { store, task, dir } = openTask(root, id, 'review diff');
  const scope = storedContract(root, task).scope || [];
  assertGitContext(root);
  const snapshot = evidence.correctionSnapshot(root, scope);
  const flags = ['--no-color', '--no-ext-diff', '--no-textconv', '--binary'];
  const untracked = String(git(root, ['ls-files', '--others', '--exclude-standard', '-z']))
    .split('\0')
    .filter((rel) => rel !== '' && rel !== '.maestro' && !rel.startsWith('.maestro/'))
    .sort();
  const chunks = [];
  if (!opts.againstHead && task.baseline_tree) {
    const currentTree = captureTree(root, { untrackedScope: scope, untracked });
    if (!currentTree) throw new Error(`failed to capture current git tree in ${root}`);
    const excludeArgs = untracked
      .filter((r) => !phases.inScope(r, scope))
      .map((r) => `:(top,exclude,literal)${r}`);
    const pathArgs = excludeArgs.length ? ['--', '.', ...excludeArgs] : [];
    chunks.push(git(root, ['diff', ...flags, task.baseline_tree, currentTree, ...pathArgs]));
  } else {
    const baseRef = opts.againstHead && audit.gitHead(root) ? ['HEAD'] : [];
    chunks.push(git(root, ['diff', ...flags, ...baseRef]));
    for (const rel of untracked.filter((r) => phases.inScope(r, scope))) {
      chunks.push(git(root, ['diff', '--no-index', ...flags, '--', '/dev/null', rel], [0, 1]));
    }
  }
  const flagged = phases.taskOutOfScope(task).map((e) => e.path);
  const outside = unexplained(root, store, scope, untracked).filter((rel) => !flagged.includes(rel));
  const notes = [];
  if (flagged.length) {
    notes.push('# OUT_OF_SCOPE paths a delegated run touched (outside contract scope or under --mode read-only):');
    notes.push(...flagged.map((rel) => `# ${rel}`));
  }
  if (outside.length) {
    if (notes.length) notes.push('');
    notes.push('# untracked paths outside the contract scope that a run touched and no owner or accepted task explains:');
    notes.push(...outside.map((rel) => `# ${rel}`));
  }
  if (notes.length) chunks.push(Buffer.from(`${notes.join('\n')}\n`));
  const rec = evidence.storeContent(root, path.join(dir, 'diff.patch'), Buffer.concat(chunks));
  if (snapshot !== evidence.correctionSnapshot(root, scope)) throw gateError('VERIFY_FAILED', 'correction changed during diff');
  rec.snapshot = snapshot;
  rec.run = crypto.randomUUID();
  rec.binding = taskBinding(task);
  saveReview(root, store, id, 'diff', rec);
  return rec;
}

// Runs every verification command; returns the stored record with
// {overall, exits: [{command, code}], failures: [{command, code, stderrTail}]}.
function verify(root, id) {
  const { task, dir } = openTask(root, id, 'review verify');
  assertGitContext(root);
  const contract = storedContract(root, task);
  // Direct Git commands must use the reviewed worktree and default rendering.
  // Arbitrary contract programs remain trusted executable code.
  for (const command of contract.verification) {
    if (/\bGIT_[A-Z_]+\s*=/i.test(command) ||
        (/\bgit(?:\.exe)?\s/i.test(command) &&
         /(?:\s-[Cc](?:\s|[^A-Za-z])|--(?:git-dir|work-tree|textconv|ext-diff)(?:[=\s]|$))/i.test(command))) {
      throw gateError('VERIFY_FAILED', 'verification cannot redirect Git or enable external diff conversion');
    }
  }
  const snapshot = evidence.correctionSnapshot(root, contract.scope);
  const { overall, text, results } = evidence.runCommands(root, contract.verification, { env: reviewEnv(false), shell: contract.verification_shell });
  if (snapshot !== evidence.correctionSnapshot(root, contract.scope)) {
    throw gateError('VERIFY_FAILED', 'correction changed during verification');
  }
  // The run can take long: save into the store as it is now, not the copy
  // read before the run (other maestro commands may have run meanwhile).
  const { store } = openTask(root, id, 'review verify');
  const rec = {
    ...evidence.storeContent(root, path.join(dir, 'verify.log'), text),
    overall,
    snapshot,
    run: crypto.randomUUID(),
    binding: taskBinding(task),
    exits: results.map(({ command, code }) => ({ command, code })),
  };
  saveReview(root, store, id, 'verify', rec);
  if (overall !== 0) {
    require('./learning-workflow.js').captureFailure(root, task, rec.sha256, task.attempt || 1, rec.run);
  }
  return { ...rec, failures: results.filter((r) => r.code !== 0) };
}

// A return is bound to the exact contract and delegation attempt.
function taskBinding(task) {
  return evidence.digest({ task: task.id, contract: task.contract.sha256,
    revision: task.contract_revision || 0, attempt: task.attempt || 0, returned: task.returned || null });
}

function reviewContext(root, task) {
  assertGitContext(root);
  const contract = storedContract(root, task);
  const r = task.review || {};
  if (!['returned', 'reviewed', 'accepted'].includes(task.status) || !task.returned || !task.attempt || task.returned.contract !== task.contract.sha256 ||
      task.returned.attempt !== task.attempt || !r.diff || !r.verify ||
      !evidence.intact(root, r.diff) || !evidence.intact(root, r.verify) ||
      r.verify.overall !== 0 || !evidence.verifyLogPassed(fs.readFileSync(path.join(root, r.verify.path), 'utf8'))) {
    throw gateError('REVIEW_INCOMPLETE', 'a current returned task and passing verification are required');
  }
  const binding = taskBinding(task);
  const snapshot = evidence.correctionSnapshot(root, contract.scope);
  if (r.diff.binding !== binding || r.verify.binding !== binding ||
      r.diff.snapshot !== snapshot || r.verify.snapshot !== snapshot) {
    throw gateError('REVIEW_INCOMPLETE', 'the task or raw correction changed after verification');
  }
  const implementer = contract.implementer;
  if (typeof implementer !== 'string' || !implementer.trim() || task.implementer !== implementer ||
      (task.returned.via === 'native' && !evidence.intact(root, task.returned.report)) ||
      !['native', 'cli'].includes(task.returned.via)) {
    throw gateError('REVIEW_INCOMPLETE', 'a current implementer and intact return are required');
  }
  if (task.returned.via === 'cli') {
    const expected = evidence.rel(root, path.join(evidence.taskDir(root, task.phase, task.id), 'run'));
    let dispatch;
    try { dispatch = JSON.parse(fs.readFileSync(path.join(root, expected, 'dispatch.json'), 'utf8')); }
    catch { throw gateError('REVIEW_INCOMPLETE', 'the CLI return is missing'); }
    if (task.returned.run !== expected || dispatch.status !== 'completed' ||
        dispatch.actor !== task.returned.actor) throw gateError('REVIEW_INCOMPLETE', 'the CLI return is stale');
  }
  return { binding, snapshot, implementer, diff: r.diff.sha256, verify: r.verify.sha256,
    diffRun: r.diff.run, verifyRun: r.verify.run };
}

// An optional brief identifies the report and the correction to review.
function request(root, id) {
  const { store, task, dir } = openTask(root, id, 'review request');
  const context = reviewContext(root, task);
  const requestId = crypto.randomUUID();
  const report = evidence.rel(root, path.join(dir, `reviewer-${requestId}.md`));
  const brief = evidence.rel(root, path.join(dir, `review-request-${requestId}.md`));
  const record = { ...context, requestId, report, brief, auditOffset: audit.readChanges(root).length };
  const disposition = { requestId, diffSha256: context.diff, verifySha256: context.verify,
    snapshotSha256: context.snapshot, disposition: 'approved', unresolvedCritical: 0 };
  evidence.storeContent(root, path.join(root, brief), [
    '# Independent review', '', `Review task ${id} independently. Inspect the raw files in the contract scope,`,
    `the contract, diff and verification log under ${evidence.rel(root, dir)}/.`,
    'Do not change project files. Write only the review report at the path below.',
    `Report: ${report}`, 'Include findings and a Verdict: pass or Verdict: fail line. For approval include this exact line after reviewing:',
    `Learning-Review: ${JSON.stringify(disposition)}`,
    'For requested changes set disposition to changes_requested and unresolvedCritical to the count of blocking findings.',
    'Return to the orchestrator after writing the report.', '',
  ].join('\n'));
  // A new request supersedes the previous independent review, even when the
  // correction and verification are unchanged.
  delete store.tasks[id].review.independent;
  store.tasks[id].review_request = record;
  phases.save(root, store, 'TASK_REVIEW_REQUEST', { task: id, requestId, binding: context.binding, snapshot: context.snapshot });
  return record;
}

function requestedReview(root, task, report) {
  const req = task.review_request;
  if (!req || report !== req.report) return null;
  const context = reviewContext(root, task);
  if (Object.keys(context).some((key) => context[key] !== req[key])) return null;
  let disposition;
  try {
    const lines = fs.readFileSync(path.join(root, report), 'utf8').split(/\r?\n/).filter((line) => line.startsWith('Learning-Review: '));
    if (lines.length !== 1) return null;
    disposition = JSON.parse(lines[0].slice('Learning-Review: '.length));
  } catch { return null; }
  if (!disposition || disposition.requestId !== req.requestId || disposition.diffSha256 !== context.diff ||
      disposition.verifySha256 !== context.verify || disposition.snapshotSha256 !== context.snapshot ||
      !['approved', 'changes_requested'].includes(disposition.disposition) ||
      !Number.isSafeInteger(disposition.unresolvedCritical) || disposition.unresolvedCritical < 0) return null;
  return { ...context, requestId: req.requestId, disposition: disposition.disposition,
    unresolvedCritical: disposition.unresolvedCritical };
}

// Ordinary named review binds the recorded report to the current correction.
// Names are self-declared and cannot authenticate reviewer identity.
function currentNamedReview(root, task, report, reportSha) {
  const context = reviewContext(root, task);
  const review = task.review.independent;
  const reviewer = review && review.reviewer;
  if (!review || !evidence.intact(root, review) || review.path !== report || review.sha256 !== reportSha ||
      typeof reviewer !== 'string' || !reviewer.trim() ||
      reviewer.trim().toLowerCase() === context.implementer.trim().toLowerCase() ||
      review.binding !== context.binding || review.snapshot !== context.snapshot ||
      review.diffRun !== context.diffRun || review.verifyRun !== context.verifyRun) {
    throw gateError('REVIEW_INCOMPLETE', 'a current distinct named review is required');
  }
  return { ...context, actor: reviewer };
}

function independent(root, id, reviewer, report) {
  const { store, task, dir } = openTask(root, id, 'review independent');
  const implementer = storedContract(root, task).implementer;
  if (implementer && implementer.trim().toLowerCase() === reviewer.trim().toLowerCase()) {
    throw gateError('REVIEWER_NOT_INDEPENDENT', `reviewer "${reviewer}" is the implementer of task ${id}; an independent reviewer is required`);
  }
  const reportRel = evidence.rel(root, path.resolve(report));
  const provenance = requestedReview(root, task, reportRel);
  if (task.review_request && (reportRel !== task.review_request.report || !provenance)) {
    throw gateError('REVIEWER_NOT_INDEPENDENT', 'the requested review report does not match the current request');
  }
  const rec = { ...evidence.store(root, report, path.join(dir, 'review.md')),
    reviewer,
    ...(provenance ? { attribution: provenance } : {}),
    ...(task.review.diff && task.review.verify ? {
      binding: taskBinding(task), snapshot: task.review.verify.snapshot,
      diffRun: task.review.diff.run, verifyRun: task.review.verify.run,
    } : {}) };
  saveReview(root, store, id, 'independent', rec);
  // A named review can be recorded for other gate purposes without being
  // sufficient to confirm a lesson. Recheck the current artifacts and verdict.
  try {
    const current = phases.getTask(phases.load(root), id);
    const context = currentNamedReview(root, current, rec.path, rec.sha256);
    const contract = storedContract(root, current);
    if (!Array.isArray(contract.scope) || !contract.scope.length || !Array.isArray(contract.verification) ||
        !contract.verification.length || contract.verification.length > 32 ||
        contract.verification.some((command) => typeof command !== 'string' || !command.trim())) {
      throw new Error('incomplete learning review');
    }
    const reportText = fs.readFileSync(path.join(root, rec.path), 'utf8');
    const history = require('./history.js');
    const lines = history.verifyIntegrity(root, history.readStateFile(root));
    let previous = 0;
    for (const kind of ['diff', 'verify', 'independent']) {
      const entry = [...lines].reverse().find((line) => line.type === 'TASK_REVIEW' &&
        line.data && line.data.task === id && line.data.kind === kind);
      if (!entry || entry.seq <= previous || entry.data.path !== current.review[kind].path ||
          entry.data.sha256 !== current.review[kind].sha256) throw new Error('stale review');
      previous = entry.seq;
    }
    if (context.implementer.trim().toLowerCase() !== 'owner' &&
        require('./learning-cli.js').reportVerdictMatches(reportText, 'pass')) {
      require('./learning-workflow.js').confirmFailure(root, current, { ...context, reviewSha: rec.sha256 });
    }
  } catch {
    // An incomplete or stale review never confirms a lesson or blocks review.
  }
  return rec;
}

// Refuses REVIEWER_NOT_INDEPENDENT if reviewer matches any task implementer
// across phaseIds.
function assertReviewerIndependent(root, store, phaseIds, reviewer, label) {
  const target = reviewer.trim().toLowerCase();
  const phaseSet = new Set(phaseIds);
  for (const [tid, task] of Object.entries(store.tasks || {})) {
    if (!phaseSet.has(task.phase)) continue;
    const implementer = storedContract(root, task).implementer || task.implementer;
    if (implementer && implementer.trim().toLowerCase() === target) {
      throw gateError(
        'REVIEWER_NOT_INDEPENDENT',
        `reviewer "${reviewer}" is the implementer of task ${tid} in phase ${task.phase}; an independent reviewer is required for ${label}`,
      );
    }
  }
}

// Records a phase-level independent review while executing (phase in
// in_progress, evidence_collected, or under_review).
function reviewPhase(root, phaseId, reviewer, report) {
  const { state: current } = state.load(root);
  phases.assertWorkOpen(current, 'review phase');
  return withLock(root, () => {
    const store = phases.load(root);
    const phase = phases.getPhase(store, phaseId);
    if (!PHASE_REVIEW_STATUSES.includes(phase.status)) {
      throw gateError(
        'ILLEGAL_TRANSITION',
        `phase ${phaseId} is ${phase.status}; phase review is allowed only in ${PHASE_REVIEW_STATUSES.join(', ')}`,
      );
    }
    assertReviewerIndependent(root, store, [phaseId], reviewer, `phase ${phaseId}`);
    const rec = { ...evidence.store(root, report, path.join(evidence.phaseDir(root, phaseId), 'phase-review.md')), reviewer };
    phases.mutate(
      root,
      (s) => {
        const p = phases.getPhase(s, phaseId);
        if (!PHASE_REVIEW_STATUSES.includes(p.status)) {
          throw gateError(
            'ILLEGAL_TRANSITION',
            `phase ${phaseId} is ${p.status}; phase review is allowed only in ${PHASE_REVIEW_STATUSES.join(', ')}`,
          );
        }
        p.review = rec;
        return s;
      },
      'PHASE_REVIEW',
      { phase: phaseId, reviewer: rec.reviewer, path: rec.path, sha256: rec.sha256 },
    );
    return rec;
  });
}

// Records a group-level independent review while executing when at least one
// phase belongs to `group` (even if a sibling phase is still pending).
function reviewGroup(root, group, reviewer, report) {
  if (!phases.GROUP_ID.test(group)) {
    throw state.usageError(
      `maestro review group: invalid review group "${group}" (must start with a letter or digit and contain only letters, digits, ., _ or -)`,
    );
  }
  const { state: current } = state.load(root);
  phases.assertWorkOpen(current, 'review group');
  return withLock(root, () => {
    const store = phases.load(root);
    const groupIds = Object.entries(store.phases || {})
      .filter(([, p]) => p && p.review_group === group)
      .map(([id]) => id);
    if (groupIds.length === 0) {
      throw gateError('REVIEW_INCOMPLETE', `no phase belongs to review group "${group}"`);
    }
    if (groupIds.every((id) => store.phases[id].status === 'accepted')) {
      throw gateError('ILLEGAL_TRANSITION', `review group "${group}": all phases are already accepted`);
    }
    assertReviewerIndependent(root, store, groupIds, reviewer, `group "${group}"`);
    const dest = path.join(paths.maestroDir(root), 'evidence', 'groups', group, 'review.md');
    const rec = { ...evidence.store(root, report, dest), reviewer, phases: groupIds };
    phases.mutate(
      root,
      (s) => {
        const nextGroups = { ...(s.group_reviews || {}) };
        nextGroups[group] = rec;
        s.group_reviews = nextGroups;
        return s;
      },
      'GROUP_REVIEW',
      { group, phases: groupIds, reviewer: rec.reviewer, path: rec.path, sha256: rec.sha256 },
    );
    return rec;
  });
}

// reviewed -> accepted, only with all effort-required intact artifacts and verify passed.
function accept(root, id) {
  return withLock(root, () => {
    const { store, task } = openTask(root, id, 'task accept');
    const review = task.review || {};
    const missing = requiredArtifacts(root).filter((k) => !evidence.intact(root, review[k]));
    if (missing.length) {
      throw gateError('REVIEW_INCOMPLETE', `task ${id} is missing review artifact(s): ${missing.join(', ')} (run "maestro review ${missing[0]} ${id}")`);
    }
    const log = fs.readFileSync(path.join(root, review.verify.path), 'utf8');
    if (!evidence.verifyLogPassed(log)) {
      throw gateError('VERIFY_FAILED', `task ${id}: ${review.verify.path} records a non-zero exit; fix and re-run "maestro review verify ${id}" or "maestro task rework ${id}"`);
    }
    if (!task.returned) {
      throw gateError(
        'NOT_DELEGATED',
        `task ${id} never came back from a delegation; run "maestro delegate --contract <file> --tier <tier>", then (native route) "maestro task returned ${id} --report <the report the brief names>"`,
      );
    }
    if (task.review_request) {
      if (!review.independent) throw gateError('REVIEW_INCOMPLETE', 'requested independent review is missing');
      const req = task.review_request;
      const attribution = requestedReview(root, task, req.report);
      if (!attribution || JSON.stringify(attribution) !== JSON.stringify(review.independent.attribution)) {
        throw gateError('REVIEW_INCOMPLETE', 'the requested review report is missing or stale');
      }
      const text = fs.readFileSync(path.join(root, review.independent.path), 'utf8');
      const labels = [...text.matchAll(/^[ \t]*(?:Verdict|Disposition):[ \t]*(.*)$/gim)];
      if (attribution.disposition !== 'approved' || attribution.unresolvedCritical !== 0 ||
          !labels.length || labels.some((m) => !/^(pass|approved)$/i.test(m[1].trim())) ||
          /\b(?:inconclusive|unverified|unable to (?:verify|review)|cannot (?:verify|review)|not (?:verified|reviewed|approved)|changes required)\b/i.test(text)) {
        throw gateError('REVIEW_INCOMPLETE', 'the requested review must explicitly approve the correction');
      }
    }
    // Snapshot-bearing reviews must describe the bytes and delegation attempt
    // being accepted, including the exact diff and verification executions.
    if (review.diff.snapshot || review.verify.snapshot) {
      const scope = storedContract(root, task).scope;
      const snapshot = evidence.correctionSnapshot(root, scope);
      const binding = taskBinding(task);
      if (review.diff.snapshot !== snapshot || review.verify.snapshot !== snapshot ||
          review.diff.binding !== binding || review.verify.binding !== binding ||
          (review.independent && (review.independent.snapshot !== snapshot || review.independent.binding !== binding ||
          review.independent.diffRun !== review.diff.run || review.independent.verifyRun !== review.verify.run))) {
        throw gateError('REVIEW_INCOMPLETE', 'the task or raw correction changed; record a fresh diff, verification and independent review');
      }
    }
    // D-002: a path a CLI run touched outside the contract scope (or under
    // --mode read-only) blocks acceptance until task rework (which clears the
    // task's flagged set) or an owner recontract whose new scope covers it.
    // The flagged set is read from the task record, never from a run's
    // dispatch.json: a later run that does not touch the path, a missing or
    // edited dispatch.json cannot clear the gate, and a run that touches a
    // resolved path again flags it again (recordOutOfScope refreshes the
    // entry's contract, so the flag is unresolved under the current one).
    const scope = storedContract(root, task).scope || [];
    const currentSha = task.contract ? task.contract.sha256 : null;
    const unresolved = phases
      .taskOutOfScope(task)
      .filter((e) => !(e.contract !== null && e.contract !== currentSha && phases.inScope(e.path, scope)));
    if (unresolved.length) {
      throw gateError(
        'OUT_OF_SCOPE',
        `task ${id} touched path(s) outside the contract scope or during a read-only run: ${unresolved.map((e) => e.path).join(', ')}; rework the task or have the owner "maestro task recontract ${id} --contract <file> --by owner --note <text>" covering exactly those paths`,
      );
    }
    phases.setTaskStatus(root, store, id, 'accepted', 'review complete, verify passed');
    return store.tasks[id];
  });
}

// Runs diff then verify in one call, recording both artifacts even if verify fails.
function gate(root, id, opts = {}) {
  const diffRec = diff(root, id, opts);
  const verifyRec = verify(root, id);
  return { diff: diffRec, verify: verifyRec };
}

module.exports = { ARTIFACTS, diff, verify, request, currentNamedReview, independent, reviewPhase, reviewGroup, accept, gate, captureBaselineTree };
