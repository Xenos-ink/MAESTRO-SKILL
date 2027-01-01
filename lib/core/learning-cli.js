'use strict';

// The CLI accepts observations and owner-authorized proof requests.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const evidence = require('./evidence.js');
const history = require('./history.js');
const { gateError } = history;
const { withLock } = require('./lock.js');
const learning = require('./learning-evidence.js');
const { requireOwnerTerminal } = require('./owner.js');
const schema = require('./learning-schema.js');
const store = require('./learning-store.js');
const paths = require('./paths.js');
const reviewGate = require('./review.js');
const exceptions = require('./learning-exception.js');
const retrieval = require('./learning-retrieval.js');
const proposals = require('./learning-proposals.js');
const transfer = require('./learning-transfer.js');

const ID = /^(PL|GL)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{64}$/;
const MAX_INPUT = 65536;

function invalid(message = 'invalid learning request') {
  return gateError('LEARNING_INVALID', message);
}

function readJson(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_INPUT) throw invalid('input must be a bounded JSON file');
    const bytes = fs.readFileSync(file);
    if (bytes.length > MAX_INPUT) throw invalid('input must be a bounded JSON file');
    return JSON.parse(bytes.toString('utf8'));
  } catch (err) {
    if (err.code === 'GATE') throw err;
    throw invalid('input must be a readable JSON file');
  }
}

function scopeOf(id) {
  const match = typeof id === 'string' && ID.exec(id);
  if (!match) throw invalid('a valid learning id is required');
  return match[1] === 'PL' ? 'project' : 'global';
}

// Project learning requires an initialized ancestor. Avoid Git discovery,
// which can be redirected by the caller's environment.
function learningRoot() {
  const home = paths.norm(paths.globalHome());
  for (let dir = path.resolve(process.cwd()); ; dir = path.dirname(dir)) {
    if (!paths.isHomeOrRoot(dir) && paths.norm(paths.maestroDir(dir)) !== home &&
        [paths.statePath(dir), paths.historyPath(dir)].some((file) => {
          try { return fs.statSync(file).isFile(); } catch { return false; }
        })) return dir;
    if (path.dirname(dir) === dir) return path.resolve(process.cwd());
  }
}

// The store's Git isolation checks use the process environment. Refuse
// overrides that could point those checks at another repository or index.
function assertGitEnvironment() {
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^GIT_/i.test(key) || !value) continue;
    if (/^GIT_(CONFIG_NOSYSTEM|TEMPLATE_DIR|TERMINAL_PROMPT)$/i.test(key)) continue;
    if (/^GIT_CONFIG_GLOBAL$/i.test(key) && (value === (process.platform === 'win32' ? 'NUL' : '/dev/null') || !fs.existsSync(value))) continue;
    throw invalid('Git environment overrides are not supported for learning writes');
  }
}

function open(scope, root) {
  if (scope === 'project') readProject(root);
  return store.open({ scope, ...(scope === 'project' ? { projectRoot: root } : {}) });
}

// The normal mission loaders can recover interrupted writes. Learning reads
// must leave mission files untouched, including when a recovery is pending.
function readProject(root) {
  const current = history.readStateFile(root);
  if (!current) throw history.noProjectError(root);
  let lines;
  try {
    lines = history.verifyIntegrity(root, current);
    const file = history.phasesPath(root);
    const bytes = fs.existsSync(file) ? fs.readFileSync(file) : null;
    const digest = bytes && crypto.createHash('sha256').update(bytes).digest('hex');
    if ((digest || null) !== (current.phases_sha256 || null)) throw new Error();
    return { lines, tasks: bytes ? JSON.parse(bytes.toString('utf8')).tasks || {} : {} };
  } catch {
    throw gateError('TAMPER_DETECTED', 'mission integrity is interrupted or invalid; run a mission lifecycle command to recover or inspect it');
  }
}

function summary(view, scope) {
  return { id: view.id, scope, status: view.status, title: view.record.title };
}

function onlyFields(value, allowed) {
  if (!schema.isPlainObject(value) || Object.keys(value).some((key) => !allowed.includes(key))) {
    throw invalid('a proof must name a current independent task review; claimed identities are not accepted');
  }
}

