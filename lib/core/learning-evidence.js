'use strict';

// Phase 04, p04t2 — learning evidence layer on top of learning-input.js
// normalization and the learning-store.js facade. The learning store keeps
// its record semantics; evidence state is event-sourced into the same project
// journal as additional valid v1 records:
//   * the first record of a lesson is its anchor and its store id is the
//     lesson id;
//   * every accepted, non-duplicate state change appends a snapshot record
//     that copies the anchor content, carries the current status and the
//     accumulated opaque digest evidence, and adds reserved `me1-` marker tags
//     (the lesson link and one event marker).
// Reading a lesson loads the journal, groups records by the link marker and
// replays the markers in sequence order. No live trigger, CLI, global write or
// store change is performed here. See references/learning.md for the format.

const crypto = require('node:crypto');

const input = require('./learning-input.js');
const schema = require('./learning-schema.js');
const store = require('./learning-store.js');

const { RECORD_SCHEMA } = schema;
const MARKER_PREFIX = 'me1-';
const LINK_RE = /^me1-l-([0-9a-f]{16})$/;
const OCCURRENCE_RE = /^me1-x-([0-9a-f]{16})-([0-9a-f]{10})-(\d{1,7})$/;
const VERIFY_RE = /^me1-([pc])-([0-9a-f]{16})-([0-9a-f]{16})-([0-9a-f]{10})-(\d{1,7})$/;
const OUTCOME_RE = /^me1-o-([0-9a-f]{16})-(retrieved|included|applicable|applied|ignored|violated)$/;
const GLOBAL_USAGE = 'gu1-usage';
const GLOBAL_ID = /^GL-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// These are project-local journal records, independent of the global anchor.
// A task digest and contract digest bind a delivery without retaining task prose.
function recordGlobalUsage(projectRoot, usage) {
  const { lessonId, taskId, contractHash, attempt, action } = usage;
  if (!GLOBAL_ID.test(lessonId) || typeof taskId !== 'string' || !taskId.length ||
      Buffer.byteLength(taskId, 'utf8') > 256 || typeof contractHash !== 'string' ||
      !/^[0-9a-f]{64}$/.test(contractHash) || !Number.isSafeInteger(attempt) ||
      attempt < 0 || attempt > 1000000 || !['retrieved', 'included'].includes(action)) {
    throw Object.assign(new Error('Invalid global lesson usage'), { code: 'LEARNING_INVALID' });
  }
  const task = hashText('maestro-global-usage.task.v1:' + taskId).slice(0, 24);
  const tags = [GLOBAL_USAGE, 'gu1-ref-' + lessonId, 'gu1-task-' + task,
    'gu1-attempt-' + attempt, 'gu1-action-' + action];
  const record = {
    schema: RECORD_SCHEMA, title: 'Global lesson usage', category: 'usage',
    description: 'A global lesson was retrieved or included for a task.',
    cause: 'The task requested advisory guidance.',
    correction: 'Review the referenced lesson when needed.',
    prevention: 'Record application only after it is observed.',
    status: 'candidate', tags, technologies: [], os: [], components: [],
    evidence: [{ kind: 'digest', sha256: contractHash }],
  };
  const handle = store.open({ scope: 'project', projectRoot });
  try {
    return handle.withWriteLock(() => {
      const existing = handle.findGlobalUsage(record).record;
      if (existing) return { duplicate: true, id: existing.id };
      return { duplicate: false, ...handle.append(record) };
    });
  } finally {
    handle.close();
  }
}

// The usage projection reports only explicitly recorded events.
function globalUsage(projectRoot) {
  const handle = store.open({ scope: 'project', projectRoot });
  try {
    const events = [];
    const counts = { retrieved: 0, included: 0 };
    for (const record of listAllRecords(handle)) {
      if (!record.tags.includes(GLOBAL_USAGE)) continue;
      const ref = record.tags.find((tag) => tag.startsWith('gu1-ref-'))?.slice(8);
      const task = record.tags.find((tag) => /^gu1-task-[0-9a-f]{24}$/.test(tag))?.slice(9);
      const attempt = record.tags.find((tag) => /^gu1-attempt-\d{1,7}$/.test(tag))?.slice(12);
      const action = record.tags.find((tag) => /^gu1-action-(retrieved|included)$/.test(tag))?.slice(11);
      if (!ref || !GLOBAL_ID.test(ref) || !task || attempt === undefined ||
          Number(attempt) > 1000000 || !action || record.evidence.length !== 1) continue;
      events.push({ lessonId: ref, task, contractHash: record.evidence[0].sha256,
        attempt: Number(attempt), action });
      counts[action]++;
    }
    return { events, counts };
  } finally {
    handle.close();
  }
}
const LIST_PAGE = 1000;
const MAX_EVIDENCE = schema.LIMITS.evidence;
const MAX_TAGS = schema.LIMITS.collection;
const CANDIDATE_CONFIDENCE = 0.3;
const VERIFIED_BASE_CONFIDENCE = 0.6;
const CORROBORATION_STEP = 0.05;
const CORROBORATION_CAP = 0.2;
const CONTRADICTION_PENALTY = 0.25;
const CONTRADICTION_PENALTY_CAP = 0.55;
const MIN_CONFIDENCE = 0.05;
const MAX_CONFIDENCE = 0.95;

