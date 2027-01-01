'use strict';

// Read-only, bounded selection shared by the CLI and MCP.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const paths = require('./paths.js');
const store = require('./learning-store.js');
const schema = require('./learning-schema.js');
const exceptions = require('./learning-exception.js');
const policy = require('./learning-policy.js');
const { rank, tokenize, BOUNDS } = require('./learning-rank.js');

const MAX_TEXT = 2048;
const CANDIDATES_PER_SCOPE = 128;
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const lower = (s) => s.toLowerCase();
const platform = () => process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
function invalid() {
  return Object.assign(new TypeError('Invalid memory search arguments'), { code: 'LEARNING_INVALID' });
}
function bounded(s, n) {
  return typeof s === 'string' && s.length <= n && Buffer.byteLength(s, 'utf8') <= n;
}
function stringList(v) {
  if (!Array.isArray(v) || v.length > 32 || !v.every((x) => bounded(x, 64) && x.trim())) throw invalid();
  return [...new Set(v.map(lower))];
}

// Read at most the declared bound, and never execute project files.
function readSmall(root, file, max, stats) {
  let fd;
  try {
    if (paths.unsafePath(root, file, 'file')) return '';
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > max) return '';
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(max + 1);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    if (stats) { stats.bytesRead += n; stats.filesRead++; }
    return n <= max ? buf.toString('utf8', 0, n) : '';
  } catch { return ''; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function discover(root, preferred = [], stats) {
  const technologies = new Set();
  const versions = Object.create(null);
  let manifest;
  try { manifest = JSON.parse(readSmall(root, path.join(root, 'package.json'), 65536, stats)); } catch { /* no usable manifest */ }
  if (object(manifest)) {
    technologies.add('node');
    if (object(manifest.engines) && bounded(manifest.engines.node, 32)) versions.node = manifest.engines.node;
    for (const section of ['dependencies', 'devDependencies']) {
      if (!object(manifest[section])) continue;
      const dependencies = Object.entries(manifest[section]).slice(0, 256);
      dependencies.sort(([a], [b]) => Number(preferred.includes(lower(b))) - Number(preferred.includes(lower(a))));
      for (const [name, version] of dependencies) {
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(name)) continue;
        const key = lower(name);
        if (!technologies.has(key) && technologies.size >= BOUNDS.versions) continue;
        technologies.add(key);
        if (key !== 'node' && bounded(version, 32) && Object.keys(versions).length < BOUNDS.versions) versions[key] = version;
      }
    }
  }
  // Setup documents are passive hints only. Recognize established stack names.
  const stack = readSmall(root, path.join(root, '.maestro', 'setup', '02-technology-stack.md'), 32768, stats);
  for (const name of ['node', 'typescript', 'javascript', 'python', 'rust', 'java', '.net', 'c#', 'react', 'express']) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp('(^|[^a-z0-9])' + escaped + '([^a-z0-9]|$)', 'i').test(stack)) technologies.add(name);
  }
  return { technologies: [...technologies].slice(0, 32), versions, os: [platform()], components: [] };
}

function contextFor(root, filters, stats) {
  if (filters === undefined) return discover(root, [], stats);
  if (!object(filters) || Object.keys(filters).some((k) => !['technologies', 'os', 'versions', 'components'].includes(k))) throw invalid();
  const preferred = own(filters, 'technologies') ? stringList(filters.technologies) : [];
  const ctx = discover(root, preferred, stats);
  for (const key of ['technologies', 'os', 'components']) if (own(filters, key)) ctx[key] = stringList(filters[key]);
  if (own(filters, 'versions')) {
    if (!object(filters.versions) || Object.keys(filters.versions).length > 32) throw invalid();
    const versions = Object.create(null);
    for (const [name, range] of Object.entries(filters.versions)) {
      if (!bounded(name, 64) || !bounded(range, 32)) throw invalid();
      const key = lower(name);
      if (!key || own(versions, key)) throw invalid();
      versions[key] = range;
    }
    ctx.versions = versions;
  }
  return ctx;
}