function localFile(root, rel) {
  if (typeof rel !== 'string' || !rel || path.isAbsolute(rel) || path.win32.isAbsolute(rel) ||
      rel.split(/[\\/]/).includes('..')) throw invalid('proof evidence must be a project-relative file');
  try {
    const abs = schema.assertSafePath(root, path.resolve(root, rel), { leaf: 'file' });
    const stat = fs.statSync(abs);
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new Error();
    return fs.readFileSync(abs);
  } catch {
    throw invalid('proof evidence must be an existing safe project-relative file');
  }
}

function reportVerdictMatches(report, verdict) {
  const labels = [...report.matchAll(/^[ \t]*(?:Verdict|Disposition):[ \t]*(.*)$/gim)];
  const allowed = verdict === 'pass' ? /^(?:pass|approved)$/i :
    /^(?:fail|block|blocked|rejected|changes_requested|changes requested)$/i;
  if (!labels.length || !labels.every((match) => allowed.test(match[1].trim()))) return false;
  if (verdict === 'pass' && /\b(?:inconclusive|unverified|unable to (?:verify|review)|cannot (?:verify|review)|not (?:verified|reviewed|approved)|changes required)\b/i.test(report)) return false;
  return true;
}

function proofPreview(root, lessonId, request) {
  onlyFields(request, ['eventId', 'verdict', 'taskId', 'contractRevision', 'attempt', 'evidence']);
  if (typeof request.taskId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(request.taskId) ||
      typeof request.contractRevision !== 'string' || !SHA.test(request.contractRevision) ||
      !['pass', 'fail'].includes(request.verdict)) {
    throw invalid('a current task, revision and verdict are required');
  }
  const { tasks, lines } = readProject(root);
  const task = Object.prototype.hasOwnProperty.call(tasks, request.taskId) ? tasks[request.taskId] : null;
  const review = task && task.review;
  if (!task || !['reviewed', 'accepted'].includes(task.status) || !review || !review.independent ||
      !review.verify || !review.diff || !task.contract || task.contract.sha256 !== request.contractRevision) {
    throw invalid('a current independent task review and matching contract are required');
  }
  let contract;
  let report;
  try {
    for (const artifact of [task.contract, review.diff, review.verify, review.independent]) {
      if (!artifact || !SHA.test(artifact.sha256) ||
          crypto.createHash('sha256').update(localFile(root, artifact.path)).digest('hex') !== artifact.sha256) throw new Error();
    }
    contract = JSON.parse(localFile(root, task.contract.path).toString('utf8'));
    report = localFile(root, review.independent.path).toString('utf8');
    if (!evidence.verifyLogPassed(localFile(root, review.verify.path).toString('utf8'))) throw new Error();
  } catch {
    throw invalid('the independent review or correction verification is missing or no longer intact');
  }
  if (!Number.isSafeInteger(request.attempt) || request.attempt !== task.attempt) {
    throw invalid('a current independent review and attempt are required');
  }
  let provenance;
  try {
    provenance = reviewGate.currentNamedReview(root, { id: request.taskId, ...task },
      review.independent.path, review.independent.sha256);
  } catch { throw invalid('the independent named review or verification is missing or stale'); }
  if (!reportVerdictMatches(report, request.verdict)) {
    throw invalid('the recorded review disposition contradicts the requested verdict');
  }
  let previous = 0;
  for (const kind of ['diff', 'verify', 'independent']) {
    const entry = [...lines].reverse().find((line) => line.type === 'TASK_REVIEW' &&
      line.data && line.data.task === request.taskId && line.data.kind === kind);
    if (!entry || entry.seq <= previous || entry.data.path !== review[kind].path ||
        entry.data.sha256 !== review[kind].sha256) throw invalid('the review sequence is stale');
    previous = entry.seq;
  }
  if (typeof contract.implementer !== 'string' || !contract.implementer.trim() ||
      task.implementer !== contract.implementer || contract.implementer.trim().toLowerCase() === 'owner' ||
      !Array.isArray(contract.verification) || !contract.verification.length || contract.verification.length > 32 ||
      contract.verification.some((command) => typeof command !== 'string' || !command.trim())) {
    throw invalid('an independent owner and valid verification commands are required');
  }
  const digests = [];
  if (request.evidence !== undefined) {
    if (!Array.isArray(request.evidence) || request.evidence.length > 27) throw invalid('invalid proof evidence');
    for (const item of request.evidence) {
      onlyFields(item, ['path', 'sha256']);
      const digest = crypto.createHash('sha256').update(localFile(root, item.path)).digest('hex');
      if (item.sha256 !== undefined && item.sha256 !== digest) throw invalid('proof evidence digest does not match');
      digests.push(digest);
    }
  }
  if (!Array.isArray(contract.scope) || !contract.scope.length) throw invalid('a nonempty correction scope is required');
  const snapshot = evidence.rawSnapshot(root, contract.scope);
  const binding = {
    lessonId, request, contract: task.contract.sha256, diff: review.diff.sha256,
    verify: review.verify.sha256, review: review.independent.sha256,
    implementer: provenance.implementer, reviewer: provenance.actor, reviewPath: review.independent.path,
    scope: contract.scope, commands: contract.verification, snapshot, digests,
  };
  const digest = crypto.createHash('sha256').update(JSON.stringify(binding)).digest('hex');
  return { digest, binding };
}

