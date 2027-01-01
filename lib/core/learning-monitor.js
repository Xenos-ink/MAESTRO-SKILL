'use strict';

// Read-only summaries. Only the published journal is replayed. Cached state
// contains identifiers and counters, never lesson prose.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const store = require('./learning-store.js');
const schema = require('./learning-schema.js');
const exceptions = require('./learning-exception.js');
const proposals = require('./learning-proposals.js');

const cache = new Map();
const MAX_CACHE = 8;
const ACTIONS = ['retrieved', 'included', 'applicable', 'applied', 'ignored', 'violated'];
const STATUSES = ['candidate', 'confirmed', 'approved', 'deprecated', 'rejected', 'merged'];
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
const linkKey = (id) => hash('maestro-evidence.link.v1:' + id);
const safeToken = (s) => typeof s === 'string' && /^\.?[A-Za-z0-9][A-Za-z0-9._+#-]{0,31}$/.test(s);

function emptyScope(scope) {
  const part = { available: true, lessons: Object.fromEntries(['total', ...STATUSES].map((s) => [s, 0])) };
  return scope === 'project'
    ? { ...part, recurring: 0, exceptions: 0, architectureSuggestions: 0,
      proposals: { pending: 0, deferred: 0 }, recent: [] }
    : { ...part, technologies: [] };
}

function emptyMission() {
  return { available: true, ...Object.fromEntries([...ACTIONS, 'repeatedViolations', 'contradictions'].map((s) => [s, 0])) };
}

function initial(scope) {
  return { part: emptyScope(scope), mission: emptyMission(), groups: new Map(),
    proposalStates: new Map(), exceptionIds: new Set(), tech: new Map(), proofs: [], cursor: null };
}

function accept(state, scope, record) {
  const { part, mission, groups, tech } = state;
  const tags = record.tags;
  if (tags.includes('gu1-usage')) return;
  if (proposals.isProposal(record)) {
    const link = tags.find((t) => /^mp1-p-[0-9a-f-]{36}$/.test(t));
    const status = tags.find((t) => /^mp1-state-(pending|deferred|approved|rejected|publishing)$/.test(t));
    if (!status || scope !== 'project') return;
    const id = link ? 'PL-' + link.slice(6) : record.id;
    const previous = state.proposalStates.get(id);
    if (!previous && state.proposalStates.size >= 200000) throw new Error('Learning proposal budget exceeded');
    if (previous === 'pending' || previous === 'deferred') part.proposals[previous]--;
    const current = status.slice(10);
    state.proposalStates.set(id, current);
    if (current === 'pending' || current === 'deferred') part.proposals[current]++;
    return;
  }
  const exception = exceptions.target(record);
  if (exception) {
    if (state.exceptionIds.size >= 200000 && !state.exceptionIds.has(exception)) throw new Error('Learning exception budget exceeded');
    if (scope === 'project') state.exceptionIds.add(exception);
    part.exceptions = state.exceptionIds.size;
    return;
  }
  const link = tags.find((t) => /^me1-l-[0-9a-f]{16}$/.test(t));
  const marker = tags.find((t) => /^me1-o-[0-9a-f]{16}-(retrieved|included|applicable|applied|ignored|violated)$/.test(t));
  if (link) {
    const group = groups.get(link.slice(6));
    if (!group) return;
    if (STATUSES.includes(record.status) && group.status !== record.status) {
      part.lessons[group.status]--;
      part.lessons[record.status]++;
      group.status = record.status;
      if (scope === 'project') {
        const recent = part.recent.find((entry) => entry.id === group.id);
        if (recent) recent.status = record.status;
      }
    }
    if (marker && scope === 'project') {
      const action = marker.slice(marker.lastIndexOf('-') + 1);
      mission[action]++;
      if (action === 'retrieved') group.pendingRetrieval = true;
      if (action === 'applied' || action === 'ignored') group.pendingRetrieval = false;
    }
    if (scope === 'project') {
      if (tags.some((t) => /^me1-c-/.test(t))) {
        mission.contradictions++;
        group.suspended = true;
      }
      if (tags.some((t) => /^me1-x-/.test(t))) {
        if (group.pendingRetrieval) mission.repeatedViolations++;
        if (++group.occurrences === 2) part.recurring++;
      }
      const proof = tags.find((t) => /^me1-p-[0-9a-f]{16}-[0-9a-f]{16}-[0-9a-f]{10}-\d{1,7}$/.test(t));
      if (proof) {
        if (state.proofs.length >= 4096) throw new Error('Learning proof budget exceeded');
        const fields = proof.split('-');
        state.proofs.push({ anchor: { id: group.id }, record: { evidence: record.evidence },
          revision: fields[4], attempt: Number(fields[5]) });
      }
    }
    return;
  }
  if (!STATUSES.includes(record.status)) return;
  if (groups.size >= 200000) throw new Error('Learning group budget exceeded');
  groups.set(linkKey(record.id), { id: record.id, status: record.status, occurrences: 1,
    category: scope === 'project' ? record.category : null,
    component: scope === 'project' ? record.components[0] : null });
  part.lessons.total++;
  part.lessons[record.status]++;
  if (scope === 'project') {
    const entry = { id: record.id, scope, status: record.status };
    if (safeToken(record.category)) entry.category = record.category;
    part.recent.unshift(entry);
    if (part.recent.length > 5) part.recent.pop();
  } else {
    for (const name of new Set(record.technologies.filter(safeToken))) tech.set(name, (tech.get(name) || 0) + 1);
    if (tech.size > 4096) throw new Error('Learning technology budget exceeded');
  }
}

// A changed old segment invalidates the replay. The former active segment may
// grow or become sealed when a new head is published.
function canResume(previous, info) {
  if (!previous || !previous.cursor || !info.head || info.head.seq < previous.cursor.seq) return false;
  const old = previous.info.segments;
  if (info.segments.length < old.length) return false;
  for (let i = 0; i < old.length; i++) {
    const a = old[i], b = info.segments[i];
    if (a.file !== b.file) return false;
    if (a.stamp === b.stamp && a.bytes === b.bytes) continue;
    if (i !== old.length - 1 || b.bytes <= a.bytes || b.lastSeq <= a.lastSeq) return false;
  }
  return true;
}

function readScope(options) {
  const info = store.inspectMonitorStore(options);
  let saved = cache.get(info.dir);
  if (saved && saved.info.fingerprint === info.fingerprint &&
      saved.info.segments.length === info.segments.length &&
      saved.info.segments.every((s, i) => s.stamp === info.segments[i].stamp)) {
    cache.delete(info.dir);
    cache.set(info.dir, saved);
    return saved;
  }
  if (!canResume(saved, info)) saved = initial(options.scope);
  try {
    const read = store.readMonitorSuffix(info, saved.cursor, (record) => accept(saved, options.scope, record));
    saved.cursor = read.cursor;
    saved.info = info;
    saved.bytesRead = info.bytesRead + read.bytesRead;
    if (options.scope === 'global') {
      saved.part.technologies = [...saved.tech].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 16).map(([name, count]) => ({ name, count }));
    }
    cache.delete(info.dir);
    cache.set(info.dir, saved);
    while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
    return saved;
  } catch (err) {
    cache.delete(info.dir);
    throw err;
  }
}

