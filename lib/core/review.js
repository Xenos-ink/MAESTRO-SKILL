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
function git(root, args, okCodes = [0]) {
  const res = audit.gitSpawn(['--no-optional-locks', ...args], root, { maxBuffer: MAX_BUFFER });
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
  const prev = process.env.GIT_INDEX_FILE;
  process.env.GIT_INDEX_FILE = tmpIndex;
  try {
    return git(root, args, okCodes);
  } finally {
    if (prev === undefined) delete process.env.GIT_INDEX_FILE;
    else process.env.GIT_INDEX_FILE = prev;
  }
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
  const flags = ['--no-color', '--no-ext-diff', '--binary'];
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
  saveReview(root, store, id, 'diff', rec);
  return rec;
}

// Runs every verification command; returns the stored record with
// {overall, exits: [{command, code}], failures: [{command, code, stderrTail}]}.
function verify(root, id) {
  const { task, dir } = openTask(root, id, 'review verify');
  const doc = storedContract(root, task);
  const { overall, text, results } = evidence.runCommands(root, doc.verification, { shell: doc.verification_shell });
  // The run can take long: save into the store as it is now, not the copy
  // read before the run (other maestro commands may have run meanwhile).
  const { store } = openTask(root, id, 'review verify');
  const rec = {
    ...evidence.storeContent(root, path.join(dir, 'verify.log'), text),
    overall,
    exits: results.map(({ command, code }) => ({ command, code })),
  };
  saveReview(root, store, id, 'verify', rec);
  return { ...rec, failures: results.filter((r) => r.code !== 0) };
}

function independent(root, id, reviewer, report) {
  const { store, task, dir } = openTask(root, id, 'review independent');
  const implementer = storedContract(root, task).implementer;
  if (implementer && implementer.trim().toLowerCase() === reviewer.trim().toLowerCase()) {
    throw gateError('REVIEWER_NOT_INDEPENDENT', `reviewer "${reviewer}" is the implementer of task ${id}; an independent reviewer is required`);
  }
  const rec = { ...evidence.store(root, report, path.join(dir, 'review.md')), reviewer };
  saveReview(root, store, id, 'independent', rec);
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

module.exports = {
  ARTIFACTS,
  requiredArtifacts,
  captureBaselineTree,
  diff,
  verify,
  independent,
  reviewPhase,
  reviewGroup,
  accept,
  gate,
};
