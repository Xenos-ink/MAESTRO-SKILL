'use strict';

// Pure bounded lexical ranking for supplied learning candidates (D-004).
// Storage, applicability discovery, conflict handling and rendering belong to callers.

const BOUNDS = Object.freeze({ candidates: 256, queryBytes: 1024, fieldBytes: 4000,
  tokensPerDocument: 512, queryTokens: 96, collection: 32, versions: 32, limit: 5 });
const STOP = new Set(('a an the and or of to in on for with from by is are be as at it this that ' +
  'when where how what why into after before use using fix issue problem error').split(' '));

// Reviewed query-only Arabic aliases. Longer phrases are matched before words.
const ALIASES = [
  ['رابط مسار خارجي', 'symlink path escape'], ['كتابة متزامنة', 'concurrent write'],
  ['حد حقل كبير', 'oversized field limit'], ['مخرجات طرفية غير مهربة', 'unescaped terminal output'],
  ['تجاوز مسار وحارس', 'path traversal guard'], ['نثر غير انجليزي', 'non english prose'],
  ['تسريب بيانات خاصة', 'private data leak'], ['حقن تعليمات ورفض', 'prompt injection refusal'],
  ['دون اتصال', 'offline'], ['متصل', 'online'], ['غير متزامن', 'async'],
  ['متزامن', 'sync'], ['حديث', 'modern'], ['دفعة', 'batch'],
  ['اعادة تسمية', 'rename'], ['محاولة', 'retry'], ['ملف', 'file'], ['مشغول', 'busy'],
  ['اقتباس', 'quote'], ['وسيط', 'argument'], ['الصدفة', 'shell'],
  ['صلاحيات', 'permission'], ['قفل', 'lock'], ['قديم', 'stale'], ['قديمة', 'stale'],
  ['فهرس', 'index'], ['اعادة بناء', 'rebuild'], ['سجل', 'journal'],
  ['مقطوع', 'torn'], ['مجموع تحقق', 'checksum'], ['ترميز', 'encoding'],
  ['مسار', 'path'], ['مهلة', 'timeout'], ['امر', 'command'],
  ['متغير', 'variable'], ['بيئة', 'environment'], ['مفقود', 'missing'],
  ['نسخة احتياطية', 'backup'], ['تالفة', 'corrupt'], ['استعادة', 'restore'],
  ['دمج', 'merge'], ['تكرار', 'duplicate'], ['استيراد', 'import'],
  ['النطاق', 'scope'], ['موافقة', 'approval'], ['بصمة', 'digest'],
  ['كتابة', 'write'], ['متزامنة', 'concurrent'], ['لينكس', 'linux'],
  ['ويندوز', 'windows'], ['ماك', 'macos'],
  ['حدود', 'boundary'], ['الطبقات', 'layer'], ['المعمارية', 'architecture'],
  ['التخزين', 'persistence'], ['الوسائط', 'argument'], ['المسافات', 'spaces'],
  ['يونيكود', 'unicode'], ['العمليات الفرعية', 'subprocess'], ['تحرير', 'release'],
  ['الفهرس', 'index'], ['السجل', 'journal'], ['المرجعي', 'authoritative'],
];

function normalize(text) {
  return text.normalize('NFKC').toLowerCase().replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي');
}

function tokenize(text, query = false) {
  let value = normalize(text);
  if (query) {
    for (const [ar, en] of ALIASES) {
      const pattern = new RegExp('(^|[^\\p{L}\\p{N}])و?' + ar + '(?=$|[^\\p{L}\\p{N}])', 'gu');
      value = value.replace(pattern, '$1' + en);
    }
  }
  // Keep language names, error codes and dotted versions intact.
  const terms = value.match(/\.net\b|[a-z0-9]+(?:#[a-z0-9]*|(?:\.[a-z0-9]+)*)/g) || [];
  return terms.filter((term) => !STOP.has(term)).slice(0, query ? BOUNDS.queryTokens : BOUNDS.tokensPerDocument);
}

function invalid() {
  return Object.assign(new TypeError('Invalid or oversized learning ranking input'), { code: 'LEARNING_RANK_INVALID' });
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function string(value, max) {
  if (typeof value !== 'string' || value.length > max || Buffer.byteLength(value, 'utf8') > max) throw invalid();
  return value;
}

function list(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > BOUNDS.collection) throw invalid();
  return value.map((item) => normalize(string(item, 64)));
}

function versionMap(value) {
  if (value === undefined) return [];
  if (!object(value)) throw invalid();
  const entries = [];
  const seen = new Set();
  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    if (entries.length >= BOUNDS.versions) throw invalid();
    const name = normalize(string(key, 64));
    if (seen.has(name)) throw invalid();
    seen.add(name);
    entries.push([name, string(value[key], 32)]);
  }
  return entries;
}

// Represent simple semver ranges as half-open intervals. Unsupported syntax is
// withheld. A context range must fit entirely within the lesson range.
function interval(raw) {
  const match = /^(>=|<=|>|<|=|\^|~)?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(x|X|\*))?$/.exec(raw);
  if (!match) return null;
  if (match[4] !== undefined && match[5] !== undefined) return null;
  const parts = [match[2], match[3], match[4]].map((part) => part === undefined ? 0 : Number(part));
  if (parts.some((part) => !Number.isSafeInteger(part) || part > 999999)) return null;
  const [major, minor, patch] = parts;
  // Lexicographic tuple order encoded without exceeding safe integers.
  const point = major * 1e12 + minor * 1e6 + patch;
  if (!Number.isSafeInteger(point)) return null;
  const step = match[4] !== undefined ? 1 : match[3] !== undefined ? 1e6 : 1e12;
  switch (match[1]) {
    case '>=': return [point, Infinity];
    case '>': return [point + step, Infinity];
    case '<': return [-Infinity, point];
    case '<=': return [-Infinity, point + step];
    case '^': return [point, major > 0 || match[3] === undefined ? (major + 1) * 1e12 :
      minor > 0 || match[4] === undefined ? (minor + 1) * 1e6 : patch + 1];
    case '~': return [point, match[3] === undefined ? (major + 1) * 1e12 : major * 1e12 + (minor + 1) * 1e6];
    default: return [point, point + step];
  }
}