// Poll file metadata, including directory membership, before reusing a review.
// The verifier hashes raw source only for changed candidate tasks.
function reviewInputs(root, state) {
  const hashText = (value) => crypto.createHash('sha256').update(value).digest('hex');
  const stamps = new Map();
  let visits = 0;
  function inspect(rel, limit = Infinity) {
    if (typeof rel !== 'string' || !rel || path.isAbsolute(rel) || path.win32.isAbsolute(rel) ||
        rel.split(/[\\/]/).some((p) => !p || p === '.' || p === '..')) throw new Error('Unsafe review path');
    if (stamps.has(rel)) {
      const saved = stamps.get(rel);
      if (saved.bytes > limit) throw new Error('Review file exceeds budget');
      return saved;
    }
    if (++visits > 10000) throw new Error('Review metadata budget exceeded');
    const file = path.resolve(root, rel);
    let stat;
    try { stat = fs.lstatSync(file); }
    catch (err) {
      if (err.code !== 'ENOENT') throw err;
      schema.assertSafePath(root, file, { leaf: 'file' });
      const missing = { stamp: 'missing', bytes: 0 };
      stamps.set(rel, missing);
      return missing;
    }
    if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()) ||
        (stat.isFile() && stat.nlink !== 1)) throw new Error('Unsafe review path');
    schema.assertSafePath(root, file, { leaf: stat.isDirectory() ? 'dir' : 'file' });
    if (stat.size > limit && stat.isFile()) throw new Error('Review file exceeds budget');
    const item = { stamp: [stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino].join(':'),
      bytes: stat.isFile() ? stat.size : 0, directory: stat.isDirectory() };
    stamps.set(rel, item);
    return item;
  }
  function scopeStamp(scope) {
    if (!Array.isArray(scope) || scope.length > 256) throw new Error('Invalid review scope');
    const entries = [];
    let bytes = 0;
    function visit(rel) {
      if (rel.split('/').some((p) => ['.git', '.maestro'].includes(p.toLowerCase()))) throw new Error('Unsafe scope');
      const item = inspect(rel);
      bytes += item.bytes;
      if (bytes > 64 * 1024 * 1024) throw new Error('Review scope exceeds budget');
      entries.push([rel, item.stamp]);
      if (item.directory) {
        const names = [];
        const dir = fs.opendirSync(path.join(root, rel));
        try {
          let entry;
          while ((entry = dir.readSync())) {
            if (names.length >= 10000) throw new Error('Review directory exceeds budget');
            names.push(entry.name);
          }
        } finally { dir.closeSync(); }
        for (const name of names.sort()) visit(rel + '/' + name);
      }
    }
    for (const rel of scope) visit(String(rel).replace(/\\/g, '/').replace(/\/+$/, ''));
    return { stamp: hashText(JSON.stringify(entries)), bytes };
  }
  const baseFiles = ['.maestro/project/state.json', '.maestro/project/phases.json', '.maestro/project/history.jsonl'];
  const base = baseFiles.map((file) => inspect(file, 8 * 1024 * 1024).stamp).join('|');
  if (!state.reviewBase || state.reviewBase !== base) {
    const phaseFile = path.join(root, baseFiles[1]);
    const tasks = JSON.parse(fs.readFileSync(phaseFile, 'utf8')).tasks || {};
    if (Object.keys(tasks).length > 2048) throw new Error('Mission task budget exceeded');
    state.reviewTasks = tasks;
    state.reviewBase = base;
    state.reviewContracts = new Map();
  }
  const candidates = new Map();
  const byRevision = new Map();
  for (const proof of state.proofs) {
    const key = proof.revision + ':' + proof.attempt;
    if (!byRevision.has(key)) byRevision.set(key, []);
    byRevision.get(key).push(proof);
  }
  let sourceBytes = 0;
  let artifactBytes = 0;
  for (const [id, task] of Object.entries(state.reviewTasks)) {
    const r = task.review;
    if (!['reviewed', 'accepted'].includes(task.status) || !task.contract || !r ||
        !r.diff || !r.verify || !r.independent || !task.attempt) continue;
    const revision = hashText('maestro-evidence.revision.v1:' + task.contract.sha256).slice(0, 10);
    const proofs = (byRevision.get(revision + ':' + task.attempt) || []).filter((p) =>
      [r.independent.sha256, r.verify.sha256].every((sha) => p.record.evidence.some((e) => e.sha256 === sha)));
    if (!proofs.length) continue;
    if (candidates.size >= 64) throw new Error('Review task budget exceeded');
    const artifacts = [task.contract, r.diff, r.verify, r.independent];
    if (task.returned?.via === 'native' && task.returned.report) artifacts.push(task.returned.report);
    if (task.returned?.via === 'cli' && task.returned.run) artifacts.push({ path: task.returned.run + '/dispatch.json' });
    const artifactStamps = artifacts.map((a, index) => {
      const item = inspect(a.path, index === 0 ? 64 * 1024 : 16 * 1024 * 1024);
      artifactBytes += item.bytes;
      if (artifactBytes > 32 * 1024 * 1024) throw new Error('Review artifact budget exceeded');
      return item.stamp;
    });
    const contractStamp = artifactStamps[0];
    let contract = state.reviewContracts.get(task.contract.path);
    if (!contract || contract.stamp !== contractStamp) {
      inspect(task.contract.path, 64 * 1024);
      const file = path.join(root, task.contract.path);
      if (!fs.existsSync(file)) continue;
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      contract = { stamp: contractStamp, scope: doc.scope };
      state.reviewContracts.set(task.contract.path, contract);
    }
    const scope = scopeStamp(contract.scope);
    sourceBytes += scope.bytes;
    if (sourceBytes > 64 * 1024 * 1024) throw new Error('Review source budget exceeded');
    const key = hashText(JSON.stringify([base, task, artifactStamps, scope.stamp, proofs]));
    candidates.set(id, { key, proofs });
  }
  return candidates;
}

