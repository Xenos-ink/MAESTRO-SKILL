'use strict';

// Workflow guidance uses the passive selector. Only delegation records outcomes.
const fs = require('node:fs');
const crypto = require('node:crypto');
const retrieval = require('./learning-retrieval.js');
const store = require('./learning-store.js');
const learning = require('./learning-evidence.js');
const { BOUNDS } = require('./learning-rank.js');

const ADVISORY = 'Advisory memory data. Apply only when relevant to this task.';
const MAX_BODY = 2048;

function clip(value, bytes) {
  let out = '';
  let size = 0;
  for (const char of value.trim()) {
    const n = Buffer.byteLength(char, 'utf8');
    if (size + n > bytes) break;
    out += char;
    size += n;
  }
  return out.trimEnd();
}

function scopeFiles(files) {
  return (Array.isArray(files) ? files : []).filter((file) => typeof file === 'string' &&
    file.trim() && Buffer.byteLength(file, 'utf8') <= 512).slice(0, 32);
}

// Read a bounded prefix without modifying the source or following a missing file.
function queryFile(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(BOUNDS.queryBytes);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return buf.toString('utf8', 0, n).trim();
  } catch {
    return '';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function guidance(projectRoot, stage, query, files = []) {
  try {
    query = clip(query || '', BOUNDS.queryBytes);
    if (!query) return;
    const found = retrieval.search({ projectRoot, query, stage, files: scopeFiles(files), limit: 3 });
    if (found.results.length && found.text) process.stderr.write(`maestro: relevant lessons (advisory, ${stage})\n${found.text}\n`);
  } catch {
    // Advisory search must never affect a lifecycle gate or its exit code.
  }
}

function briefMemory(projectRoot, doc) {
  try {
    const query = clip(doc.objective, BOUNDS.queryBytes);
    const found = retrieval.search({ projectRoot, query, stage: 'delegation', files: scopeFiles(doc.scope), limit: 3 });
    const results = found.results;
    const lines = [ADVISORY];
    const included = [];
    // Conflict notices take precedence over lesson excerpts in the brief.
    // In particular an ADR can control a lesson even when no result remains.
    for (let line of found.text.split('\n')) {
      if (!line.startsWith('Conflict ')) continue;
      // A withheld lesson must not be included in the delegated brief.
      // The full IDs remain available in the search conflict metadata.
      if (/\bADR-\d{3,6}\b/.test(line)) {
        line = line.replace(/\b(?:GL|PL)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b(?: \/ (?:GL|PL)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b)*/g, '[withheld lesson]');
      }
      if (Buffer.byteLength([...lines, line].join('\n'), 'utf8') <= MAX_BODY - 1) lines.push(line);
    }
    for (const scope of ['project', 'global']) {
      const group = results.filter((r) => r.scope === scope);
      if (!group.length) continue;
      const heading = scope === 'project' ? 'PROJECT LESSONS' : 'GLOBAL LESSONS';
      let headingAdded = false;
      for (const r of group) {
        const line = `${r.id} [${r.scope}, ${r.status}] ${clip(r.title, 100)} — ${clip(r.recommendation, 360)}`;
        if (Buffer.byteLength([...lines, ...(headingAdded ? [] : [heading]), line].join('\n'), 'utf8') > MAX_BODY - 1) continue;
        if (!headingAdded) { lines.push(heading); headingAdded = true; }
        lines.push(line);
        included.push(r);
      }
    }
    // Preserve selector notices within the remaining budget.
    for (const line of found.text.split('\n')) {
      if (!line || line.startsWith('Conflict ') || results.some((r) => line.includes(r.id))) continue;
      if (Buffer.byteLength([...lines, line].join('\n'), 'utf8') <= MAX_BODY - 1) lines.push(line);
    }
    const body = lines.join('\n');
    if (Buffer.byteLength(body, 'utf8') > MAX_BODY) throw new Error('Invalid memory result');
    return { body: lines.length > 1 ? body : '', retrieved: results, included, unavailable: false };
  } catch {
    return { body: '', retrieved: [], included: [], unavailable: true };
  }
}

// Called only after the brief is stored. Stable event IDs make repeated recording
// of the same delegation attempt idempotent. Search itself never writes.
function recordBrief(projectRoot, memory, taskId, contractHash, attempt) {
  for (const action of ['retrieved', 'included']) {
    for (const result of memory[action] || []) {
      // Delegation may read global guidance. Usage recording belongs to the
      // project journal and must never mutate the owner's global journal.
      if (result.scope === 'global') {
        try {
          learning.recordGlobalUsage(projectRoot, { lessonId: result.id, taskId, contractHash,
            attempt: attempt || 0, action });
        } catch {
          // A learning store failure must not block delegation.
        }
        continue;
      }
      if (result.scope !== 'project') continue;
      let handle;
      try {
        handle = store.open({ scope: 'project', projectRoot });
        const key = JSON.stringify([taskId, contractHash, attempt || 0, result.id, action]);
        const eventId = 'brief-' + crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
        learning.outcome(handle, { eventId, lessonId: result.id, action });
      } catch {
        // A learning store failure must not block delegation.
      } finally {
        if (handle) handle.close();
      }
    }
  }
}

// A task and its contract identify one failure across retries. Encode the key
// as letters so it cannot be mistaken for a secret in the lesson prose.
function failureKey(task) {
  return crypto.createHash('sha256').update(JSON.stringify([task.id, task.contract.sha256]))
    .digest('hex').slice(0, 24).replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
}

function failureCause(task) {
  return `The task verification failed for ${failureKey(task)}.`;
}

function failureLesson(handle, task) {
  const cause = failureCause(task);
  let after = 0;
  for (;;) {
    const page = handle.list({ limit: 1000, after });
    const record = page.records.find((r) => r.cause === cause && r.category === 'verification' &&
      r.components[0] === 'task-verification');
    if (record) return learning.get(handle, record.id);
    if (!page.next || page.next <= after) return null;
    after = page.next;
  }
}

// All callers are advisory hooks after a gate succeeds or a verification has
// actually failed. Store failures must never change the gate's result.
function withFailureStore(root, fn) {
  let handle;
  try {
    handle = store.open({ scope: 'project', projectRoot: root });
    fn(handle);
  } catch {
    // Learning is best effort.
  } finally {
    if (handle) handle.close();
  }
}

function captureFailure(root, task, digest, attempt, runId) {
  if (!task.contract || !/^[0-9a-f]{64}$/.test(digest) || !Number.isSafeInteger(attempt) || attempt < 1) return;
  withFailureStore(root, (handle) => {
    learning.capture(handle, {
      eventId: 'verification-' + crypto.createHash('sha256')
        .update(JSON.stringify([failureKey(task), attempt, runId || digest])).digest('hex').slice(0, 24),
      type: 'failed-verification', category: 'verification', component: 'task-verification',
      cause: failureCause(task), summary: 'Task verification failed.',
      correction: 'Correct the task failure and rerun the verification.',
      prevention: 'Check the task verification before requesting an independent review.',
      actor: 'maestro', contractRevision: task.contract.sha256, attempt,
      evidence: [{ kind: 'digest', sha256: digest },
        ...(runId && !runId.startsWith('rework:') ? [{ kind: 'digest',
          sha256: crypto.createHash('sha256').update(JSON.stringify([runId, digest])).digest('hex') }] : [])],
    });
  });
}

function rebindFailure(root, task) {
  if (!task.contract || !task.review || !task.review.verify || !task.attempt) return;
  withFailureStore(root, (handle) => {
    if (!failureLesson(handle, task)) return;
    // Rework binds the next attempt without consuming its verification run ID.
    captureFailure(root, task, task.review.verify.sha256, task.attempt + 1,
      'rework:' + (task.review.verify.run || task.review.verify.sha256));
  });
}

function confirmFailure(root, task, context) {
  withFailureStore(root, (handle) => {
    const lesson = failureLesson(handle, task);
    if (!lesson || !task.attempt || !context || !context.actor) return;
    learning.verify(handle, {
      eventId: 'review-' + context.reviewSha.slice(0, 24), lessonId: lesson.id, verdict: 'pass',
      implementer: 'actor-' + evidenceHash(context.implementer), reviewer: 'actor-' + evidenceHash(context.actor),
      contractRevision: task.contract.sha256, attempt: task.attempt,
      evidence: [context.reviewSha, context.verify, context.snapshot].map((sha256) => ({ kind: 'digest', sha256 })),
    });
  });
}

function evidenceHash(value) {
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 24);
}

module.exports = { ADVISORY, queryFile, guidance, briefMemory, recordBrief,
  captureFailure, rebindFailure, confirmFailure };