// Simple version ranges, using the same conservative interval interpretation as the ranker.
function interval(raw) {
  if (typeof raw !== 'string') return null;
  const m = /^(>=|<=|>|<|=|\^|~)?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(x|X|\*))?$/.exec(raw);
  if (!m || (m[4] !== undefined && m[5] !== undefined)) return null;
  const [major, minor, patch] = [m[2], m[3], m[4]].map((p) => p === undefined ? 0 : Number(p));
  if ([major, minor, patch].some((p) => !Number.isSafeInteger(p) || p > 999999)) return null;
  const point = major * 1e12 + minor * 1e6 + patch;
  if (!Number.isSafeInteger(point)) return null;
  const step = m[4] !== undefined ? 1 : m[3] !== undefined ? 1e6 : 1e12;
  switch (m[1]) {
    case '>=': return [point, Infinity];
    case '>': return [point + step, Infinity];
    case '<': return [-Infinity, point];
    case '<=': return [-Infinity, point + step];
    case '^': return [point, major > 0 || m[3] === undefined ? (major + 1) * 1e12 :
      minor > 0 || m[4] === undefined ? (minor + 1) * 1e6 : patch + 1];
    case '~': return [point, m[3] === undefined ? (major + 1) * 1e12 : major * 1e12 + (minor + 1) * 1e6];
    default: return [point, point + step];
  }
}

// Tags prefixed with stage- restrict a lesson to the named stages.
// Without a stage, only general lessons are applicable.
function stageApplicable(record, stage) {
  const stages = record.tags.map(lower).filter((tag) => tag.startsWith('stage-'));
  return !stages.length || (stage !== undefined && stages.includes('stage-' + lower(stage.trim())));
}

function applicable(record, ctx) {
  for (const key of ['os', 'technologies']) {
    if (record[key].length && !record[key].some((x) => ctx[key].includes(lower(x)))) return false;
  }
  if (record.components.length &&
      !record.components.some((x) => ctx.components.includes(lower(x)))) return false;
  for (const [name, range] of Object.entries(record.versions || {})) {
    const allowed = interval(range);
    const actual = interval(ctx.versions[lower(name)]);
    if (!allowed || !actual || actual[0] < allowed[0] || actual[1] > allowed[1]) return false;
  }
  return true;
}
function fileComponents(files) {
  const result = new Set();
  for (const file of files || []) {
    // Hints are names only. No files are opened or resolved from these paths.
    if (/^(?:[a-z]:|[\\/])|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(file)) continue;
    for (const part of lower(file).split(/[\\/]/).slice(-2)) {
      const name = part.replace(/\.[^.]*$/, '');
      if (/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)) result.add(name);
    }
  }
  return [...result];
}
// Require a conjunction of specific query concepts before inferring a domain.
// These aliases describe the repository's conventional component names.
function queryComponents(query) {
  const terms = new Set(tokenize(query, true));
  const has = (...words) => words.some((word) => terms.has(word));
  const found = [];
  if (has('rename') && has('file', 'busy', 'eperm', 'filesystem')) found.push('fsx');
  if (has('file', 'filesystem') && has('process') && has('open', 'held', 'busy')) found.push('fsx');
  if (has('powershell', 'pwsh') && has('quote', 'quoting', 'argument', 'arguments', 'spaces')) found.push('shell');
  if (has('unicode') && has('path', 'paths', 'encoding')) found.push('paths');
  if (has('layer', 'layered', 'architecture') && has('boundary', 'persistence')) found.push('architecture');
  if (has('lock') && has('stale', 'release', 'write')) found.push('lock');
  if (has('index', 'rebuild') && has('journal', 'authoritative')) found.push('store');
  if (has('persistence', 'database') && has('database', 'engine') && has('order', 'engine')) found.push('store');
  return found;
}
function clip(s, max) {
  if (Buffer.byteLength(s, 'utf8') <= max) return s;
  let out = '';
  for (const c of s) {
    if (Buffer.byteLength(out + c, 'utf8') > max) break;
    out += c;
  }
  return out.trimEnd();
}
function escape(s) {
  return s.replace(/[&<>"'\x00-\x1f\x7f]/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c] || ' '));
}
const priority = (r) => r.status === 'approved' ? (r.scope === 'project' ? 0 : 2) :
  r.status === 'confirmed' ? (r.scope === 'project' ? 1 : 3) : 4;
const idValid = (id, scope) => typeof id === 'string' &&
  new RegExp('^' + (scope === 'project' ? 'PL' : 'GL') + '-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$').test(id);

// The search index returns the anchor, latest state, historical veto and
// strongest positive snapshot together under one published head.
function lessonKey(id) {
  return crypto.createHash('sha256').update('maestro-evidence.link.v1:' + id, 'utf8').digest('hex').slice(0, 16);
}
function projectLessons(records) {
  const groups = new Map();
  for (const record of records) {
    const link = record.tags.find((tag) => /^me1-l-[0-9a-f]{16}$/.test(tag));
    const key = record.scope + ':' + (link ? link.slice(6) : lessonKey(record.id));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ record, linked: !!link });
  }
  const lessons = [];
  let unresolved = 0;
  for (const group of groups.values()) {
    const anchor = group.find((item) => !item.linked);
    if (!anchor) { unresolved++; continue; }
    if (group.some(({ record }) => record.tags.some((tag) => /^me1-c-[0-9a-f]{16}-/.test(tag)))) continue;
    const statuses = group.map(({ record }) => record.status);
    if (statuses.some((s) => ['rejected', 'deprecated', 'merged'].includes(s))) continue;
    const latest = group.reduce((a, b) =>
      parseInt(a.record.id.slice(3, 11), 16) > parseInt(b.record.id.slice(3, 11), 16) ? a : b);
    lessons.push({ ...anchor.record, status: latest.record.status });
  }
  return { lessons, unresolved };
}