function architectureCount(root, state) {
  if (!state.proofs.length) return 0;
  const candidates = reviewInputs(root, state);
  const aggregateKey = crypto.createHash('sha256')
    .update(state.info.fingerprint + JSON.stringify([...candidates].map(([id, item]) => [id, item.key]))).digest('hex');
  if (state.architectureKey === aggregateKey) return state.architectureCount;
  const saved = state.verifiedReviews || new Map();
  const dirty = new Set();
  for (const [id, item] of candidates) if (saved.get(id)?.key !== item.key) dirty.add(id);
  if (dirty.size) {
    const { verifiedLearningTasks } = require('./learning-cli.js');
    const proofs = [...new Set([...dirty].flatMap((id) => candidates.get(id).proofs))];
    const verified = verifiedLearningTasks(root, proofs, dirty);
    for (const id of dirty) {
      const anchors = new Set();
      for (const [anchor, tasks] of verified) if (tasks.has(id)) anchors.add(anchor);
      saved.set(id, { key: candidates.get(id).key, anchors });
    }
  }
  for (const id of saved.keys()) if (!candidates.has(id)) saved.delete(id);
  state.verifiedReviews = saved;
  const categories = new Map();
  for (const [id, review] of saved) {
    for (const anchor of review.anchors) {
      const group = state.groups.get(linkKey(anchor));
      if (!group || group.status !== 'confirmed' || group.suspended || !group.component) continue;
      const category = JSON.stringify([group.category.toLowerCase(), group.component.toLowerCase()]);
      if (!categories.has(category)) categories.set(category, new Set());
      categories.get(category).add(id);
    }
  }
  state.architectureKey = aggregateKey;
  state.architectureCount = [...categories.values()].filter((tasks) => tasks.size >= 3).length;
  return state.architectureCount;
}

