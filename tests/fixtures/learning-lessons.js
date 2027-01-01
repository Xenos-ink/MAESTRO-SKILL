'use strict';

// Shared deterministic lesson fixtures for the tests/learning-*.test.js suites
// (phase 01, task p01t3). This module holds NO learning implementation: it
// only builds valid English-only lesson records, typed evidence observations
// and verification proofs, sanitized global proposal drafts, paired Arabic and
// English queries with relevance labels, and the deterministic 10,000 and
// 100,000 English lesson corpus used by the retrieval recall benchmark.
//
// House rules:
//   * every record is valid for the Phase 03 v1 core record contract
//     (tests/learning-store.test.js): English prose only, bounded fields and
//     opaque digest evidence only;
//   * the v1 core record metadata permits exactly three optional typed fields
//     per the frozen PLAN (sections 2-3 and 5): `versions` (technology token
//     -> simple range string such as '>=20' or '<18'), and `topic` / `choice`
//     (stable decision topic token and structured choice token for conflict
//     precedence). No other record field is accepted; the store validates the
//     metadata types at every write (pinned by the metadata test in
//     tests/learning-retrieval.test.js);
//   * nothing here writes to disk; tests copy the values into their own
//     tests/fixtures/learning.js sandbox.
//
// Exports:
//   RECORD_SCHEMA        'maestro-learning.record.v1'
//   ALL_OS               ['windows', 'linux', 'macos']
//   SCALE_SIZES          [10000, 100000]
//   sha256(text)         hex sha256 of a UTF-8 string
//   digest(text)         { kind: 'digest', sha256 }
//   record(overrides)    one valid record with the defaults merged
//   LESSONS              named verified project lessons (English prose, node)
//   QUERIES              paired Arabic/English queries over LESSONS with
//                        relevance labels by LESSONS key (relevant: [])
//                        marks a no-match query
//   observation(o)       typed failure observation for learning-evidence
//   verification(o)      explicit immutable verification proof for
//                        learning-evidence (o.lessonId filled by the caller)
//   draft(o)             sanitized global proposal draft JSON
//   scaleRecord(i)       distinct English lesson at index i
//   scaleBatch(off, n)   scaleRecord(off) .. scaleRecord(off + n - 1)
//   scaleQueries(size)   paired Arabic/English queries for the size corpus
//                        with relevantIndexes ([] marks a no-match query)
//
// Determinism of the scale corpus: index i decomposes bijectively into
//   component = COMPONENTS[i % 25]
//   failure   = FAILURES[floor(i / 25) % 20]
//   error     = ERRORS[floor(i / 500) % 20]
//   qualifier = QUALIFIERS[floor(i / 10000) % 10]
// (25 * 20 * 20 * 10 = 100,000), so every index below 100,000 carries a
// unique combination and each query targets exactly one known relevant lesson.

const crypto = require('node:crypto');

const RECORD_SCHEMA = 'maestro-learning.record.v1';
const ALL_OS = ['windows', 'linux', 'macos'];
const SCALE_SIZES = [10000, 100000];

function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

function digest(text) {
  return { kind: 'digest', sha256: sha256(text) };
}

function record(overrides = {}) {
  return {
    schema: RECORD_SCHEMA,
    title: 'Retry a rename that fails while the target file is busy',
    category: 'implementation',
    description: 'A rename onto a busy file failed with EPERM while another process held it open.',
    cause: 'Another process held the target file open during the rename.',
    correction: 'Retry the rename with a short backoff before giving up.',
    prevention: 'Use the shared retry helper for every rename in the file system module.',
    status: 'candidate',
    tags: ['windows', 'rename', 'retry'],
    technologies: ['node'],
    os: [...ALL_OS],
    components: ['fsx'],
    evidence: [digest('fixture:default-record')],
    ...overrides,
  };
}

