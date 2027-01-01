'use strict';

// Phase 04 input boundary (p04t1): pure normalization of typed failure
// observations, explicit verification proofs and outcome events. Validation is
// shared with learning-schema.js; nothing here reads the filesystem, reads the
// environment or mutates a journal. Refusals use LEARNING_INVALID (schema,
// bounds, English prose, raw evidence) or LEARNING_UNSAFE (instructions,
// secrets, URLs, private paths) and never echo the rejected text.

const schema = require('./learning-schema.js');

const FAILURE_TYPES = Object.freeze([
  'review-finding',
  'task-rework',
  'failed-verification',
  'acceptance-failure',
  'integration-failure',
  'tool-outcome',
  'setup-violation',
  'owner-correction',
]);
const NOISE_TYPES = Object.freeze({
  cancelled: 'CANCELLED',
  'expected-failure': 'EXPECTED_FAILURE',
  'transient-outage': 'TRANSIENT_OUTAGE',
});
const IGNORED = Object.freeze({
  CANCELLED: 'CANCELLED',
  EXPECTED_FAILURE: 'EXPECTED_FAILURE',
  TRANSIENT_OUTAGE: 'TRANSIENT_OUTAGE',
  AMBIGUOUS_NONZERO_EXIT: 'AMBIGUOUS_NONZERO_EXIT',
});
const KNOWN_TYPES = new Set([...FAILURE_TYPES, ...Object.keys(NOISE_TYPES)]);
const CATEGORIES = Object.freeze([
  'implementation',
  'architecture',
  'planning',
  'delegation',
  'verification',
  'integration',
  'testing',
  'environment',
  'tooling',
  'security',
  'performance',
  'preference',
]);
const TYPE_CATEGORY = new Map([
  ['review-finding', 'verification'],
  ['task-rework', 'implementation'],
  ['failed-verification', 'verification'],
  ['acceptance-failure', 'testing'],
  ['integration-failure', 'integration'],
  ['tool-outcome', 'tooling'],
  ['setup-violation', 'architecture'],
  ['owner-correction', 'preference'],
]);
const CATEGORY_ALIASES = new Map([
  ['owner-preference', 'preference'],
  ['owner-preferences', 'preference'],
  ['owner', 'preference'],
  ['test', 'testing'],
  ['tests', 'testing'],
  ['tools', 'tooling'],
  ['environment', 'environment'],
]);
const ACTIONS = Object.freeze(['retrieved', 'included', 'applicable', 'applied', 'ignored', 'violated']);
const ACTION_SET = new Set(ACTIONS);
const OBSERVATION_FIELDS = new Set([
  'eventId',
  'type',
  'category',
  'component',
  'cause',
  'correction',
  'prevention',
  'summary',
  'actor',
  'contractRevision',
  'attempt',
  'tags',
  'technologies',
  'os',
  'evidence',
  'exitCode',
]);
const PROOF_FIELDS = new Set([
  'eventId',
  'lessonId',
  'verdict',
  'implementer',
  'reviewer',
  'contractRevision',
  'attempt',
  'evidence',
]);
const OUTCOME_FIELDS = new Set(['eventId', 'lessonId', 'action']);
const LESSON_ID_RE = /^(?:PL|GL)-[A-Za-z0-9][A-Za-z0-9-]*$/;
const CONTRACT_REVISION_HASH_RE = /^[0-9a-f]{64}$/;
const DEFAULT_CORRECTION = 'Correct the cause and verify the correction.';
const DEFAULT_PREVENTION = 'Check the cause before the task and avoid the same failure.';
const MAX_ATTEMPT = 1000000;
const MAX_EXIT_CODE = 1000000;

function invalid(message) {
  const err = new Error(message);
  err.code = 'LEARNING_INVALID';
  return err;
}