function learningFingerprint(root) {
  const parts = [];
  for (const scope of ['project', 'global']) {
    try {
      const info = store.inspectMonitorStore({ scope, ...(scope === 'project' ? { projectRoot: root } : {}) });
      parts.push([info.fingerprint, ...info.segments.map((s) => s.stamp)].join('|'));
      const state = cache.get(info.dir);
      if (scope === 'project' && state?.proofs.length) {
        const inputs = reviewInputs(root, state);
        parts.push(JSON.stringify([...inputs].map(([id, item]) => [id, item.key])));
      }
    } catch { parts.push('unavailable'); }
  }
  return crypto.createHash('sha256').update(parts.join('\n')).digest('hex');
}

function readLearningMonitor(root) {
  const warnings = [];
  let project, global, mission = emptyMission();
  for (const scope of ['project', 'global']) {
    try {
      const state = readScope({ scope, ...(scope === 'project' ? { projectRoot: root } : {}) });
      if (scope === 'project') {
        project = structuredClone(state.part);
        mission = structuredClone(state.mission);
        try {
          project.architectureSuggestions = architectureCount(root, state);
        } catch {
          project.architectureSuggestions = null;
          warnings.push('project architecture suggestions are unavailable');
        }
      } else global = structuredClone(state.part);
    } catch {
      const part = emptyScope(scope);
      part.available = false;
      if (scope === 'project') {
        project = part;
        mission.available = false;
      }
      else global = part;
      warnings.push(`${scope} learning store is unavailable or damaged`);
    }
  }
  return { version: 'maestro-learning.monitor.v1', project, global, mission, warnings };
}

module.exports = { readLearningMonitor, learningFingerprint };