// Small shared verified lesson set (Phase 04-09 fixtures). All lessons are
// applicable to a Node project on any platform; they differ in category,
// components, tags and prose so search, precedence and monitor tests can use
// known IDs and titles.
const LESSONS = {
  renameBusy: record({
    title: 'Retry a rename that fails while the target file is busy',
    category: 'implementation',
    description:
      'A rename onto a busy file failed with EPERM while another process held the target file open.',
    cause: 'Another process held the target file open during the rename.',
    correction: 'Retry the rename with a short backoff before reporting EPERM.',
    prevention: 'Use the shared retry helper for every rename in the fsx module.',
    status: 'confirmed',
    tags: ['rename', 'busy', 'retry', 'EPERM'],
    technologies: ['node'],
    os: [...ALL_OS],
    components: ['fsx'],
    evidence: [digest('lesson:rename-busy')],
  }),
  powershellQuoting: record({
    title: 'Quote PowerShell arguments that contain spaces',
    category: 'tooling',
    description: 'A PowerShell command split one argument that contained spaces.',
    cause: 'The argument was passed to PowerShell without quoting.',
    correction: 'Quote every argument that contains spaces before invoking PowerShell.',
    prevention: 'Use an argument array and quote values with spaces in shell commands.',
    status: 'confirmed',
    tags: ['powershell', 'quoting', 'arguments', 'shell'],
    technologies: ['node'],
    os: [...ALL_OS],
    components: ['shell'],
    evidence: [digest('lesson:powershell-quoting')],
  }),
  layeredBoundary: record({
    title: 'Keep presentation components behind the application boundary in a layered architecture',
    category: 'architecture',
    description:
      'A presentation controller accessed the persistence context directly across a layered architecture boundary.',
    cause: 'The presentation layer referenced persistence instead of an application boundary.',
    correction: 'Route the call through the application service boundary.',
    prevention: 'Verify layered projects never reference persistence from presentation code.',
    status: 'confirmed',
    tags: ['architecture', 'layer', 'boundary', 'persistence'],
    technologies: ['node'],
    os: [...ALL_OS],
    components: ['architecture'],
    evidence: [digest('lesson:layered-boundary')],
  }),
  unicodePaths: record({
    title: 'Encode Unicode paths explicitly in subprocess calls',
    category: 'implementation',
    description: 'A subprocess call received a Unicode path with the wrong encoding.',
    cause: 'The path encoding was not set explicitly when spawning the subprocess.',
    correction: 'Pass the Unicode path with explicit UTF-8 encoding.',
    prevention: 'Set explicit path encoding on every subprocess invocation.',
    status: 'confirmed',
    tags: ['unicode', 'path', 'encoding', 'subprocess'],
    technologies: ['node'],
    os: [...ALL_OS],
    components: ['paths'],
    evidence: [digest('lesson:unicode-paths')],
  }),
  staleLock: record({
    title: 'Release a stale lock before retrying a write',
    category: 'implementation',
    description: 'A write waited forever on a stale lock left behind by an interrupted process.',
    cause: 'The stale lock was never released after the first process exited.',
    correction: 'Release the stale lock and retry the write under a fresh lock.',
    prevention: 'Detect a stale lock before waiting and retry once it is released.',
    status: 'confirmed',
    tags: ['lock', 'stale', 'retry', 'write'],
    technologies: ['node'],
    os: [...ALL_OS],
    components: ['lock'],
    evidence: [digest('lesson:stale-lock')],
  }),
  indexRebuild: record({
    title: 'Rebuild the derived index from the authoritative journal',
    category: 'architecture',
    description:
      'A stale derived index was rebuilt from the authoritative journal without losing records.',
    cause: 'The derived index pages lagged behind the committed journal sequence.',
    correction: 'Rebuild the derived index from the authoritative journal.',
    prevention: 'Treat the journal as the authority and rebuild lookup pages when stale.',
    status: 'confirmed',
    tags: ['index', 'rebuild', 'journal', 'authoritative'],
    technologies: ['node'],
    os: [...ALL_OS],
    components: ['store'],
    evidence: [digest('lesson:index-rebuild')],
  }),
};

