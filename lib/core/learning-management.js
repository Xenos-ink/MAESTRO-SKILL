'use strict';

// Owner decisions are snapshots linked to the original lesson, like evidence
// events. The journal remains the authority. No caller-supplied handle is used.
const crypto = require('node:crypto');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const store = require('./learning-store.js');
const journal = require('./learning-journal.js');
const schema = require('./learning-schema.js');
const evidence = require('./learning-evidence.js');
const { requireOwnerTerminal } = require('./owner.js');

const OCCURRENCE = /^me1-x-([0-9a-f]{16})-([0-9a-f]{10})-([1-9]\d{0,6})$/;
const PROOF = /^me1-([pc])-([0-9a-f]{16})-([0-9a-f]{16})-([0-9a-f]{10})-([1-9]\d{0,6})$/;
const OUTCOME = /^me1-o-([0-9a-f]{16})-(retrieved|included|applicable|applied|ignored|violated)$/;

function refuse(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function hash(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function linkFor(id) {
  return `me1-l-${hash(`maestro-evidence.link.v1:${id}`).slice(0, 16)}`;
}

function openFor(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    refuse('LEARNING_INVALID', 'management requires a scoped request');
  }
  const { scope, id, action } = request;
  if (!schema.SCOPES.includes(scope) || !journal.parseId(scope, id)) {
    refuse('LEARNING_SCOPE_MISMATCH', 'lesson ID must match the explicit scope');
  }
  if (action !== 'reject' && action !== 'deprecate') {
    refuse('LEARNING_INVALID', 'management action must be reject or deprecate');
  }
  return store.open({ scope, projectRoot: request.projectRoot, home: request.home });
}

// Check every page so a truncated index or a colliding short evidence link
// cannot silently select another lesson. This is deliberately a full scan.
function historyOf(handle, scope, id) {
  const verified = handle.verify();
  if (!verified.ok) refuse('LEARNING_UNSAFE_HISTORY', 'store verification failed');
  const link = linkFor(id);
  const history = [];
  let after = 0;
  let expected = 1;
  for (;;) {
    const page = handle.list({ limit: 1000, after });
    for (const record of page.records) {
      const parsed = journal.parseId(scope, record.id);
      if (!parsed || parsed.seq !== expected++) {
        refuse('LEARNING_UNSAFE_HISTORY', 'store history has a sequence gap');
      }
      const links = record.tags.filter((tag) => /^me1-l-[0-9a-f]{16}$/.test(tag));
      if (record.id !== id && linkFor(record.id) === link && links.length === 0) {
        refuse('LEARNING_UNSAFE_HISTORY', 'ambiguous lesson link');
      }
      if (record.id === id || links.includes(link)) {
        if ((record.id === id && links.length !== 0) || (record.id !== id && links.length !== 1)) {
          refuse('LEARNING_UNSAFE_HISTORY', 'ambiguous lesson history');
        }
        history.push(record);
      }
    }
    if (page.next === null) break;
    if (!Number.isInteger(page.next) || page.next <= after || !page.records.length) {
      refuse('LEARNING_UNSAFE_HISTORY', 'invalid history pagination');
    }
    after = page.next;
  }
  if (!history.length || history[0].id !== id) refuse('LEARNING_UNKNOWN_LESSON', 'lesson was not found');
  validateHistory(handle, scope, id, history);
  return history;
}

function contentOf(record) {
  const { id, ...content } = record;
  return content;
}

function markersFor(digest) {
  return ['a', 'b', 'c', 'd'].map((part, index) =>
    `me1-m-${part}-${digest.slice(index * 16, (index + 1) * 16)}`);
}

function decisionKey(request, history, record) {
  return hash(JSON.stringify({ version: 1, scope: request.scope, id: request.id,
    action: request.action, history, record }));
}

function unsafeHistory() {
  refuse('LEARNING_UNSAFE_HISTORY', 'lesson history has an inconsistent event');
}

function unionEvidence(base, extra) {
  const result = [];
  for (const item of [...base, ...extra]) {
    if (result.some((entry) => entry.sha256 === item.sha256)) continue;
    if (result.length === schema.LIMITS.evidence) result.shift();
    result.push(item);
  }
  return result;
}

// Replay only the event forms emitted by learning-evidence and this module.
// A valid record alone cannot establish that its status transition was legal.
function validateHistory(handle, scope, id, history) {
  const anchor = history[0];
  const fieldsOf = (record) => {
    const { id: recordId, status, tags, evidence: digests, ...fields } = record;
    return fields;
  };
  const fields = fieldsOf(anchor);
  const ordinary = anchor.tags.filter((tag) => !tag.startsWith(evidence.MARKER_PREFIX));
  const anchorMarkers = anchor.tags.filter((tag) => tag.startsWith(evidence.MARKER_PREFIX));
  let binding = null;
  let status = anchor.status;
  let digests = unionEvidence([], anchor.evidence);
  const events = new Set();
  const proofs = new Set();
  if (anchorMarkers.length) {
    const match = OCCURRENCE.exec(anchorMarkers[0]);
    if (anchorMarkers.length !== 1 || !match || Number(match[3]) > 1000000 || status !== 'candidate' ||
        !isDeepStrictEqual(anchor.tags, [...ordinary, anchorMarkers[0]])) unsafeHistory();
    binding = { revision: match[2], attempt: match[3] };
    events.add(match[1]);
  }
  for (let index = 1; index < history.length; index += 1) {
    const record = history[index];
    if (!isDeepStrictEqual(fieldsOf(record), fields)) unsafeHistory();
    const markers = record.tags.filter((tag) => tag.startsWith(evidence.MARKER_PREFIX));
    const decisionParts = ['a', 'b', 'c', 'd'].map((part) => {
      const matches = markers.filter((tag) => new RegExp(`^me1-m-${part}-[0-9a-f]{16}$`).test(tag));
      return matches.length === 1 ? matches[0].slice(-16) : null;
    });
    if (decisionParts.every(Boolean)) {
      if (record.status !== 'rejected' && record.status !== 'deprecated') unsafeHistory();
      const action = record.status === 'rejected' ? 'reject' : 'deprecate';
      let expected;
      try {
        expected = proposed(handle, { scope, id, action }, history.slice(0, index), false);
      } catch (error) {
        if (error.code === 'LEARNING_TRANSITION') unsafeHistory();
        throw error;
      }
      const key = decisionKey({ scope, id, action }, history.slice(0, index), expected.record);
      const expectedRecord = { ...expected.record, tags: [
        ...expected.record.tags, linkFor(id), ...markersFor(key),
      ] };
      if (!isDeepStrictEqual(contentOf(record), expectedRecord)) unsafeHistory();
    } else {
      if (markers.length !== 2 || markers[0] !== linkFor(id) ||
          !isDeepStrictEqual(record.tags, [...ordinary.slice(0, schema.LIMITS.collection - 2), ...markers])) unsafeHistory();
      const marker = markers[1];
      const occurrence = OCCURRENCE.exec(marker);
      const proof = PROOF.exec(marker);
      const outcome = OUTCOME.exec(marker);
      const eventKey = occurrence ? occurrence[1] : proof ? proof[2] : outcome ? outcome[1] : null;
      if (!eventKey || events.has(eventKey)) unsafeHistory();
      events.add(eventKey);
      let nextStatus = status;
      if (occurrence) {
        if (Number(occurrence[3]) > 1000000) unsafeHistory();
        binding = { revision: occurrence[2], attempt: occurrence[3] };
      } else if (proof) {
        if (!binding || binding.revision !== proof[4] || binding.attempt !== proof[5] || proofs.has(proof[3])) unsafeHistory();
        proofs.add(proof[3]);
        if (proof[1] === 'p' && status === 'candidate') nextStatus = 'confirmed';
      }
      if (record.status !== nextStatus) unsafeHistory();
      const expectedDigests = outcome ? digests : unionEvidence(digests, record.evidence);
      if (!isDeepStrictEqual(record.evidence, expectedDigests)) unsafeHistory();
    }
    status = record.status;
    digests = unionEvidence(digests, record.evidence);
  }
}

function snapshotFor(history, status) {
  const anchor = history[0];
  const immutable = (record) => {
    const { id, status, tags, evidence: digests, ...fields } = record;
    return fields;
  };
  const base = immutable(anchor);
  if (history.some((record) => !isDeepStrictEqual(immutable(record), base))) {
    refuse('LEARNING_UNSAFE_HISTORY', 'lesson content differs across snapshots');
  }
  const digests = [];
  for (const record of history) {
    for (const item of record.evidence) {
      if (!digests.some((entry) => entry.sha256 === item.sha256)) digests.push({ ...item });
    }
  }
  if (digests.length > schema.LIMITS.evidence) {
    refuse('LEARNING_UNSAFE_HISTORY', 'lesson evidence cannot fit in a lossless snapshot');
  }
  const record = { ...contentOf(anchor), status, evidence: digests };
  // Keep the anchor's complete ordinary tags. Evidence snapshots may have
  // truncated their tags to reserve marker slots, so never use them here.
  record.tags = anchor.tags.filter((tag) => !tag.startsWith(evidence.MARKER_PREFIX));
  if (record.tags.length > schema.LIMITS.collection - 5) {
    refuse('LEARNING_UNSAFE_HISTORY', 'lesson has insufficient space for decision markers');
  }
  return schema.validateRecord(record);
}

function proposed(handle, request, history, checkProjection = true) {
  const current = history[history.length - 1].status;
  if (checkProjection) {
    const view = evidence.get(handle, request.id);
    if (!view || view.status !== current) {
      refuse('LEARNING_UNSAFE_HISTORY', 'lesson projection disagrees with history');
    }
  }
  const allowed = request.action === 'reject' ? ['candidate', 'confirmed'] : ['confirmed', 'approved'];
  if (!allowed.includes(current)) refuse('LEARNING_TRANSITION', 'decision is not allowed for this status');
  const status = request.action === 'reject' ? 'rejected' : 'deprecated';
  const record = snapshotFor(history, status);
  const key = decisionKey(request, history, record);
  // The preview binds the current location. The stored event key is independent
  // of location so a verified backup can be restored to a different home.
  const digest = hash(JSON.stringify({ version: 2, directory: path.resolve(handle.dir), key }));
  return { scope: request.scope, id: request.id, action: request.action, from: current, to: status, digest, record };
}

function preview(request) {
  const handle = openFor(request);
  try {
    // Avoid creating a store for an unknown ID. Pin verification and the
    // paginated history to the same lock used by writers.
    if (!handle.get(request.id).record) refuse('LEARNING_UNKNOWN_LESSON', 'lesson was not found');
    return handle.withWriteLock(() => proposed(handle, request, historyOf(handle, request.scope, request.id)));
  } finally {
    handle.close();
  }
}

function apply(request) {
  requireOwnerTerminal('learning management');
  const handle = openFor(request);
  try {
    if (typeof request.digest !== 'string' || !/^[0-9a-f]{64}$/.test(request.digest)) {
      refuse('LEARNING_STALE_PREVIEW', 'a valid preview digest is required');
    }
    if (!handle.get(request.id).record) refuse('LEARNING_UNKNOWN_LESSON', 'lesson was not found');
    return handle.withWriteLock(() => {
      const history = historyOf(handle, request.scope, request.id);
      const last = history[history.length - 1];
      // Retry only if this is the most recent event and the original preview
      // can be reproduced. A later event always invalidates the old digest.
      if (history.length > 1 && last.tags.some((tag) => tag.startsWith('me1-m-'))) {
        const prior = history.slice(0, -1);
        const original = proposed(handle, request, prior, false);
        const markers = markersFor(decisionKey(request, prior, original.record));
        const expected = { ...original.record, tags: [...original.record.tags, linkFor(request.id), ...markers] };
        if (original.digest === request.digest && isDeepStrictEqual(contentOf(last), expected)) {
          return { id: request.id, status: last.status, duplicate: true };
        }
        refuse('LEARNING_STALE_PREVIEW', 'decision preview no longer matches');
      }
      const result = proposed(handle, request, history);
      if (result.digest !== request.digest) refuse('LEARNING_STALE_PREVIEW', 'decision preview no longer matches');
      // Short chunks remain valid schema tokens without resembling secrets.
      const markers = markersFor(decisionKey(request, history, result.record));
      const record = schema.validateRecord({
        ...result.record,
        tags: [...result.record.tags, linkFor(request.id), ...markers],
      });
      handle.append(record);
      return { id: request.id, status: result.to, duplicate: false };
    });
  } finally {
    handle.close();
  }
}

module.exports = { preview, apply };