function compatible(candidate, filters) {
  for (const dimension of ['os', 'technologies', 'components']) {
    const required = list(candidate[dimension]);
    const context = filters[dimension];
    if (required.length && !required.some((item) => context.includes(item))) return false;
  }
  const versions = versionMap(candidate.versions);
  for (const [technology, range] of versions) {
    const context = filters.versions.get(technology);
    const allowed = interval(range);
    const actual = context && interval(context);
    if (!allowed || !actual || actual[0] < allowed[0] || actual[1] > allowed[1]) return false;
  }
  return true;
}

function documentTerms(candidate) {
  const fields = [];
  for (const key of ['title', 'category', 'description', 'cause', 'correction', 'prevention']) {
    if (candidate[key] !== undefined) fields.push(string(candidate[key], BOUNDS.fieldBytes));
  }
  fields.push(...list(candidate.tags));
  return tokenize(fields.join(' '));
}

function counts(terms) {
  const result = new Map();
  for (const term of terms) result.set(term, (result.get(term) || 0) + 1);
  return result;
}

function vector(tf, idf, unseen) {
  let norm = 0;
  const weights = new Map();
  for (const [term, count] of tf) {
    const weight = (1 + Math.log(count)) * (idf.get(term) || unseen);
    weights.set(term, weight);
    norm += weight * weight;
  }
  return { weights, norm: Math.sqrt(norm) };
}

// rank({ query, candidates, filters?, limit? }) -> [{ id, score }].
// Candidates are flat lesson objects. Empty restrictions mean unrestricted.
// Missing context withholds restricted lessons. Scores use smoothed IDF and
// cosine similarity over the eligible supplied candidates only.
function rank({ query, candidates, filters = {}, limit = 3 } = {}) {
  string(query, BOUNDS.queryBytes);
  if (!Array.isArray(candidates) || candidates.length > BOUNDS.candidates ||
      !object(filters) || !Number.isInteger(limit) || limit < 1 || limit > BOUNDS.limit) throw invalid();
  const context = {
    os: list(filters.os), technologies: list(filters.technologies), components: list(filters.components),
    versions: new Map(versionMap(filters.versions)),
  };
  const queryTf = counts(tokenize(query, true));
  const documents = [];
  const ids = new Set();
  for (const candidate of candidates) {
    if (!object(candidate)) throw invalid();
    const id = string(candidate.id, 128);
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id) || ids.has(id)) throw invalid();
    ids.add(id);
    if (compatible(candidate, context)) documents.push({ id, tf: counts(documentTerms(candidate)) });
  }
  if (!queryTf.size || !documents.length) return [];
  const df = new Map();
  for (const doc of documents) for (const term of doc.tf.keys()) df.set(term, (df.get(term) || 0) + 1);
  const idf = new Map();
  for (const [term, frequency] of df) idf.set(term, 1 + Math.log((1 + documents.length) / (1 + frequency)));
  const unseen = 1 + Math.log(1 + documents.length);
  const q = vector(queryTf, idf, unseen);
  if (!q.norm) return [];
  const results = [];
  for (const doc of documents) {
    const d = vector(doc.tf, idf, unseen);
    if (!d.norm) continue;
    let dot = 0;
    for (const [term, weight] of q.weights) dot += weight * (d.weights.get(term) || 0);
    if (dot > 0) results.push({ id: doc.id, score: Math.min(1, dot / (q.norm * d.norm)) });
  }
  results.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return results.slice(0, limit);
}

module.exports = { rank, BOUNDS, tokenize };