// Paired Arabic and English queries over LESSONS with independent relevance
// labels (LESSONS keys). relevant: [] is a no-match query: it must return no
// results (false positives are reported separately from recall).
const QUERIES = [
  {
    id: 'small-rename-en',
    language: 'en',
    query: 'retry rename busy file EPERM',
    relevant: ['renameBusy'],
  },
  {
    id: 'small-rename-ar',
    language: 'ar',
    query: 'إعادة محاولة إعادة تسمية ملف مشغول EPERM',
    relevant: ['renameBusy'],
  },
  {
    id: 'small-powershell-en',
    language: 'en',
    query: 'PowerShell quote arguments spaces',
    relevant: ['powershellQuoting'],
  },
  {
    id: 'small-powershell-ar',
    language: 'ar',
    query: 'PowerShell اقتباس الوسائط والمسافات',
    relevant: ['powershellQuoting'],
  },
  {
    id: 'small-layered-en',
    language: 'en',
    query: 'layered architecture boundary persistence',
    relevant: ['layeredBoundary'],
  },
  {
    id: 'small-layered-ar',
    language: 'ar',
    query: 'حدود الطبقات المعمارية والتخزين',
    relevant: ['layeredBoundary'],
  },
  {
    id: 'small-unicode-en',
    language: 'en',
    query: 'Unicode path encoding subprocess',
    relevant: ['unicodePaths'],
  },
  {
    id: 'small-unicode-ar',
    language: 'ar',
    query: 'ترميز مسار يونيكود في العمليات الفرعية',
    relevant: ['unicodePaths'],
  },
  {
    id: 'small-lock-en',
    language: 'en',
    query: 'stale lock release retry write',
    relevant: ['staleLock'],
  },
  {
    id: 'small-lock-ar',
    language: 'ar',
    query: 'قفل قديم تحرير إعادة محاولة كتابة',
    relevant: ['staleLock'],
  },
  {
    id: 'small-index-en',
    language: 'en',
    query: 'rebuild derived index authoritative journal',
    relevant: ['indexRebuild'],
  },
  {
    id: 'small-index-ar',
    language: 'ar',
    query: 'إعادة بناء الفهرس من السجل المرجعي',
    relevant: ['indexRebuild'],
  },
  {
    id: 'small-nomatch-en',
    language: 'en',
    query: 'kubernetes terraform helm quantum banana',
    relevant: [],
  },
  {
    id: 'small-nomatch-ar',
    language: 'ar',
    query: 'كوبرنيتس تيرافورم هيلم كوانتوم موز',
    relevant: [],
  },
];

// A typed failure observation for lib/core/learning-evidence.js capture() and
// for `maestro learning record --file <json>`. English template inputs only;
// evidence references stay opaque digests.
function observation(overrides = {}) {
  return {
    eventId: 'evt-rename-1',
    type: 'review-finding',
    category: 'implementation',
    component: 'fsx',
    cause: 'Another process held the target file open.',
    correction: 'Retry the rename with a short backoff.',
    prevention: 'Use the shared retry helper for every rename.',
    summary: 'Rename onto a busy file failed with EPERM.',
    actor: 'executor-a',
    contractRevision: 'rev-1',
    attempt: 1,
    tags: ['rename', 'busy'],
    technologies: ['node'],
    os: [...ALL_OS],
    evidence: [digest('observation:rename-1')],
    ...overrides,
  };
}

// An explicit immutable verification proof for learning-evidence verify().
// lessonId is filled by the caller; implementer and reviewer must differ for
// the proof to count as independent.
function verification(overrides = {}) {
  return {
    eventId: 'verify-rename-1',
    lessonId: null,
    verdict: 'pass',
    implementer: 'executor-a',
    reviewer: 'reviewer-z',
    contractRevision: 'rev-1',
    attempt: 1,
    evidence: [digest('verification:rename-1')],
    ...overrides,
  };
}