// The named review and its verified raw snapshot are
// revalidated under the project lock before the lesson is changed.
function runVerified(root, lessonId, request, opts, handle) {
  if (opts['owner-approve']) throw invalid('owner approval cannot substitute for independent review');
  const preview = proofPreview(root, lessonId, request);
  if (opts.preview) return { ok: true, preview: { digest: preview.digest,
    commands: preview.binding.commands, review: { path: preview.binding.reviewPath, sha256: preview.binding.review },
    scope: preview.binding.scope, snapshot: preview.binding.snapshot } };
  return withLock(root, () => {
    const current = proofPreview(root, lessonId, request);
    if (current.digest !== preview.digest) throw invalid('the correction or review changed during verification');
    const proof = {
      eventId: request.eventId, lessonId, verdict: request.verdict,
      implementer: 'actor-' + evidence.digest(preview.binding.implementer).slice(0, 24),
      reviewer: 'actor-' + evidence.digest(preview.binding.reviewer).slice(0, 24),
      contractRevision: request.contractRevision, attempt: request.attempt,
      evidence: [preview.binding.review, preview.binding.verify, preview.digest, ...preview.binding.digests]
        .map((sha256) => ({ kind: 'digest', sha256 })),
    };
    const result = learning.verify(handle, proof);
    if (!result.accepted) throw invalid('the lesson or its current review binding is invalid or stale');
    return { ok: true, lesson: { id: lessonId, status: result.status, verifications: result.verifications,
      contradictions: result.contradictions } };
  });
}


function verifiedLearningTasks(root, proofs, taskIds) {
  const { tasks, lines } = readProject(root);
  const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
  const verifiedTasks = new Map();
    for (const [id, task] of Object.entries(tasks)) {
      if (taskIds && !taskIds.has(id)) continue;
      const review = task.review;
      if (!['reviewed', 'accepted'].includes(task.status) || !task.contract || !review ||
          !review.independent || !review.verify || !review.diff || !task.attempt) continue;
      const revision = hash('maestro-evidence.revision.v1:' + task.contract.sha256).slice(0, 10);
      const matching = proofs.filter((proof) => proof.anchor && proof.revision === revision &&
        proof.attempt === task.attempt && [review.independent.sha256, review.verify.sha256]
          .every((sha) => proof.record.evidence.some((item) => item.sha256 === sha)));
      if (!matching.length) continue;
      try {
        for (const artifact of [task.contract, review.diff, review.verify, review.independent]) {
          if (!artifact || !SHA.test(artifact.sha256) || hash(localFile(root, artifact.path)) !== artifact.sha256) throw new Error();
        }
        reviewGate.currentNamedReview(root, { id, ...task }, review.independent.path, review.independent.sha256);
        if (!reportVerdictMatches(localFile(root, review.independent.path).toString('utf8'), 'pass') ||
            !evidence.verifyLogPassed(localFile(root, review.verify.path).toString('utf8'))) continue;
        let previous = 0;
        for (const kind of ['diff', 'verify', 'independent']) {
          const entry = [...lines].reverse().find((line) => line.type === 'TASK_REVIEW' &&
            line.data && line.data.task === id && line.data.kind === kind);
          if (!entry || entry.seq <= previous || entry.data.path !== review[kind].path ||
              entry.data.sha256 !== review[kind].sha256) throw new Error();
          previous = entry.seq;
        }
        for (const proof of matching) {
          if (!verifiedTasks.has(proof.anchor.id)) verifiedTasks.set(proof.anchor.id, new Set());
          verifiedTasks.get(proof.anchor.id).add(id);
        }
      } catch {
        // Stale or incomplete reviews cannot support a setup suggestion.
      }
    }
  return verifiedTasks;
}