function has(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function assertPlainInput(value, label, allowed) {
  if (!schema.isPlainObject(value)) throw invalid(`${label} must be a plain object`);
  schema.assertDepth(value, 0, new Set());
  for (const key of Object.getOwnPropertyNames(value)) {
    if (!allowed.has(key)) throw invalid(`${label} has an unknown field`);
  }
}

function assertAttempt(value, field) {
  if (!Number.isInteger(value) || value < 1 || value > MAX_ATTEMPT) {
    throw invalid(`${field} must be a positive bounded integer`);
  }
}

function assertExitCode(value) {
  if (!Number.isInteger(value) || value < -MAX_EXIT_CODE || value > MAX_EXIT_CODE) {
    throw invalid('exitCode must be a bounded integer');
  }
}

function assertLessonId(value) {
  schema.assertEnglishToken(value, { field: 'lessonId' });
  if (!LESSON_ID_RE.test(value)) throw invalid('lessonId must be a PL- or GL- learning id');
}

// A contract revision is either an opaque sha256 digest (the fixture contract
// hash) or a short safe token such as rev-1. The explicit 64-hex form is
// validated by shape, not passed through the generic secret heuristic.
function assertContractRevision(value) {
  if (typeof value !== 'string') throw invalid('contractRevision must be a string');
  if (CONTRACT_REVISION_HASH_RE.test(value)) return value;
  schema.assertEnglishToken(value, { field: 'contractRevision' });
  return value;
}

function validatePresentObservationFields(raw) {
  if (has(raw, 'eventId')) schema.assertEnglishToken(raw.eventId, { field: 'eventId' });
  if (has(raw, 'category')) schema.assertEnglishToken(raw.category, { field: 'category' });
  if (has(raw, 'component')) schema.assertEnglishToken(raw.component, { field: 'component' });
  if (has(raw, 'cause')) schema.assertEnglishText(raw.cause, { field: 'cause' });
  if (has(raw, 'correction')) schema.assertEnglishText(raw.correction, { field: 'correction' });
  if (has(raw, 'prevention')) schema.assertEnglishText(raw.prevention, { field: 'prevention' });
  if (has(raw, 'summary')) schema.assertEnglishText(raw.summary, { field: 'summary' });
  if (has(raw, 'actor')) schema.assertEnglishToken(raw.actor, { field: 'actor' });
  if (has(raw, 'contractRevision')) assertContractRevision(raw.contractRevision);
  if (has(raw, 'attempt')) assertAttempt(raw.attempt, 'attempt');
  if (has(raw, 'tags')) schema.validateTokenArray(raw.tags, 'tags');
  if (has(raw, 'technologies')) schema.validateTokenArray(raw.technologies, 'technologies');
  if (has(raw, 'os')) schema.validateTokenArray(raw.os, 'os');
  if (has(raw, 'evidence')) schema.validateEvidence(raw.evidence);
  if (has(raw, 'exitCode')) assertExitCode(raw.exitCode);
}

function classifyCategory(value, type) {
  if (typeof value === 'string') {
    const lower = value.toLowerCase();
    const mapped = CATEGORY_ALIASES.get(lower) || lower;
    if (CATEGORIES.includes(mapped)) return mapped;
  }
  return TYPE_CATEGORY.get(type) || 'implementation';
}

// Lowercase tokenization used to compare causes across case, punctuation and
// whitespace. Technical tokens such as C#, .NET, EACCES and C++ stay intact.
function normalizeCauseKey(text) {
  if (typeof text !== 'string') throw invalid('cause key input must be a string');
  return text
    .toLowerCase()
    .replace(/[^a-z0-9.#+_-]+/g, ' ')
    .split(' ')
    .map((token) => token.replace(/^[-_]+|[-_.]+$/g, ''))
    .filter((token) => token.length > 0)
    .join(' ');
}

// Grouping key for possible variation links: bounded category and component.
function normalizeVariationKey({ category, component } = {}) {
  const categoryKey = typeof category === 'string' ? category.trim().toLowerCase() : '';
  const componentKey = typeof component === 'string' ? component.trim().toLowerCase() : '';
  return `${categoryKey}|${componentKey}`;
}

function clampProse(text, maxBytes) {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let cut = text.slice(0, maxBytes);
  const lastSpace = cut.lastIndexOf(' ');
  if (lastSpace > 0) cut = cut.slice(0, lastSpace);
  return cut.trim();
}

function copyEvidence(evidence) {
  return evidence.map((item) => ({ kind: item.kind, sha256: item.sha256 }));
}

function tokenList(raw, field) {
  if (!has(raw, field)) return [];
  return raw[field].slice();
}

function buildCandidateRecord(normalized) {
  const summary = normalized.summary;
  const title = clampProse(summary, schema.LIMITS.titleBytes);
  const descriptionText = summary === normalized.cause ? normalized.cause : `${summary} ${normalized.cause}`;
  const description = clampProse(descriptionText, schema.LIMITS.proseBytes);
  const record = {
    schema: schema.RECORD_SCHEMA,
    title,
    category: normalized.category,
    description,
    cause: normalized.cause,
    correction: normalized.correction,
    prevention: normalized.prevention,
    status: 'candidate',
    tags: normalized.tags.slice(),
    technologies: normalized.technologies.slice(),
    os: normalized.os.slice(),
    components: [normalized.component],
    evidence: copyEvidence(normalized.evidence),
  };
  return schema.validateRecord(record);
}

// normalizeObservation(observation) -> either
//   { accepted: false, ignored: 'CANCELLED' | 'EXPECTED_FAILURE' |
//     'TRANSIENT_OUTAGE' | 'AMBIGUOUS_NONZERO_EXIT' }
// or
//   { accepted: true, scope: 'project', category, causeKey, variationKey,
//     observation, record }
// record is a valid v1 candidate record built from the normalized fields.
function normalizeObservation(observation) {
  assertPlainInput(observation, 'observation', OBSERVATION_FIELDS);
  if (typeof observation.type !== 'string' || !KNOWN_TYPES.has(observation.type)) {
    throw invalid('observation type is not supported');
  }
  const type = observation.type;
  validatePresentObservationFields(observation);

  if (has(NOISE_TYPES, type)) {
    return { accepted: false, ignored: NOISE_TYPES[type] };
  }
  if (
    type === 'tool-outcome' &&
    has(observation, 'exitCode') &&
    observation.exitCode !== 0 &&
    !has(observation, 'cause') &&
    !has(observation, 'category')
  ) {
    return { accepted: false, ignored: IGNORED.AMBIGUOUS_NONZERO_EXIT };
  }

  for (const field of ['eventId', 'component', 'cause', 'actor', 'contractRevision', 'attempt', 'evidence']) {
    if (!has(observation, field)) throw invalid(`observation is missing the required field ${field}`);
  }
  if (observation.evidence.length === 0) {
    throw invalid('evidence must contain at least one typed digest');
  }

  const category = classifyCategory(observation.category, type);
  const cause = observation.cause.trim();
  const summary = has(observation, 'summary') ? observation.summary.trim() : cause;
  const correction = has(observation, 'correction') ? observation.correction.trim() : DEFAULT_CORRECTION;
  const prevention = has(observation, 'prevention') ? observation.prevention.trim() : DEFAULT_PREVENTION;
  const normalized = {
    eventId: observation.eventId,
    type,
    category,
    component: observation.component,
    cause,
    correction,
    prevention,
    summary,
    actor: observation.actor,
    contractRevision: observation.contractRevision,
    attempt: observation.attempt,
    tags: tokenList(observation, 'tags'),
    technologies: tokenList(observation, 'technologies'),
    os: tokenList(observation, 'os'),
    evidence: copyEvidence(observation.evidence),
  };

  return {
    accepted: true,
    scope: 'project',
    category,
    causeKey: normalizeCauseKey(normalized.cause),
    variationKey: normalizeVariationKey({ category, component: normalized.component }),
    observation: normalized,
    record: buildCandidateRecord(normalized),
  };
}

// normalizeProof(proof) -> normalized proof with `independent`. Throws
// LEARNING_INVALID / LEARNING_UNSAFE; semantic checks (self review, stale
// revision, unknown lesson) stay with the evidence layer.
function normalizeProof(proof) {
  assertPlainInput(proof, 'proof', PROOF_FIELDS);
  for (const field of ['eventId', 'lessonId', 'verdict', 'implementer', 'reviewer', 'contractRevision', 'attempt', 'evidence']) {
    if (!has(proof, field)) throw invalid(`proof is missing the required field ${field}`);
  }
  schema.assertEnglishToken(proof.eventId, { field: 'eventId' });
  assertLessonId(proof.lessonId);
  if (proof.verdict !== 'pass' && proof.verdict !== 'fail') {
    throw invalid('verdict must be pass or fail');
  }
  schema.assertEnglishToken(proof.implementer, { field: 'implementer' });
  schema.assertEnglishToken(proof.reviewer, { field: 'reviewer' });
  assertContractRevision(proof.contractRevision);
  assertAttempt(proof.attempt, 'attempt');
  schema.validateEvidence(proof.evidence);
  if (proof.evidence.length === 0) {
    throw invalid('evidence must contain at least one typed digest');
  }
  return {
    eventId: proof.eventId,
    lessonId: proof.lessonId,
    verdict: proof.verdict,
    implementer: proof.implementer,
    reviewer: proof.reviewer,
    contractRevision: proof.contractRevision,
    attempt: proof.attempt,
    evidence: copyEvidence(proof.evidence),
    independent: proof.implementer !== proof.reviewer,
  };
}

// normalizeOutcome(event) -> { accepted: false, reason: 'UNKNOWN_ACTION' } for
// an unknown action, else { accepted: true, outcome: { eventId, lessonId,
// action } }. Schema and unsafe content throw LEARNING_INVALID /
// LEARNING_UNSAFE.
function normalizeOutcome(event) {
  assertPlainInput(event, 'outcome', OUTCOME_FIELDS);
  for (const field of ['eventId', 'lessonId', 'action']) {
    if (!has(event, field)) throw invalid(`outcome is missing the required field ${field}`);
  }
  schema.assertEnglishToken(event.eventId, { field: 'eventId' });
  assertLessonId(event.lessonId);
  if (typeof event.action !== 'string') throw invalid('action must be a string');
  if (!ACTION_SET.has(event.action)) return { accepted: false, reason: 'UNKNOWN_ACTION' };
  return {
    accepted: true,
    outcome: {
      eventId: event.eventId,
      lessonId: event.lessonId,
      action: event.action,
    },
  };
}

module.exports = {
  FAILURE_TYPES,
  NOISE_TYPES,
  IGNORED,
  CATEGORIES,
  ACTIONS,
  classifyCategory,
  normalizeCauseKey,
  normalizeVariationKey,
  normalizeObservation,
  normalizeProof,
  normalizeOutcome,
};