// A sanitized English global proposal draft (the content shape the owner
// reviews before approval). It contains no project path, project name,
// project lesson id, project evidence digest, secret, URL or instruction.
function draft(overrides = {}) {
  return {
    title: 'Retry file renames that fail while the target file is busy',
    category: 'implementation',
    description:
      'A rename onto a busy file can fail with EPERM while another process holds it open.',
    cause: 'Another process held the target file open during the rename.',
    correction: 'Retry the rename with a short backoff before reporting the failure.',
    prevention: 'Use a shared retry helper for renames that fail while a file is busy.',
    tags: ['rename', 'busy', 'retry'],
    technologies: ['node'],
    os: [...ALL_OS],
    components: ['fsx'],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Deterministic scale corpus (10,000 and 100,000 distinct English lessons)
// ---------------------------------------------------------------------------

const COMPONENTS = [
  'fsx',
  'lock',
  'store',
  'journal',
  'index',
  'head',
  'audit',
  'guard',
  'router',
  'dispatch',
  'review',
  'contract',
  'plan',
  'setup',
  'monitor',
  'shelf',
  'archive',
  'memory',
  'learning',
  'evidence',
  'delegation',
  'hooks',
  'session',
  'state',
  'status',
];

// Each failure template has an English trigger phrase and its paired Arabic
// phrase; the reviewed query alias map (Phase 06) maps the Arabic words to
// the English tokens.
const FAILURES = [
  { key: 'rename-busy-file', en: 'rename busy file', ar: 'إعادة تسمية ملف مشغول' },
  { key: 'quote-shell-argument', en: 'quote shell argument', ar: 'اقتباس وسيط في الصدفة' },
  { key: 'stale-lock-permission', en: 'stale lock permission', ar: 'قفل قديم وصلاحيات' },
  { key: 'symlink-path-escape', en: 'symlink path escape', ar: 'رابط مسار خارجي' },
  { key: 'stale-index-rebuild', en: 'stale index rebuild', ar: 'فهرس قديم وإعادة بناء' },
  { key: 'torn-journal-checksum', en: 'torn journal checksum', ar: 'سجل مقطوع ومجموع تحقق' },
  { key: 'unicode-path-encoding', en: 'unicode path encoding', ar: 'ترميز مسار يونيكود' },
  { key: 'timeout-retry-command', en: 'timeout retry command', ar: 'مهلة وإعادة محاولة أمر' },
  { key: 'missing-environment-variable', en: 'missing environment variable', ar: 'متغير بيئة مفقود' },
  { key: 'corrupt-backup-restore', en: 'corrupt backup restore', ar: 'نسخة احتياطية تالفة واستعادة' },
  { key: 'duplicate-record-merge', en: 'duplicate record merge', ar: 'تكرار سجل ودمج' },
  { key: 'cross-scope-import', en: 'cross scope import', ar: 'استيراد عبر النطاق' },
  { key: 'stale-approval-digest', en: 'stale approval digest', ar: 'موافقة قديمة وبصمة' },
  { key: 'concurrent-write-lock', en: 'concurrent write lock', ar: 'كتابة متزامنة وقفل' },
  { key: 'oversized-field-limit', en: 'oversized field limit', ar: 'حد حقل كبير' },
  { key: 'unescaped-terminal-output', en: 'unescaped terminal output', ar: 'مخرجات طرفية غير مهربة' },
  { key: 'path-traversal-guard', en: 'path traversal guard', ar: 'تجاوز مسار وحارس' },
  { key: 'non-english-prose', en: 'non english prose', ar: 'نثر غير إنجليزي' },
  { key: 'private-data-leak', en: 'private data leak', ar: 'تسريب بيانات خاصة' },
  { key: 'prompt-injection-refusal', en: 'prompt injection refusal', ar: 'حقن تعليمات ورفض' },
];

const ERRORS = [
  'EPERM',
  'EACCES',
  'EBUSY',
  'ENOENT',
  'EEXIST',
  'EISDIR',
  'ENOTDIR',
  'ELOOP',
  'EMFILE',
  'ENOSPC',
  'EROFS',
  'ETIMEDOUT',
  'ECONNRESET',
  'ENOTFOUND',
  'EINVAL',
  'EILSEQ',
  'ENAMETOOLONG',
  'EFBIG',
  'ENOSYS',
  'EPIPE',
];

const QUALIFIERS = [
  { en: 'windows', ar: 'ويندوز' },
  { en: 'linux', ar: 'لينكس' },
  { en: 'macos', ar: 'ماك' },
  { en: 'offline', ar: 'دون اتصال' },
  { en: 'online', ar: 'متصل' },
  { en: 'async', ar: 'غير متزامن' },
  { en: 'sync', ar: 'متزامن' },
  { en: 'legacy', ar: 'قديم' },
  { en: 'modern', ar: 'حديث' },
  { en: 'batch', ar: 'دفعة' },
];

function scaleParts(i) {
  return {
    component: COMPONENTS[i % 25],
    failure: FAILURES[Math.floor(i / 25) % 20],
    errorCode: ERRORS[Math.floor(i / 500) % 20],
    qualifier: QUALIFIERS[Math.floor(i / 10000) % 10],
  };
}

// One distinct English-only lesson. The prose carries every combination token
// literally so a query made of those tokens has exactly one fully matching
// lesson.
function scaleRecord(i) {
  const { component, failure, errorCode, qualifier } = scaleParts(i);
  return {
    schema: RECORD_SCHEMA,
    title: `${failure.en} in ${component} with ${errorCode} (${qualifier.en})`,
    category: 'implementation',
    description: `Lesson ${i}: ${failure.en} occurred in the ${component} component with ${errorCode} during ${qualifier.en} work.`,
    cause: `The ${component} component did not handle ${failure.en} before ${errorCode} surfaced.`,
    correction: `Apply the ${component} fix for ${failure.en} and retry after ${errorCode} in ${qualifier.en} runs.`,
    prevention: `Guard ${component} against ${failure.en} with ${errorCode} in ${qualifier.en} runs.`,
    status: 'approved',
    tags: [component, errorCode.toLowerCase(), qualifier.en, failure.key],
    technologies: ['node'],
    os: [...ALL_OS],
    components: [component],
    evidence: [digest(`scale:${i}`)],
  };
}

function scaleBatch(offset, count) {
  const out = new Array(count);
  for (let k = 0; k < count; k += 1) out[k] = scaleRecord(offset + k);
  return out;
}

const SCALE_TARGETS = {
  10000: [0, 7, 1234, 4321, 6789, 9999],
  100000: [0, 137, 12345, 43210, 67890, 99999],
};

// Paired Arabic and English queries for a corpus size, each with the single
// relevant index (index -> id is mapped by the test after the batch insert).
// Two no-match queries (one per language) carry relevantIndexes: [].
function scaleQueries(size) {
  const targets = SCALE_TARGETS[size] || SCALE_TARGETS[100000].filter((i) => i < size);
  const out = [];
  for (const i of targets) {
    const { component, failure, errorCode, qualifier } = scaleParts(i);
    out.push({
      id: `scale-en-${i}`,
      language: 'en',
      query: `${failure.en} ${component} ${errorCode} ${qualifier.en}`,
      relevantIndexes: [i],
    });
    out.push({
      id: `scale-ar-${i}`,
      language: 'ar',
      query: `${failure.ar} ${component} ${errorCode} ${qualifier.ar}`,
      relevantIndexes: [i],
    });
  }
  out.push({
    id: 'scale-en-nomatch',
    language: 'en',
    query: 'kubernetes terraform helm quantum banana',
    relevantIndexes: [],
  });
  out.push({
    id: 'scale-ar-nomatch',
    language: 'ar',
    query: 'كوبرنيتس تيرافورم هيلم كوانتوم موز',
    relevantIndexes: [],
  });
  return out;
}

module.exports = {
  RECORD_SCHEMA,
  ALL_OS,
  SCALE_SIZES,
  sha256,
  digest,
  record,
  LESSONS,
  QUERIES,
  observation,
  verification,
  draft,
  scaleRecord,
  scaleBatch,
  scaleQueries,
};