// Match a passing proof snapshot to the current named task review. A contract
// revision and attempt alone cannot establish a verified occurrence.
function suggestArchitecture(root) {
  const handle = open('project', root);
  const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
  try {
    const records = [];
    let after = 0;
    for (;;) {
      const page = handle.list({ limit: 1000, after });
      records.push(...page.records);
      if (!page.next || page.next <= after) break;
      after = page.next;
    }
    const anchors = new Map();
    for (const record of records) {
      if (!record.tags.some((tag) => /^me1-l-[0-9a-f]{16}$/.test(tag))) {
        anchors.set(hash('maestro-evidence.link.v1:' + record.id).slice(0, 16), record);
      }
    }
    const proofs = records.flatMap((record) => {
      const link = record.tags.find((tag) => /^me1-l-[0-9a-f]{16}$/.test(tag));
      const tag = record.tags.find((value) => /^me1-p-[0-9a-f]{16}-[0-9a-f]{16}-[0-9a-f]{10}-\d{1,7}$/.test(value));
      if (!link || !tag) return [];
      const parts = tag.split('-');
      return [{ anchor: anchors.get(link.slice(6)), record, revision: parts[4], attempt: Number(parts[5]) }];
    });
    const verifiedTasks = verifiedLearningTasks(root, proofs);
    const groups = new Map();
    for (const anchor of anchors.values()) {
      if (!verifiedTasks.has(anchor.id) || proposals.isProposal(anchor)) continue;
      const view = learning.get(handle, anchor.id);
      if (!view || view.status !== 'confirmed' || view.suspended) continue;
      const { category, components } = view.record;
      const component = components[0];
      if (!component) continue;
      const key = JSON.stringify([category.toLowerCase(), component.toLowerCase()]);
      if (!groups.has(key)) groups.set(key, { category, component, tasks: new Set(), lessons: [] });
      const group = groups.get(key);
      for (const id of verifiedTasks.get(anchor.id)) group.tasks.add(id);
      group.lessons.push(view);
    }
    const suggestions = [];
    for (const [key, group] of groups) {
      if (group.tasks.size < 3) continue;
      const first = group.lessons[0].record;
      const evidenceIds = group.lessons.map((lesson) => lesson.id).sort();
      suggestions.push({
        id: 'AS-' + hash(key).slice(0, 16), status: 'pending', kind: 'setup-decision',
        target: '.maestro/setup/08-architectural-constraints.md',
        category: group.category, component: group.component, occurrences: group.tasks.size,
        evidenceIds, mistake: first.description, cause: first.cause, constraint: first.correction,
        benefits: 'A documented constraint can prevent the recurring failure.',
        downsides: 'The constraint adds a review obligation and may require changes to existing code.',
        alternatives: 'Keep the guidance in learning and assess each occurrence during review.',
        consequences: 'An accepted decision can guide future implementation and verification.',
      });
    }
    return suggestions;
  } finally {
    handle.close();
  }
}