// Deduplicate presentation only when guidance and applicability agree.
function guidanceKey(record) {
  const list = (values) => (values || []).map(lower).sort();
  return JSON.stringify([record.topic || '', record.choice || '',
    lower(record.correction).replace(/\s+/g, ' ').trim(), list(record.technologies),
    list(record.os), list(record.components), Object.entries(record.versions || {}).sort()]);
}

// Keep the authority visible before spending space on individual lesson IDs.
// The structured conflict list retains every original entry.
function conflictNotices(conflicts) {
  const groups = new Map();
  const other = [];
  for (const conflict of conflicts) {
    const adrs = conflict.ids.filter((id) => /^ADR-\d{3,6}$/.test(id)).sort();
    if (!adrs.length || !conflict.message.startsWith('Accepted project ADR')) {
      other.push(conflict);
      continue;
    }
    const topic = lower(conflict.topic);
    const key = JSON.stringify([topic, conflict.controlling, adrs]);
    if (!groups.has(key)) groups.set(key, { topic, adrs, lessons: new Set(), message: conflict.message });
    for (const id of conflict.ids) if (!adrs.includes(id)) groups.get(key).lessons.add(id);
  }
  const notices = [];
  const hidden = new Set();
  let bytes = 0;
  const add = (line) => {
    const n = Buffer.byteLength(line + '\n', 'utf8');
    if (bytes + n > 1750) return false;
    notices.push(line);
    bytes += n;
    return true;
  };
  const ordered = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  const shown = [];
  for (const [, group] of ordered) {
    const count = group.lessons.size;
    const line = `Conflict ${group.topic} ${group.adrs.join(' / ')}: ${group.message} (${count} withheld).`;
    if (add(line)) shown.push({ index: notices.length - 1, group });
    else for (const id of group.lessons) hidden.add(id);
  }
  // Include IDs only after all topic/ADR summaries have been considered.
  for (const { index, group } of shown) {
    const suffix = ' ' + [...group.lessons].sort().join(' / ');
    const n = Buffer.byteLength(suffix, 'utf8');
    if (bytes + n <= 1750) { notices[index] += suffix; bytes += n; }
  }
  for (const c of other) {
    const line = (c.ids.length ? 'Conflict ' + c.topic + ' ' + c.ids.join(' / ') + ': ' : '') + c.message;
    if (!add(line)) for (const id of c.ids) hidden.add(id);
  }
  return { notices, hidden };
}

