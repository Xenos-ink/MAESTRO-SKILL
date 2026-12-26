'use strict';

// The status vocabulary of a phase and of a task, shared by the TUI
// (views.js and layout.js) and the web client (web-ui.js injects VOCAB into
// CLIENT_JS, so the browser classifies a status exactly like the terminal).
//
// MAESTRO writes the states of lib/core/phases.js; the legacy tokens the
// monitor has always accepted stay in the same buckets. A status is compared
// as a trimmed, lower-cased string. Nothing here reads or writes a file.

const DONE = ['accepted', 'complete', 'completed', 'done', 'finished', 'merged', 'closed', 'archived', 'verified', 'ok'];
const ACTIVE = ['tests_defined', 'in_progress', 'in-progress', 'running', 'executing', 'active', 'evidence_collected', 'rework', 'delegated'];
const REVIEW = ['under_review', 'review', 'in_review', 'returned', 'reviewed'];
const QUEUED = ['pending', 'open', 'waiting', 'queued'];
const FAILED = ['failed', 'error', 'blocked'];

// The review states of a phase: `returned` and `reviewed` are task states.
const PHASE_REVIEW = ['under_review', 'review', 'in_review'];
// The running states of a task: `tests_defined`, `active` and
// `evidence_collected` are phase states, so a task never takes this bucket.
const TASK_RUNNING = ['running', 'in_progress', 'in-progress', 'executing', 'delegated', 'rework'];

const VOCAB = {
  done: DONE,
  active: ACTIVE,
  review: REVIEW,
  phaseReview: PHASE_REVIEW,
  taskRunning: TASK_RUNNING,
  queued: QUEUED,
  failed: FAILED,
};

function normalize(status) {
  return String(status == null ? '' : status).trim().toLowerCase();
}

function inVocab(list, status) {
  return Array.isArray(list) && list.includes(normalize(status));
}

function isDone(status) {
  return inVocab(VOCAB.done, status);
}

function isActiveStatus(status) {
  return inVocab(VOCAB.active, status) || inVocab(VOCAB.review, status);
}

// The bucket of a phase: done, review, active or queued.
function phaseClass(status) {
  if (inVocab(VOCAB.done, status)) return 'done';
  if (inVocab(VOCAB.phaseReview, status)) return 'review';
  if (inVocab(VOCAB.active, status)) return 'active';
  return 'queued';
}

// The bucket of a task: done, running, review, failed, queued or unknown. An
// unknown status is never echoed: the label carries the raw status.
function taskClass(status) {
  if (inVocab(VOCAB.done, status)) return 'done';
  if (inVocab(VOCAB.taskRunning, status)) return 'running';
  if (inVocab(VOCAB.review, status)) return 'review';
  if (inVocab(VOCAB.failed, status)) return 'failed';
  if (inVocab(VOCAB.queued, status)) return 'queued';
  return 'unknown';
}

// The part of a phase that is done, by its status and its tasks: the only
// progress formula, shared by the terminal and the browser. A finished phase
// is 100%, a queued one 0%, an active phase with no task yet is half done,
// otherwise it is the share of its finished tasks.
function phasePercent(phase, tasks) {
  const cls = phaseClass(phase && phase.status);
  if (cls === 'done') return 100;
  if (cls === 'queued') return 0;
  const id = phase && phase.id !== undefined ? String(phase.id) : '';
  const list = (Array.isArray(tasks) ? tasks : []).filter((task) => task && String(task.phase) === id);
  if (!list.length) return 50;
  const done = list.filter((task) => isDone(task.status)).length;
  return Math.round((done / list.length) * 100);
}

module.exports = {
  DONE,
  ACTIVE,
  REVIEW,
  QUEUED,
  FAILED,
  VOCAB,
  normalize,
  inVocab,
  isDone,
  isActiveStatus,
  phaseClass,
  taskClass,
  phasePercent,
};