function execute(sub, positional, opts) {
  if (['export', 'import', 'clear'].includes(sub)) {
    const scope = opts.global ? 'global' : 'project';
    const root = scope === 'project' ? learningRoot() : null;
    if (scope === 'project') {
      readProject(root);
      assertGitEnvironment();
    }
    const options = { scope, ...(root ? { projectRoot: root } : {}) };
    if (sub === 'clear') return { ok: true, ...transfer.clearScope(options, { confirm: opts.confirm }) };
    const location = path.resolve(opts.file);
    if (sub === 'export') return { ok: true, ...transfer.exportBackup(options, location) };
    return { ok: true, ...transfer.restoreBackup(options, location, opts.digest) };
  }
  if (['promote', 'proposals', 'review', 'edit', 'approve', 'reject', 'defer'].includes(sub)) {
    const root = learningRoot();
    readProject(root);
    if (sub !== 'proposals') assertGitEnvironment();
    if (!['promote', 'proposals'].includes(sub)) requireOwnerTerminal('learning ' + sub);
    const project = open('project', root);
    let global;
    try {
      if (sub === 'promote') return { ok: true, proposal: proposals.propose(project, root, positional[0],
        opts.file ? readJson(opts.file) : undefined) };
      if (sub === 'proposals') return { ok: true, ...proposals.page(project, {
        ...(opts.limit ? { limit: parseSearchLimit(opts.limit) } : {}),
        ...(opts.cursor ? { cursor: opts.cursor } : {}) }) };
      const items = sub === 'review' ? readJson(opts.file).items :
        [{ id: positional[0], action: sub, digest: opts.digest, ...(sub === 'edit' ? { draft: readJson(opts.file) } : {}) }];
      if (Array.isArray(items) && items.some((item) => item && item.action === 'approve')) {
        try { global = store.open({ scope: 'global' }); }
        catch (err) { if (sub !== 'review') throw err; }
      }
      if (sub === 'review') return { ok: true, outcomes: proposals.review(project, global, root, items) };
      const result = proposals.decide(project, global, root, items[0]);
      if (sub === 'approve') {
        const lesson = global.get(result.globalId).record;
        if (!lesson) throw invalid('Published lesson is unavailable');
        const { id, title, status } = lesson;
        return { ok: true, proposal: { id: result.id, state: result.state },
          lesson: { id, title, status, scope: 'global' } };
      }
      return { ok: true, proposal: result };
    } finally {
      if (global) global.close();
      project.close();
    }
  }
  if (sub === 'suggest') return { ok: true, suggestions: suggestArchitecture(learningRoot()) };
  if (sub === 'search') {
    const projectRoot = learningRoot();
    return { ok: true, ...retrieval.search({ projectRoot, query: positional[0],
      ...(opts.stage !== undefined ? { stage: opts.stage } : {}),
      ...(opts.files !== undefined ? { files: parseSearchFiles(opts.files) } : {}),
      ...(opts.limit !== undefined ? { limit: parseSearchLimit(opts.limit) } : {}) }) };
  }
  const id = positional[0];
  const scope = sub === 'show' || sub === 'outcome' || sub === 'verify'
    ? scopeOf(id) : opts.global ? 'global' : 'project';
  const root = scope === 'project' ? learningRoot() : null;
  if (sub === 'verify' && scope !== 'project') throw gateError('SCOPE_MISMATCH', 'verification requires a project lesson');
  if (sub === 'outcome' && scope !== 'project') {
    throw gateError('SCOPE_MISMATCH', 'global outcomes require project-local recording and are not yet supported');
  }
  if (sub === 'recover' && scope === 'global') requireOwnerTerminal('learning recover --global');
  if (sub === 'exception') {
    if (!opts.project || !exceptions.validId(id)) throw gateError('SCOPE_MISMATCH', 'a global lesson ID and --project are required');
    requireOwnerTerminal('learning exception --project');
  }
  if (scope === 'project' && ['record', 'verify', 'outcome', 'recover', 'exception'].includes(sub)) assertGitEnvironment();
  const handle = open(scope, root);
  try {
    if (sub === 'exception') {
      const global = store.open({ scope: 'global' });
      try {
        const entry = global.get(id).record;
        if (!entry || entry.tags.some((tag) => /^me1-l-/.test(tag))) throw invalid('unknown global lesson');
      } finally { global.close(); }
      return withLock(root, () => {
        const existing = exceptions.lookup(handle);
        if (existing.ids.has(id)) return { ok: true, exception: { globalId: id, target: id, scope: 'project', existing: true } };
        const saved = handle.append(exceptions.record(id));
        return { ok: true, exception: { id: saved.id, globalId: id, target: id, scope: 'project', existing: false } };
      });
    }
    if (sub === 'record') {
      const result = learning.capture(handle, readJson(opts.file));
      if (!result.accepted) throw invalid('observation does not describe a learning candidate');
      const view = learning.get(handle, result.lessonId);
      return { ok: true, lesson: summary(view, scope) };
    }
    if (sub === 'verify') {
      const request = readJson(opts.file);
      return runVerified(root, id, request, opts, handle);
    }
    if (sub === 'outcome') {
      if (!learningActions.includes(positional[1])) {
        const err = new Error('unknown learning outcome action');
        err.code = 'USAGE';
        throw err;
      }
      const result = learning.outcome(handle, { eventId: crypto.randomUUID(), lessonId: id, action: positional[1] });
      if (!result.accepted) throw invalid('unknown learning lesson');
      return { ok: true, lesson: { id, status: result.status, outcomes: result.outcomes } };
    }
    if (sub === 'show') {
      const stored = handle.get(id).record;
      const target = stored && exceptions.target(stored);
      if (target) return { ok: true, exception: { id, target, scope, status: 'approved' } };
      const view = learning.get(handle, id);
      if (!view) throw invalid('unknown learning lesson');
      const { retrieved, included, applied } = view.outcomes;
      return { ok: true, lesson: { ...view.record, ...summary(view, scope),
        outcomes: { retrieved, included, applied }, verifications: view.verifications } };
    }
    if (sub === 'list' || sub === 'exceptions') {
      const lessons = [];
      const localExceptions = [];
      const byLink = new Map();
      let after = 0;
      for (;;) {
        const page = handle.list({ limit: 1000, after });
        for (const record of page.records) {
          if (proposals.isProposal(record)) continue;
          const target = exceptions.target(record);
          if (target) {
            localExceptions.push({ id: record.id, globalId: target, target, status: record.status });
            continue;
          }
          const link = record.tags.find((tag) => /^me1-l-[0-9a-f]{16}$/.test(tag));
          if (link) {
            const lesson = byLink.get(link);
            if (lesson) lesson.status = record.status;
            continue;
          }
          const lesson = { id: record.id, status: record.status, title: record.title };
          const key = crypto.createHash('sha256').update(`maestro-evidence.link.v1:${record.id}`).digest('hex').slice(0, 16);
          byLink.set(`me1-l-${key}`, lesson);
          lessons.push(lesson);
        }
        if (!page.next || page.next <= after) break;
        after = page.next;
      }
      if (sub === 'exceptions') return { ok: true, scope, exceptions: localExceptions };
      return { ok: true, scope, lessons, ...(localExceptions.length ? { exceptions: localExceptions } : {}) };
    }
    if (sub === 'check' || sub === 'recover') {
      const result = sub === 'check' ? handle.verify() : handle.recover();
      return { ...result, scope };
    }
    throw invalid();
  } finally {
    handle.close();
  }
}

const learningActions = require('./learning-input.js').ACTIONS;

function parseSearchFiles(value) {
  try {
    const files = JSON.parse(value);
    if (Array.isArray(files)) return files;
  } catch { /* report a bounded error without echoing input */ }
  throw invalid('search files must be a JSON array of relative file hints');
}

function parseSearchLimit(value) {
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw invalid('search limit must be a positive integer');
  }
  return Number(value);
}

function run(sub, positional, opts) {
  try {
    return execute(sub, positional, opts);
  } catch (err) {
    if (err.code === 'USAGE' || err.code === 'GATE') throw err;
    if (['LEARNING_INVALID', 'LEARNING_UNSAFE', 'LEARNING_STALE', 'DIGEST_MISMATCH', 'LEARNING_RECOVERY_REQUIRED',
      'BACKUP_INVALID', 'SCOPE_MISMATCH'].includes(err.code)) throw gateError(err.code, err.message);
    throw gateError('LEARNING_INVALID', 'learning operation could not be completed safely');
  }
}

module.exports = { run, reportVerdictMatches, learningRoot, verifiedLearningTasks };