function hashText(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function linkKeyOf(lessonId) {
  return hashText(`maestro-evidence.link.v1:${lessonId}`).slice(0, 16);
}

function eventKeyOf(eventId) {
  return hashText(`maestro-evidence.event.v1:${eventId}`).slice(0, 16);
}

function revisionKeyOf(contractRevision) {
  return hashText(`maestro-evidence.revision.v1:${contractRevision}`).slice(0, 10);
}

function proofKeyOf(proof) {
  const digests = [...new Set(proof.evidence.map((item) => item.sha256))].sort().join(',');
  const text = [
    'maestro-evidence.proof.v1',
    proof.reviewer,
    proof.verdict,
    proof.contractRevision,
    proof.attempt,
    digests,
  ].join(':');
  return hashText(text).slice(0, 16);
}

function linkTagFor(lessonId) {
  return `${MARKER_PREFIX}l-${linkKeyOf(lessonId)}`;
}

function occurrenceTag(eventKey, revHash, attempt) {
  return `${MARKER_PREFIX}x-${eventKey}-${revHash}-${attempt}`;
}

function verificationTag(kind, eventKey, proofKey, revHash, attempt) {
  return `${MARKER_PREFIX}${kind}-${eventKey}-${proofKey}-${revHash}-${attempt}`;
}

function emptyOutcomes() {
  return Object.fromEntries(input.ACTIONS.map((action) => [action, 0]));
}

function isReservedTag(tag) {
  return typeof tag === 'string' && tag.startsWith(MARKER_PREFIX);
}

function cleanTags(tags) {
  return (Array.isArray(tags) ? tags : []).filter((tag) => !isReservedTag(tag)).slice();
}

function originalTags(record) {
  return cleanTags(record.tags);
}

function linkOf(record) {
  const tags = Array.isArray(record.tags) ? record.tags : [];
  for (const tag of tags) {
    const match = LINK_RE.exec(tag);
    if (match) return match[1];
  }
  return null;
}

function markerOf(record) {
  const tags = Array.isArray(record.tags) ? record.tags : [];
  for (const tag of tags) {
    let match = OCCURRENCE_RE.exec(tag);
    if (match) {
      return { kind: 'x', eventKey: match[1], revHash: match[2], attempt: Number(match[3]) };
    }
    match = VERIFY_RE.exec(tag);
    if (match) {
      return {
        kind: match[1],
        eventKey: match[2],
        proofKey: match[3],
        revHash: match[4],
        attempt: Number(match[5]),
      };
    }
    match = OUTCOME_RE.exec(tag);
    if (match) return { kind: 'o', eventKey: match[1], action: match[2] };
  }
  return null;
}

function addDigest(list, item) {
  if (list.some((existing) => existing.sha256 === item.sha256)) return;
  if (list.length >= MAX_EVIDENCE) list.shift();
  list.push({ kind: item.kind, sha256: item.sha256 });
}

function unionEvidence(base, extra) {
  const merged = [];
  for (const item of base) addDigest(merged, item);
  for (const item of extra) addDigest(merged, item);
  return merged;
}

function listAllRecords(handle) {
  const records = [];
  let after = 0;
  for (;;) {
    const page = handle.list({ limit: LIST_PAGE, after });
    for (const record of page.records) records.push(record);
    if (!page.next || page.records.length === 0 || page.next <= after) break;
    after = page.next;
  }
  return records;
}

// Groups journal records by lesson link: an anchor record (no link marker) owns
// the group keyed by the link hash of its own id; snapshot records carry the
// link marker of the anchor they extend. Journals written without evidence
// markers are single-record anchors too, so stored lessons added directly stay
// readable.
function loadGroups(handle) {
  const records = listAllRecords(handle);
  const byKey = new Map();
  const groups = [];
  for (const record of records) {
    if (record.tags.includes(GLOBAL_USAGE)) continue;
    const link = linkOf(record);
    if (link) {
      let group = byKey.get(link);
      if (!group) {
        group = { key: link, anchorId: null, anchor: null, snapshots: [] };
        byKey.set(link, group);
        groups.push(group);
      }
      group.snapshots.push(record);
      continue;
    }
    const key = linkKeyOf(record.id);
    let group = byKey.get(key);
    if (!group) {
      group = { key, anchorId: record.id, anchor: record, snapshots: [] };
      byKey.set(key, group);
      groups.push(group);
    } else if (!group.anchor) {
      group.anchor = record;
      group.anchorId = record.id;
    }
  }
  return groups;
}

function replayGroup(group) {
  const records = group.anchor ? [group.anchor, ...group.snapshots] : group.snapshots;
  const state = {
    anchorId: group.anchorId,
    status: group.anchor ? group.anchor.status : null,
    occurrences: group.anchor && !markerOf(group.anchor) ? 1 : 0,
    verifications: 0,
    contradictions: 0,
    outcomes: emptyOutcomes(),
    repeatedAfterRetrieval: 0,
    pendingRetrieval: false,
    events: new Set(),
    proofKeys: new Set(),
    binding: null,
    evidence: [],
    sawMarker: false,
  };
  for (const record of records) {
    state.status = record.status;
    for (const item of record.evidence) addDigest(state.evidence, item);
    const marker = markerOf(record);
    if (!marker) continue;
    state.sawMarker = true;
    state.events.add(marker.eventKey);
    if (marker.kind === 'x') {
      if (state.occurrences > 0 && state.pendingRetrieval) state.repeatedAfterRetrieval += 1;
      state.occurrences += 1;
      state.binding = { revHash: marker.revHash, attempt: marker.attempt };
    } else if (marker.kind === 'p') {
      state.verifications += 1;
      state.proofKeys.add(marker.proofKey);
    } else if (marker.kind === 'c') {
      state.contradictions += 1;
      state.proofKeys.add(marker.proofKey);
    } else if (marker.kind === 'o') {
      state.outcomes[marker.action] += 1;
      if (marker.action === 'retrieved') state.pendingRetrieval = true;
      else if (marker.action === 'applied' || marker.action === 'ignored') state.pendingRetrieval = false;
    }
  }
  if (!state.sawMarker && group.anchor) state.occurrences = 1;
  return state;
}

function projectGroups(handle) {
  const groups = loadGroups(handle);
  const states = groups.map((group) => (group.anchor ? replayGroup(group) : null));
  return { groups, states };
}

function variationKeyOfRecord(record) {
  const component = Array.isArray(record.components) && record.components.length > 0 ? record.components[0] : '';
  return input.normalizeVariationKey({ category: record.category, component });
}

function matchKeyOfRecord(record) {
  return `${variationKeyOfRecord(record)}|${input.normalizeCauseKey(record.cause)}`;
}

function variationOfFor(groups, index) {
  const group = groups[index];
  if (!group || !group.anchor) return null;
  const variationKey = variationKeyOfRecord(group.anchor);
  const matchKey = matchKeyOfRecord(group.anchor);
  for (let i = 0; i < index; i += 1) {
    const candidate = groups[i];
    if (!candidate || !candidate.anchor) continue;
    if (variationKeyOfRecord(candidate.anchor) === variationKey && matchKeyOfRecord(candidate.anchor) !== matchKey) {
      return candidate.anchorId;
    }
  }
  return null;
}

function confidenceOf(state) {
  let confidence = CANDIDATE_CONFIDENCE;
  if (state.verifications > 0) {
    const bonus = Math.min(CORROBORATION_CAP, CORROBORATION_STEP * (state.verifications - 1));
    confidence = VERIFIED_BASE_CONFIDENCE + bonus;
  }
  const penalty = Math.min(CONTRADICTION_PENALTY_CAP, CONTRADICTION_PENALTY * state.contradictions);
  confidence -= penalty;
  if (confidence < MIN_CONFIDENCE) confidence = MIN_CONFIDENCE;
  if (confidence > MAX_CONFIDENCE) confidence = MAX_CONFIDENCE;
  return Math.round(confidence * 1000) / 1000;
}

function suspendedOf(state) {
  return state.contradictions > 0;
}

// buildRecord copies the immutable lesson content from the anchor and writes
// the supplied status, accumulated opaque digests and tags, preserving the
// optional typed metadata a directly seeded anchor may carry.
function buildRecord(anchor, status, evidence, tags) {
  const record = {
    schema: RECORD_SCHEMA,
    title: anchor.title,
    category: anchor.category,
    description: anchor.description,
    cause: anchor.cause,
    correction: anchor.correction,
    prevention: anchor.prevention,
    status,
    tags: tags.slice(),
    technologies: anchor.technologies.slice(),
    os: anchor.os.slice(),
    components: anchor.components.slice(),
    evidence: evidence.map((item) => ({ kind: item.kind, sha256: item.sha256 })),
  };
  if (anchor.versions !== undefined) record.versions = { ...anchor.versions };
  if (anchor.topic !== undefined) record.topic = anchor.topic;
  if (anchor.choice !== undefined) record.choice = anchor.choice;
  return schema.validateRecord(record);
}

function variationField(groups, index) {
  const variationOf = variationOfFor(groups, index);
  return variationOf ? { variationOf } : {};
}

function captureResult(state, duplicate, groups, index) {
  return {
    accepted: true,
    duplicate,
    lessonId: state.anchorId,
    status: state.status,
    occurrences: state.occurrences,
    confidence: confidenceOf(state),
    ...variationField(groups, index),
  };
}

function verifyResult(state, duplicate) {
  return {
    accepted: true,
    duplicate,
    lessonId: state.anchorId,
    status: state.status,
    confidence: confidenceOf(state),
    verifications: state.verifications,
    contradictions: state.contradictions,
    suspended: suspendedOf(state),
  };
}

function refusalResult(reason, state, lessonId) {
  return {
    accepted: false,
    reason,
    lessonId: state ? state.anchorId : lessonId,
    status: state ? state.status : null,
    confidence: state ? confidenceOf(state) : null,
    verifications: state ? state.verifications : 0,
    contradictions: state ? state.contradictions : 0,
    suspended: state ? suspendedOf(state) : false,
  };
}

function capture(handle, observation) {
  const normalized = input.normalizeObservation(observation);
  if (!normalized.accepted) return normalized;
  return handle.withWriteLock(() => captureLocked(handle, normalized));
}

function captureLocked(handle, normalized) {
  let projection = projectGroups(handle);
  const eventKey = eventKeyOf(normalized.observation.eventId);
  const duplicateIndex = projection.states.findIndex((state) => state && state.events.has(eventKey));
  if (duplicateIndex !== -1) {
    return captureResult(projection.states[duplicateIndex], true, projection.groups, duplicateIndex);
  }

  const matchKey = `${normalized.variationKey}|${normalized.causeKey}`;
  let matchIndex = -1;
  for (let i = 0; i < projection.groups.length; i += 1) {
    const group = projection.groups[i];
    if (group.anchor && matchKeyOfRecord(group.anchor) === matchKey) {
      matchIndex = i;
      break;
    }
  }

  const revHash = revisionKeyOf(normalized.observation.contractRevision);
  const attempt = normalized.observation.attempt;

  if (matchIndex !== -1) {
    const group = projection.groups[matchIndex];
    const state = projection.states[matchIndex];
    const evidence = unionEvidence(state.evidence, normalized.record.evidence);
    const tags = originalTags(group.anchor)
      .slice(0, MAX_TAGS - 2)
      .concat([linkTagFor(group.anchorId), occurrenceTag(eventKey, revHash, attempt)]);
    const snapshot = buildRecord(group.anchor, state.status, evidence, tags);
    handle.append(snapshot);
    projection = projectGroups(handle);
    const updatedIndex = projection.groups.findIndex((candidate) => candidate.anchorId === group.anchorId);
    return captureResult(projection.states[updatedIndex], false, projection.groups, updatedIndex);
  }

  const anchorTags = cleanTags(normalized.record.tags)
    .slice(0, MAX_TAGS - 1)
    .concat([occurrenceTag(eventKey, revHash, attempt)]);
  const anchorRecord = buildRecord(normalized.record, normalized.record.status, normalized.record.evidence, anchorTags);
  const { id } = handle.append(anchorRecord);
  projection = projectGroups(handle);
  const createdIndex = projection.groups.findIndex((candidate) => candidate.anchorId === id);
  return captureResult(projection.states[createdIndex], false, projection.groups, createdIndex);
}

function verify(handle, rawProof) {
  const proof = input.normalizeProof(rawProof);
  return handle.withWriteLock(() => verifyLocked(handle, proof));
}

function verifyLocked(handle, proof) {
  const projection = projectGroups(handle);
  const index = projection.groups.findIndex((group) => group.anchor && group.anchorId === proof.lessonId);

  if (index === -1) return refusalResult('UNKNOWN_LESSON', null, proof.lessonId);
  const group = projection.groups[index];
  const state = projection.states[index];

  if (!proof.independent) return refusalResult('NOT_INDEPENDENT', state);

  const eventKey = eventKeyOf(proof.eventId);
  const proofKey = proofKeyOf(proof);
  if (state.events.has(eventKey) || state.proofKeys.has(proofKey)) {
    return verifyResult(state, true);
  }

  const revHash = revisionKeyOf(proof.contractRevision);
  if (!state.binding || state.binding.revHash !== revHash || state.binding.attempt !== proof.attempt) {
    return refusalResult('STALE_EVIDENCE', state);
  }

  const evidence = unionEvidence(state.evidence, proof.evidence);
  const status = proof.verdict === 'pass' && state.status === 'candidate' ? 'confirmed' : state.status;
  const kind = proof.verdict === 'pass' ? 'p' : 'c';
  const tags = originalTags(group.anchor)
    .slice(0, MAX_TAGS - 2)
    .concat([linkTagFor(group.anchorId), verificationTag(kind, eventKey, proofKey, revHash, proof.attempt)]);
  const snapshot = buildRecord(group.anchor, status, evidence, tags);
  handle.append(snapshot);
  const after = projectGroups(handle);
  const updatedIndex = after.groups.findIndex((candidate) => candidate.anchorId === group.anchorId);
  return verifyResult(after.states[updatedIndex], false);
}

function outcomeResult(state, duplicate) {
  return {
    accepted: true,
    duplicate,
    lessonId: state.anchorId,
    status: state.status,
    outcomes: { ...state.outcomes },
  };
}

function outcome(handle, rawOutcome) {
  const normalized = input.normalizeOutcome(rawOutcome);
  if (!normalized.accepted) return normalized;
  return handle.withWriteLock(() => outcomeLocked(handle, normalized));
}

function outcomeLocked(handle, normalized) {
  const { eventId, lessonId, action } = normalized.outcome;
  const projection = projectGroups(handle);
  const index = projection.groups.findIndex((group) => group.anchor && group.anchorId === lessonId);
  if (index === -1) return { accepted: false, reason: 'UNKNOWN_LESSON' };
  const state = projection.states[index];
  const eventKey = eventKeyOf(eventId);
  if (state.events.has(eventKey)) return outcomeResult(state, true);

  const group = projection.groups[index];
  const tags = originalTags(group.anchor)
    .slice(0, MAX_TAGS - 2)
    .concat([linkTagFor(lessonId), `${MARKER_PREFIX}o-${eventKey}-${action}`]);
  handle.append(buildRecord(group.anchor, state.status, state.evidence, tags));
  const after = projectGroups(handle);
  const updatedIndex = after.groups.findIndex((candidate) => candidate.anchorId === lessonId);
  return outcomeResult(after.states[updatedIndex], false);
}

function get(handle, id) {
  const projection = projectGroups(handle);
  const index = projection.groups.findIndex((group) => group.anchor && group.anchorId === id);
  if (index === -1) return null;
  const group = projection.groups[index];
  const state = projection.states[index];
  const record = buildRecord(group.anchor, state.status, state.evidence, originalTags(group.anchor));
  const view = {
    id,
    record,
    status: state.status,
    confidence: confidenceOf(state),
    occurrences: state.occurrences,
    verifications: state.verifications,
    contradictions: state.contradictions,
    suspended: suspendedOf(state),
    outcomes: { ...state.outcomes },
    repeatedAfterRetrieval: state.repeatedAfterRetrieval,
  };
  const variationOf = variationOfFor(projection.groups, index);
  if (variationOf) view.variationOf = variationOf;
  return view;
}

function stats(handle) {
  const projection = projectGroups(handle);
  const out = {
    lessons: 0,
    candidates: 0,
    confirmed: 0,
    approved: 0,
    occurrences: 0,
    verifications: 0,
    contradictions: 0,
    outcomes: emptyOutcomes(),
    repeatedAfterRetrieval: 0,
  };
  for (const state of projection.states) {
    if (!state) continue;
    out.lessons += 1;
    if (state.status === 'candidate') out.candidates += 1;
    else if (state.status === 'confirmed') out.confirmed += 1;
    else if (state.status === 'approved') out.approved += 1;
    out.occurrences += state.occurrences;
    out.verifications += state.verifications;
    out.contradictions += state.contradictions;
    for (const action of input.ACTIONS) out.outcomes[action] += state.outcomes[action];
    out.repeatedAfterRetrieval += state.repeatedAfterRetrieval;
  }
  return out;
}

module.exports = {
  MARKER_PREFIX,
  capture,
  verify,
  outcome,
  get,
  stats,
  recordGlobalUsage,
  globalUsage,
};
