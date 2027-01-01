'use strict';

// Proposals are append-only project records. Only a durable owner publication
// intent may precede a global append. The global key depends on public text.
const crypto = require('node:crypto');
const path = require('node:path');
const schema = require('./learning-schema.js');
const evidence = require('./learning-evidence.js');
const promotion = require('./learning-promotion.js');
const { requireOwnerTerminal } = require('./owner.js');

const MARK = 'mp1-proposal';
const ID = /^(PL|GL)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{64}$/;
const FIELDS = ['title', 'category', 'description', 'cause', 'correction', 'prevention',
  'tags', 'technologies', 'os', 'components'];
const hash = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function fail(message, code = 'LEARNING_INVALID') {
  throw Object.assign(new Error(message), { code });
}
function isProposal(record) { return !!record && Array.isArray(record.tags) && record.tags.includes(MARK); }
function all(handle) {
  const records = [];
  let after = 0;
  for (;;) {
    const page = handle.list({ limit: 1000, after });
    records.push(...page.records);
    if (!page.next) break;
    if (page.next <= after) fail('Invalid journal pagination');
    after = page.next;
  }
  return records;
}
function contentOf(record) {
  return Object.fromEntries(FIELDS.map((key) => [key, record[key]]));
}
function parse(record) {
  const tag = (prefix) => {
    const found = record.tags.filter((t) => t.startsWith(prefix));
    if (found.length !== 1) fail('Invalid proposal history');
    return found[0].slice(prefix.length);
  };
  const source = 'PL-' + tag('mp1-s-');
  const state = tag('mp1-state-');
  const revision = Number(tag('mp1-r-'));
  const link = record.tags.find((t) => t.startsWith('mp1-p-'));
  const id = link ? 'PL-' + link.slice(6) : record.id;
  const pub = record.tags.find((t) => t.startsWith('mp1-g-'));
  const globalId = pub ? 'GL-' + pub.slice(6) : null;
  if (!ID.test(source) || !ID.test(id) || (globalId && !ID.test(globalId)) ||
      !['pending', 'deferred', 'rejected', 'publishing', 'approved'].includes(state) ||
      !Number.isSafeInteger(revision) || revision < 1 || record.status !== 'candidate' ||
      record.evidence.length !== 1) fail('Invalid proposal history');
  const content = contentOf(record);
  content.tags = content.tags.filter((t) => !t.startsWith('mp1-'));
  const sourceDigest = record.evidence[0].sha256;
  const digest = hash({ id, revision, source, sourceDigest, content });
  return { id, source, sourceDigest, state, revision, content, digest, globalId };
}
function load(handle) {
  const map = new Map();
  for (const record of all(handle)) {
    if (!isProposal(record)) continue;
    const p = parse(record);
    const previous = map.get(p.id);
    if (!previous && p.id !== record.id) fail('Invalid proposal history');
    if (previous && (previous.source !== p.source || previous.sourceDigest !== p.sourceDigest ||
        p.revision < previous.revision || p.revision > previous.revision + 1)) fail('Invalid proposal history');
    map.set(p.id, p);
  }
  return map;
}
// The trusted privacy context of a promotion: the project identity plus the
// private component labels of the confirmed source record. A private label
// that is also an ordinary English word cannot be recognised as a name by
// heuristics, so it travels as an explicit trusted term and is refused in
// every promoted projection. A public component label names a portable
// architecture role and stays usable in ordinary prose. The terms are bounded
// and deduplicated, and the project identity always survives the bound.
function privacyTerms(root, record) {
  const name = path.basename(path.resolve(root)).trim().slice(0, 128);
  if (name.length < 2) fail('Project privacy context is unavailable');
  const terms = [name];
  for (const label of promotion.privateComponentTerms(record)) {
    if (terms.length >= promotion.MAX_PRIVATE_TERMS) break;
    if (terms.some((existing) => existing.toLowerCase() === label.toLowerCase())) continue;
    terms.push(label);
  }
  return terms;
}