function search(options = {}) {
  if (!object(options)) throw invalid();
  const { projectRoot, home, query, stage, files, filters } = options;
  if (typeof projectRoot !== 'string' || !bounded(query, BOUNDS.queryBytes) || !query.trim() ||
      (stage !== undefined && (!bounded(stage, 64) || !stage.trim())) ||
      (files !== undefined && (!Array.isArray(files) || files.length > 32 ||
        !files.every((f) => bounded(f, 512) && f.trim()))) ||
      (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 1))) throw invalid();
  const limit = Math.min(options.limit === undefined ? 3 : options.limit, BOUNDS.limit);
  // Validate roots through the store before passive reads.
  const handles = [];
  const candidates = [];
  const projectPolicy = policy.readPolicy(projectRoot);
  const policyDecision = policy.evaluate(projectPolicy, files);
  const stats = { bytesRead: projectPolicy.bytesRead, filesRead: projectPolicy.filesRead };
  let truncated = false;
  let missingIndex = false;
  let omitted = 0;
  try {
    const ctx = contextFor(projectRoot, filters, stats);
    const explicitComponents = filters !== undefined && own(filters, 'components');
    if (!explicitComponents) {
      // Exact query names and file names establish component context.
      ctx.components = [...new Set([...fileComponents(files), ...tokenize(query, true), ...queryComponents(query)])];
    }
    const accepts = (record) => stageApplicable(record, stage) && applicable(record, ctx);
    const collect = (found, scope, target) => {
      if (!found || !Array.isArray(found.records) || !object(found.coverage) ||
          typeof found.coverage.complete !== 'boolean' || typeof found.coverage.truncated !== 'boolean' ||
          found.records.length > CANDIDATES_PER_SCOPE ||
          !Number.isSafeInteger(found.bytesRead) || found.bytesRead < 0 ||
          !Number.isSafeInteger(found.filesRead) || found.filesRead < 0) {
        throw Object.assign(new Error('Learning search index returned invalid coverage'), { code: 'LEARNING_INDEX_UNAVAILABLE' });
      }
      stats.bytesRead += found.bytesRead;
      stats.filesRead += found.filesRead;
      truncated ||= !found.coverage.complete || !!found.coverage.truncated;
      missingIndex ||= found.coverage.reason === 'index-rebuild-required';
      let valid = true;
      for (const entry of found.records) {
        if (!object(entry) || !idValid(entry.id, scope)) { omitted++; valid = false; continue; }
        const { id, ...record } = entry;
        try { schema.validateRecord(record); } catch { omitted++; valid = false; continue; }
        if (record.tags.includes('mp1-proposal') || record.tags.includes('gu1-usage')) continue;
        try { if (exceptions.target(record)) continue; } catch { omitted++; valid = false; continue; }
        target.push({ id, scope, ...record });
      }
      return valid && found.coverage.complete && !found.coverage.truncated;
    };
    for (const scope of ['project', 'global']) {
      const handle = store.open({ scope, projectRoot, home });
      handles.push(handle);
      if (typeof handle.searchCandidates !== 'function') {
        throw Object.assign(new Error('Learning search index API is unavailable'), { code: 'LEARNING_INDEX_UNAVAILABLE' });
      }
      let found;
      try {
        found = handle.searchCandidates(query, { limit: CANDIDATES_PER_SCOPE, accept: accepts });
      } catch (err) {
        if (err && err.code === 'LEARNING_CORRUPT') {
          truncated = true;
          omitted++;
          continue;
        }
        throw err;
      }
      collect(found, scope, candidates);
    }
    const lexicalIds = new Set(candidates.map(r => r.id));
    const topicNames = [...new Set(candidates.filter(r => r.topic && r.choice).map(r => r.topic))].sort();
    const uncertainTopics = new Set();
    if (topicNames.length) {
      let covered = true;
      const related = [];
      for (let i = 0; i < topicNames.length; i += 256) {
        const topics = topicNames.slice(i, i + 256);
        for (let s = 0; s < handles.length; s++) {
          try {
            const found = handles[s].searchCandidates('', { limit: CANDIDATES_PER_SCOPE, topics, accept: accepts });
            covered = collect(found, s === 0 ? 'project' : 'global', related) && covered;
          } catch (err) {
            if (err.code !== 'LEARNING_CORRUPT') throw err;
            covered = false;
          }
        }
      }
      if (!covered) {
        for (const topic of topicNames) uncertainTopics.add(topic);
        truncated = true;
      }
      const seen = new Set(candidates.map(r => r.id));
      for (const record of related) if (!seen.has(record.id)) { candidates.push(record); seen.add(record.id); }
    }
    const projection = projectLessons(candidates);
    omitted += projection.unresolved;
    if (omitted) truncated = true;
    let eligible = projection.lessons.filter((r) =>
      ['approved', 'confirmed', 'candidate'].includes(r.status) && stageApplicable(r, stage) && applicable(r, ctx));
    const hints = fileComponents(files);
    const hinted = (r) => r.components.some((c) => hints.includes(lower(c)));
    const conflicts = policyDecision.notices.slice();
    // Setup rules have no structured topic or choice. A matching or unresolved
    // blocker cannot be compared safely with either store's prose guidance.
    if (policyDecision.blocked) eligible = [];
    // An accepted project decision controls either journal, even when there
    // is no project lesson for the topic. Compare structured tokens only.
    const decisions = new Map();
    for (const decision of projectPolicy.decisions || []) {
      if (!decisions.has(decision.topic)) decisions.set(decision.topic, []);
      decisions.get(decision.topic).push(decision);
    }
    eligible = eligible.filter((r) => {
      if (!r.topic || !r.choice) return true;
      const matching = decisions.get(lower(r.topic));
      if (!matching || matching.every((d) => d.choice === lower(r.choice))) return true;
      const ids = matching.map((d) => d.id);
      const controlling = new Set(matching.map((d) => d.choice)).size === 1 ? ids[0] : null;
      conflicts.push({ topic: r.topic, ids: [...ids, r.id], controlling,
        message: controlling ? 'Accepted project ADR controls; conflicting lesson withheld.' :
          'Accepted project ADRs disagree; owner review is required.' });
      return false;
    });
    if (uncertainTopics.size) {
      eligible = eligible.filter(r => !uncertainTopics.has(r.topic));
      conflicts.push({ topic: 'topic-coverage', ids: [], controlling: null,
        message: 'Decision-topic coverage is uncertain; affected advice was withheld.' });
    }
    if (eligible.some((r) => r.scope === 'global')) {
      try {
        const state = exceptions.lookup(handles[0]);
        stats.bytesRead += state.bytesRead;
        stats.filesRead += state.filesRead;
        eligible = eligible.filter((r) => {
          if (r.scope !== 'global' || !state.ids.has(r.id)) return true;
          conflicts.push({ topic: 'project-exception', ids: [r.id], controlling: null,
            message: 'A project exception withholds this global lesson.' });
          return false;
        });
      } catch {
        truncated = true;
        eligible = eligible.filter((r) => r.scope !== 'global');
        conflicts.push({ topic: 'project-exception', ids: [], controlling: null,
          message: 'Project exception state is uncertain; global advice was withheld.' });
      }
    }
    const withheld = new Set();
    const topics = new Map();
    for (const r of eligible) {
      if (!r.topic || !r.choice) continue;
      if (!topics.has(r.topic)) topics.set(r.topic, []);
      topics.get(r.topic).push(r);
    }
    for (const [topic, records] of topics) {
      const ordered = records.slice().sort((a, b) => priority(a) - priority(b) || a.id.localeCompare(b.id));
      const first = ordered[0];
      const topChoices = new Set(ordered.filter((r) => priority(r) === priority(first)).map((r) => r.choice));
      if (topChoices.size > 1) {
        for (const r of ordered) withheld.add(r.id);
        const opponent = ordered.find((r) => priority(r) === priority(first) && r.choice !== first.choice);
        conflicts.push({ topic, ids: [first.id, opponent.id], controlling: null, message: 'Owner review is required.' });
        continue;
      }
      for (const other of ordered.slice(1)) {
        if (other.choice === first.choice) continue;
        withheld.add(other.id);
        conflicts.push({ topic, ids: [first.id, other.id], controlling: first.id,
          message: 'Higher-priority guidance controls.' });
      }
    }
    const pool = [...new Map(eligible.filter((r) => lexicalIds.has(r.id) && !withheld.has(r.id)).map((r) => [r.id, r])).values()];
    // The ranker limits output to five. Score separately per authority group and
    // component preference so lower authority cannot displace higher authority.
    const ranked = [];
    for (let p = 0; p <= 4; p++) for (const prefer of [true, false]) {
      const group = pool.filter((r) => priority(r) === p && hinted(r) === prefer);
      if (!group.length) continue;
      // Ranker has a per-call candidate cap and a 32-component filter bound.
      // Since applicability was checked above, remove the component restriction here.
      const equivalent = new Map();
      for (const r of group) {
        const key = guidanceKey(r);
        if (!equivalent.has(key)) equivalent.set(key, []);
        equivalent.get(key).push(r);
      }
      const docs = [...equivalent.values()].map((items) => {
        const { scope, ...r } = items[0];
        return { ...r, components: [] };
      });
      const result = rank({ query, candidates: docs, filters: { ...ctx, components: [] }, limit: 5 });
      const byId = new Map([...equivalent.values()].map((items) => [items[0].id, items]));
      const ordered = result.map((item) => byId.get(item.id));
      for (let i = 0; i < group.length && ordered.some((items) => items.length > i); i++) {
        for (const items of ordered) if (items[i]) ranked.push(items[i]);
      }
    }
    // Reserve space for conflict notices before selecting advice. If a notice
    // cannot be rendered, withhold its associated advice for owner review.
    const { notices, hidden } = conflictNotices(conflicts);
    if (hidden.size) notices.push('Additional conflicts require owner review.');
    if (truncated) notices.push('Search coverage is incomplete; additional matches may exist.');
    if (missingIndex) notices.push('A learning search index requires rebuilding.');
    if (omitted) notices.push('Unsafe, invalid or unresolved stored records were omitted.');
    const results = ranked.filter((r) => !hidden.has(r.id)).slice(0, limit).map((r) => ({
      id: r.id, scope: r.scope, status: r.status,
      sourceIds: [r.id],
      title: clip(escape(r.title), 160),
      recommendation: clip(escape(r.correction), 260),
      reason: hinted(r) ? 'Matches the requested file component.' : 'Matches the search terms.',
    }));
    const lines = [];
    let size = 0;
    const add = (line) => {
      const n = Buffer.byteLength(line + (lines.length ? '\n' : ''), 'utf8');
      if (size + n > MAX_TEXT) return false;
      lines.push(line); size += n; return true;
    };
    for (const notice of notices) add(notice);
    const display = new Map();
    for (const r of results) {
      const original = pool.find((item) => item.id === r.id);
      const key = guidanceKey(original);
      if (!display.has(key)) display.set(key, []);
      display.get(key).push(r);
    }
    const displayGroups = [...display.values()];
    for (let i = 0; i < displayGroups.length; i++) {
      const group = displayGroups[i];
      const r = group[0];
      const available = Math.floor((MAX_TEXT - size - (lines.length ? 1 : 0)) / (displayGroups.length - i));
      const prefix = group.map((source) => source.id + ' [' + source.scope + ', ' + source.status + ']').join(' / ') + ' ';
      const remaining = available - Buffer.byteLength(prefix + ' — ', 'utf8');
      const title = clip(r.title, Math.max(0, Math.min(100, Math.floor(remaining / 3))));
      const recommendation = clip(r.recommendation, Math.max(0, remaining - Buffer.byteLength(title, 'utf8')));
      add(prefix + title + ' — ' + recommendation);
    }
    const text = lines.join('\n');
    return { results, conflicts, text, bytes: Buffer.byteLength(text, 'utf8'), stats,
      coverage: { complete: !truncated, truncated } };
  } finally { for (const handle of handles) handle.close(); }
}
module.exports = { search };