function sourceFor(handle, id, root) {
  if (!ID.test(id) || !id.startsWith('PL-')) fail('A project lesson ID is required');
  const view = evidence.get(handle, id);
  if (!view || view.status !== 'confirmed' || view.suspended || isProposal(view.record) ||
      view.record.tags.some((t) => t.startsWith('mp1-'))) fail('A confirmed project lesson is required');
  return { source: { scope: 'project', record: view.record }, terms: privacyTerms(root, view.record),
    digest: hash(view.record) };
}
function validate(source, content) {
  // Catalog text is independently authored and may overlap source prose.
  const selected = promotion.selectPromotionDraft(source.source, { forbiddenTerms: source.terms, draft: content });
  if (selected.kind === 'template' && hash(selected.content) === hash(content)) return selected.content;
  return promotion.validatePromotionEdit(source.source, content, source.terms);
}
function save(handle, p, initial = false) {
  const tags = [...p.content.tags, MARK, 'mp1-s-' + p.source.slice(3),
    'mp1-state-' + p.state, 'mp1-r-' + p.revision];
  if (!initial) tags.push('mp1-p-' + p.id.slice(3));
  if (p.globalId) tags.push('mp1-g-' + p.globalId.slice(3));
  const record = { schema: schema.RECORD_SCHEMA, ...p.content, status: 'candidate', tags,
    evidence: [{ kind: 'digest', sha256: p.sourceDigest }] };
  return handle.append(record).id;
}
function publicView(p) {
  return { id: p.id, state: p.state, revision: p.revision, digest: p.digest, content: p.content };
}
function refresh(p, handle, root) {
  const src = sourceFor(handle, p.source, root);
  if (src.digest !== p.sourceDigest) fail('The source lesson has changed');
  return { src, content: validate(src, p.content) };
}
function propose(handle, root, sourceId, draft) {
  return handle.withWriteLock(() => {
    const src = sourceFor(handle, sourceId, root);
    const selected = promotion.selectPromotionDraft(src.source, { forbiddenTerms: src.terms, draft });
    const existing = [...load(handle).values()].find((p) => p.source === sourceId &&
      p.sourceDigest === src.digest && ['pending', 'deferred', 'publishing', 'approved'].includes(p.state) &&
      hash(p.content) === hash(selected.content));
    if (existing) return publicView(existing);
    const p = { source: sourceId, sourceDigest: src.digest, state: 'pending', revision: 1,
      content: selected.content, globalId: null };
    p.id = save(handle, p, true);
    return publicView(load(handle).get(p.id));
  });
}
function page(handle, { limit = 20, cursor } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('Invalid proposal page limit');
  let offset = 0;
  if (cursor !== undefined && cursor !== null) {
    if (typeof cursor !== 'string' || !/^p1-[0-9]{1,12}$/.test(cursor)) fail('Invalid proposal cursor');
    offset = Number(cursor.slice(3));
  }
  const active = [...load(handle).values()].filter((p) => ['pending', 'deferred', 'publishing'].includes(p.state));
  return { proposals: active.slice(offset, offset + limit).map(publicView),
    next: offset + limit < active.length ? 'p1-' + (offset + limit) : null };
}
function globalKey(content) {
  return 'mp1-h-' + hash(content).slice(0, 48).match(/.{1,12}/g).join('-');
}
function findGlobal(handle, content) {
  const key = globalKey(content);
  for (const record of all(handle)) {
    if (!record.tags.includes(key)) continue;
    const projected = { ...contentOf(record), tags: record.tags.filter((t) => t !== key) };
    if (record.status !== 'approved' || hash(projected) !== hash(content)) fail('Global publication key conflict');
    return record;
  }
  return null;
}
function decide(handle, global, root, item) {
  requireOwnerTerminal('learning review');
  if (!schema.isPlainObject(item) || Object.keys(item).some((k) => !['id', 'digest', 'action', 'draft'].includes(k)) ||
      !ID.test(item.id) || !item.id.startsWith('PL-') ||
      (item.digest !== undefined && (typeof item.digest !== 'string' || !SHA.test(item.digest))) ||
      (item.action === 'approve' && item.digest === undefined) ||
      !['approve', 'edit', 'reject', 'defer'].includes(item.action) ||
      (item.action !== 'edit' && item.draft !== undefined)) fail('Invalid review item');
  return handle.withWriteLock(() => {
    const p = load(handle).get(item.id);
    if (!p) fail('Unknown proposal');
    if (item.digest !== undefined && p.digest !== item.digest) fail('Proposal revision is stale', 'DIGEST_MISMATCH');
    if (p.state === 'approved' && item.action === 'approve') {
      return { id: p.id, state: p.state, globalId: p.globalId };
    }
    if (p.state === 'rejected' && item.action === 'reject' || p.state === 'deferred' && item.action === 'defer') {
      return { id: p.id, state: p.state };
    }
    if (!['pending', 'deferred', 'publishing'].includes(p.state) ||
        (p.state === 'publishing' && item.action !== 'approve')) fail('Proposal cannot be changed in its current state');
    if (item.action === 'approve') {
      if (!global) fail('Global store is required');
      return global.withWriteLock(() => {
        let published = findGlobal(global, p.content);
        if (!published) {
          const { content } = refresh(p, handle, root);
          if (p.state !== 'publishing') {
            p.state = 'publishing';
            save(handle, p);
          }
          const record = { schema: schema.RECORD_SCHEMA, ...content, status: 'approved',
            tags: [...content.tags, globalKey(content)], evidence: [] };
          const { id } = global.append(record);
          published = { id, title: content.title };
        } else if (p.state !== 'publishing') {
          // Even an existing global match requires a current owner-approved source.
          refresh(p, handle, root);
        }
        p.state = 'approved';
        p.globalId = published.id;
        save(handle, p);
        return { id: p.id, state: p.state, globalId: p.globalId };
      });
    }
    const src = sourceFor(handle, p.source, root);
    if (src.digest !== p.sourceDigest) fail('The source lesson has changed');
    if (item.action === 'edit') {
      p.content = validate(src, item.draft);
      p.revision++;
      p.state = 'pending';
    } else p.state = item.action === 'reject' ? 'rejected' : 'deferred';
    save(handle, p);
    return publicView(load(handle).get(p.id));
  });
}
function review(handle, global, root, items) {
  requireOwnerTerminal('learning review');
  if (!Array.isArray(items) || !items.length || items.length > 100) fail('A bounded review batch is required');
  return items.map((item) => {
    try {
      const result = decide(handle, global, root, item);
      if (result.globalId) {
        const record = global.get(result.globalId).record;
        if (!record) fail('Published lesson is unavailable');
        return { id: item.id, action: item.action, ok: true, state: result.state,
          lesson: { id: record.id, scope: 'global', status: record.status, title: record.title } };
      }
      return { ...result, id: item.id, action: item.action, ok: true };
    }
    catch (err) { return { id: item && typeof item.id === 'string' && ID.test(item.id) ? item.id : null,
      action: item && ['approve', 'edit', 'reject', 'defer'].includes(item.action) ? item.action : null,
      ok: false, code: err.code || 'LEARNING_INVALID', error: 'Proposal decision could not be completed' }; }
  });
}
module.exports = { isProposal, propose, page, decide, review };
