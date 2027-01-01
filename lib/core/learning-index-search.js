'use strict';

// Immutable authenticated nodes and posting blocks in a committed epoch.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const paths = require('./paths.js');
const rank = require('./learning-rank.js');
const MAX_TERMS = 128;
const PAIR_TERMS = 4;
const MAX_POSTINGS = 256;
const BLOCK = 8;
const PENDING_BATCH = 128;
const MAX_NODE = 256 * 1024;
const MAX_DEPTH = 64;
const INDEX_BYTES = 2 * 1024 * 1024;
// Leave index read capacity for the linked lesson state and topic checks.
const LOOKUP_BYTES = 768 * 1024;
const PENDING_BYTES = INDEX_BYTES - LOOKUP_BYTES;
const RELATED_RESERVE = 256 * 1024;
const QUERY_TERMS = 32;
const EPOCH = /^[0-9a-f]{32}$/;
const VERSION = 7;
const digest = (s) => crypto.createHash('sha256').update(s).digest('hex');
function fail(message) { return Object.assign(new Error(message), { code: 'LEARNING_CORRUPT' }); }
function filename(dir, epoch) {
  if (!EPOCH.test(epoch)) throw fail('Invalid search epoch');
  const file = path.join(dir, 'search-' + epoch + '.idx');
  if (paths.unsafePath(dir, file, 'file')) throw fail('Unsafe search index path');
  return file;
}
function terms(record) {
  if (isAuxiliary(record)) return { words: [], partial: false };
  const fields = [...(record.components || []), ...(record.tags || []), record.title || '',
    record.category || '', record.description || '', record.cause || '', record.correction || '', record.prevention || ''];
  const words = [];
  let partial = false;
  for (const field of fields) {
    const tokens = rank.tokenize(field.replace(/\bme1-[a-z0-9-]+\b/gi, ' '));
    if (tokens.length >= 512) partial = true;
    for (const word of tokens) {
      if (/^me1(?:$|[a-f0-9]{12,}$)/i.test(word) || words.includes(word)) continue;
      if (words.length >= MAX_TERMS) { partial = true; continue; }
      words.push(word);
    }
  }
  return { words, partial };
}
function keys(words, pairLimit = PAIR_TERMS) {
  const result = words.map((word) => 't:' + word);
  const pair = words.slice(0, pairLimit);
  for (let i = 0; i < pair.length; i++) for (let j = i + 1; j < pair.length; j++)
    result.push('p:' + [pair[i], pair[j]].sort().join(' '));
  return result;
}
function chain(hash, entries) {
  let value = hash ? BigInt('0x' + hash) : 0n;
  for (const e of entries) value ^= BigInt('0x' + digest(JSON.stringify(e)));
  return value.toString(16).padStart(64, '0');
}
function readNode(fd, ref, length, counters, budget = INDEX_BYTES) {
  if (!Array.isArray(ref) || ref.length !== 3 || !Number.isSafeInteger(ref[0]) || ref[0] < 0 ||
      !Number.isInteger(ref[1]) || ref[1] < 1 || ref[1] > MAX_NODE || ref[0] + ref[1] > length ||
      typeof ref[2] !== 'string' || !/^[a-f0-9]{64}$/.test(ref[2])) throw fail('Invalid search node reference');
  if (counters && counters.bytesRead + ref[1] > budget) {
    throw Object.assign(new Error('Search read budget reached'), { code: 'SEARCH_BUDGET' });
  }
  const buf = Buffer.allocUnsafe(ref[1]);
  const n = fs.readSync(fd, buf, 0, buf.length, ref[0]);
  if (counters) counters.bytesRead += n;
  if (n !== buf.length || digest(buf) !== ref[2]) throw fail('Search node integrity check failed');
  try { return JSON.parse(buf.toString('utf8')); } catch { throw fail('Invalid search node'); }
}
function linkKey(record, entry) {
  const tag = (record.tags || []).find(t => /^me1-l-[0-9a-f]{16}$/.test(t));
  return 'l:' + (tag ? tag.slice(6) : digest('maestro-evidence.link.v1:' + entry.id).slice(0, 16));
}
function isAuxiliary(record) {
  const tags = record.tags || [];
  return tags.includes('mp1-proposal') || tags.includes('gu1-usage');
}
// Only the typed project usage identity participates in this index.
function usageKey(record) {
  const tags = record.tags || [];
  if (!tags.includes('gu1-usage')) return null;
  const ref = tags.find(t => /^gu1-ref-GL-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(t));
  const task = tags.find(t => /^gu1-task-[0-9a-f]{24}$/.test(t));
  const attempt = tags.find(t => /^gu1-attempt-\d{1,7}$/.test(t));
  const action = tags.find(t => /^gu1-action-(retrieved|included)$/.test(t));
  const evidence = record.evidence;
  if (!ref || !task || !attempt || Number(attempt.slice(12)) > 1000000 || !action ||
      !Array.isArray(evidence) || evidence.length !== 1 || evidence[0].kind !== 'digest' ||
      !/^[0-9a-f]{64}$/.test(evidence[0].sha256)) return null;
  return digest(JSON.stringify([ref, task, Number(attempt.slice(12)), action, evidence[0].sha256]));
}
function filterMetadata(record) {
  return { tags: record.tags || [], os: record.os || [], technologies: record.technologies || [],
    components: record.components || [], versions: record.versions || {} };
}
function topicKey(topic) { return 'd:' + digest(topic); }
function postingKeys(words, record) {
  return [...keys(words), ...(!isAuxiliary(record) && record.topic && record.choice ? [topicKey(record.topic)] : [])];
}
function posting(entry, record) {
  const f = filterMetadata(record);
  f.tags = f.tags.filter(tag => tag.toLowerCase().startsWith('stage-'));
  return { ...entry, f };
}
function bare(entry) { const { f, ...locator } = entry; return locator; }
function summarize(previous, entries, records) {
  const s = { ...(previous || {}) };
  for (const entry of entries) {
    const record = records.get(entry.seq);
    const linked = (record.tags || []).some(t => /^me1-l-[0-9a-f]{16}$/.test(t));
    if (!linked) {
      if (s.anchor && s.anchor.id !== entry.id) s.collision = true;
      s.anchor = entry;
    }
    s.latest = entry;
    if (['rejected', 'deprecated', 'merged'].includes(record.status) ||
        (record.tags || []).some(t => /^me1-c-[0-9a-f]{16}-/.test(t))) s.veto ||= entry;
    if (record.status === 'approved' || (record.status === 'confirmed' && !s.positive)) {
      if (record.status === 'approved' || !s.positive) s.positive = entry;
    }
  }
  return s;
}
function pendingItems(fd, root, counters, budget = INDEX_BYTES) {
  const items = [];
  let ref = root.pending;
  while (ref) {
    if (items.length >= PENDING_BATCH) throw fail('Search pending batch exceeds limit');
    const node = readNode(fd, ref, root.length, counters, budget);
    if (!node.e || !Array.isArray(node.w) || !node.m) throw fail('Invalid search pending node');
    items.push(node);
    ref = node.prev;
  }
  if (items.length !== (root.pendingCount || 0)) throw fail('Invalid search pending count');
  return items.reverse();
}
function append(dir, previous, items, seq) {
  if (previous && previous.version !== VERSION) throw fail('Search index requires rebuild');
  const epoch = previous ? previous.epoch : crypto.randomBytes(16).toString('hex');
  const fd = fs.openSync(filename(dir, epoch), previous ? 'r+' : 'wx', 0o600);
  let length = previous ? previous.length : 0;
  let partial = Boolean(previous && previous.partial);
  try {
    if (!Number.isSafeInteger(length) || length < 0 || fs.fstatSync(fd).size < length) throw fail('Missing committed search bytes');
    fs.ftruncateSync(fd, length);
    function save(node) {
      const buf = Buffer.from(JSON.stringify(node));
      if (buf.length > MAX_NODE) throw fail('Search node exceeds limit');
      let done = 0;
      while (done < buf.length) done += fs.writeSync(fd, buf, done, buf.length - done, length + done);
      const ref = [length, buf.length, digest(buf)];
      length += buf.length;
      return ref;
    }
    // Path-copy a digest trie for each usage record. A single locator per key
    // suffices even for historical duplicate records.
    function putUsage(ref, key, entry, depth = 0) {
      if (depth >= MAX_DEPTH) throw fail('Usage key hash collision');
      const hash = digest(key);
      const node = ref ? readNode(fd, ref, length) : null;
      if (!node || node.u === key) return save({ u: key, e: entry });
      const children = node.c ? { ...node.c } : {};
      if (node.u !== undefined) children[digest(node.u)[depth]] = ref;
      else if (!node.c) throw fail('Invalid usage branch');
      children[hash[depth]] = putUsage(children[hash[depth]] || null, key, entry, depth + 1);
      return save({ c: children });
    }
    let usageRoot = previous ? previous.usageRoot : null;
    for (const { record, entry } of items) {
      const key = usageKey(record);
      if (key) usageRoot = putUsage(usageRoot, key, entry);
    }
    function postings(ref, incoming) {
      let tail = ref;
      let entries = [];
      if (tail) {
        const block = readNode(fd, tail, length);
        if (!Array.isArray(block.p) || block.p.length > BLOCK) throw fail('Invalid search block');
        if (block.p.length < BLOCK) { entries = block.p; tail = block.prev; }
      }
      entries = [...entries, ...incoming];
      for (let i = 0; i < entries.length; i += BLOCK) tail = save({ p: entries.slice(i, i + BLOCK), prev: tail });
      return tail;
    }
    const prepared = items.map(({ record, entry }) => {
      const t = terms(record);
      partial ||= t.partial;
      return { e: entry, w: t.words, m: { status: record.status, ...filterMetadata(record),
        topic: record.topic || '', choice: record.choice || '' } };
    });
    let pending = previous ? previous.pending : null;
    let pendingCount = previous ? previous.pendingCount : 0;
    let root = previous ? previous.root : null;
    let indexedSeq = previous ? previous.indexedSeq : 0;
    if (pendingCount + prepared.length < PENDING_BATCH) {
      for (const item of prepared) { pending = save({ ...item, prev: pending }); pendingCount++; }
      fs.fsyncSync(fd);
      return { version: VERSION, epoch, length, root, seq, partial, pending, pendingCount, indexedSeq, usageRoot };
    }
    const accumulated = previous ? pendingItems(fd, previous) : [];
    accumulated.push(...prepared);
    pending = null;
    pendingCount = 0;
    indexedSeq = seq;
    const updates = new Map();
    const records = new Map(accumulated.map(item => [item.e.seq, item.m]));
    for (const item of accumulated) {
      const entry = item.e;
      const record = item.m;
      const indexed = posting(entry, record);
      for (const key of postingKeys(item.w, record)) {
        if (!updates.has(key)) updates.set(key, []);
        updates.get(key).push(indexed);
      }
      if (isAuxiliary(record)) continue;
      const key = linkKey(record, entry);
      if (!updates.has(key)) updates.set(key, []);
      updates.get(key).push(entry);
    }
    const changes = [...updates].map(([key, entries]) => ({ key, hash: digest(key), entries }));
    function update(ref, changes, depth) {
      if (!changes.length) return ref;
      if (depth >= MAX_DEPTH) throw fail('Search key hash collision');
      const node = ref ? readNode(fd, ref, length) : null;
      if (node && node.k !== undefined && changes.every((change) => change.key === node.k)) {
        const incoming = changes[0].entries;
        return save({ k: node.k, df: node.df + incoming.length, h: chain(node.h, incoming), p: postings(node.p, incoming),
          ...(node.k.startsWith('l:') ? { s: summarize(node.s, incoming, records) } : {}) });
      }
      if (!node && changes.length === 1) {
        const c = changes[0];
        return save({ k: c.key, df: c.entries.length, h: chain('', c.entries), p: postings(null, c.entries),
          ...(c.key.startsWith('l:') ? { s: summarize(null, c.entries, records) } : {}) });
      }
      const children = node && node.c ? { ...node.c } : {};
      if (node && node.k !== undefined) children[digest(node.k)[depth]] = ref;
      const groups = new Map();
      for (const c of changes) {
        const digit = c.hash[depth];
        if (!groups.has(digit)) groups.set(digit, []);
        groups.get(digit).push(c);
      }
      for (const [digit, group] of groups) children[digit] = update(children[digit] || null, group, depth + 1);
      return save({ c: children });
    }
    root = update(root, changes, 0);
    fs.fsyncSync(fd);
    return { version: VERSION, epoch, length, root, seq, partial, pending, pendingCount, indexedSeq, usageRoot };
  } finally { fs.closeSync(fd); }
}
function lookup(dir, root, query, counters, options = {}) {
  const incomplete = { complete: false, truncated: true };
  if (!root || root.version !== VERSION) return { entries: [], coverage: { ...incomplete, reason: 'index-rebuild-required' } };
  if (!Number.isSafeInteger(root.length) || root.length < 0 || !Number.isSafeInteger(root.seq)) throw fail('Invalid search root');
  const words = [...new Set(rank.tokenize(query, true))];
  const probes = options.topics ? options.topics.map(topicKey) : keys(words.slice(0, QUERY_TERMS), 8);
  const accepts = options.accept || (() => true);
  let truncated = options.topics ? false : Boolean(root.partial) || words.length > QUERY_TERMS;
  const fd = fs.openSync(filename(dir, root.epoch), 'r');
  counters.filesRead += 1;
  const cache = new Map();
  const scores = new Map();
  const probeSet = new Set(probes);
  let pending = options.pending || null;
  let lookupBudget = LOOKUP_BYTES;
  function read(ref) {
    const key = ref.join(':');
    if (!cache.has(key)) {
      if (counters.bytesRead + ref[1] > lookupBudget) {
        throw Object.assign(new Error('Search lookup read budget reached'), { code: 'SEARCH_BUDGET' });
      }
      cache.set(key, readNode(fd, ref, root.length, counters));
    }
    return cache.get(key);
  }
  try {
    const beforePending = counters.bytesRead;
    if (!pending) pending = pendingItems(fd, root, counters, PENDING_BYTES);
    // Count pending reads in the total while preserving a bounded tree budget
    // and capacity for linked-state checks. Cached pending data costs no I/O.
    lookupBudget = Math.min(INDEX_BYTES - RELATED_RESERVE,
      LOOKUP_BYTES + counters.bytesRead - beforePending);
    const pendingMatches = new Map();
    for (const item of pending) {
      if (!Number.isSafeInteger(item.e.seq) || item.e.seq < 1 || item.e.seq > root.seq) throw fail('Invalid pending sequence');
      for (const key of postingKeys(item.w, item.m)) {
        if (!probeSet.has(key)) continue;
        if (!accepts(item.m)) continue;
        if (!pendingMatches.has(key)) pendingMatches.set(key, []);
        pendingMatches.get(key).push(item.e);
      }
    }
    const leaves = [];
    for (const key of probes) {
      const hash = digest(key);
      let ref = root.root;
      let leaf = null;
      for (let depth = 0; ref && depth < MAX_DEPTH; depth++) {
        const node = read(ref);
        if (node.k !== undefined) {
          if (node.k === key) leaf = node;
          break;
        }
        if (!node.c || typeof node.c !== 'object') throw fail('Invalid search branch');
        ref = node.c[hash[depth]] || null;
      }
      if (leaf && (!Number.isSafeInteger(leaf.df) || leaf.df < 1)) throw fail('Invalid search frequency');
      const pending = pendingMatches.get(key) || [];
      const frequency = (leaf ? leaf.df : 0) + pending.length;
      if (frequency) leaves.push({ key, leaf, pending, frequency });
    }
    // Read selective postings first so common terms cannot exhaust the budget
    // before a distinguishing conjunction is examined.
    leaves.sort((a, b) => a.frequency - b.frequency || a.key.localeCompare(b.key));
    for (const { key, leaf, pending, frequency } of leaves) {
      const weight = (key.startsWith('p:') ? 2 : 1) * (1 + Math.log((root.seq + 1) / (frequency + 1)));
      const add = (entry) => {
        if (!Number.isSafeInteger(entry.seq) || entry.seq < 1 || entry.seq > root.seq) throw fail('Invalid search posting sequence');
        const old = scores.get(entry.seq) || { entry, score: 0 };
        old.score += weight;
        scores.set(entry.seq, old);
      };
      for (const entry of pending) add(entry);
      let blockRef = leaf && leaf.p;
      let count = pending.length;
      let scanned = 0;
      while (blockRef && count < MAX_POSTINGS && scanned < MAX_POSTINGS * 4) {
        const block = read(blockRef);
        if (!Array.isArray(block.p) || block.p.length < 1 || block.p.length > BLOCK) throw fail('Invalid search block');
        for (const entry of block.p.slice().reverse()) {
          scanned++;
          if (!accepts(entry.f || {})) continue;
          if (count >= MAX_POSTINGS) { truncated = true; break; }
          count++;
          add(bare(entry));
        }
        blockRef = block.prev;
      }
      if (blockRef) truncated = true;
    }
  } catch (err) {
    if (err.code !== 'SEARCH_BUDGET') throw err;
    truncated = true;
  } finally { fs.closeSync(fd); }
  const ranked = [...scores.values()].sort((a, b) => b.score - a.score || b.entry.seq - a.entry.seq);
  if (ranked.length > MAX_POSTINGS) truncated = true;
  return { entries: ranked.slice(0, MAX_POSTINGS).map((x) => x.entry), pending,
    coverage: { complete: !truncated, truncated } };
}
function verify(dir, root, scan) {
  if (!root || root.version !== VERSION) throw fail('Search index requires rebuild');
  const fd = fs.openSync(filename(dir, root.epoch), 'r');
  let pending;
  try { pending = pendingItems(fd, root); } finally { fs.closeSync(fd); }
  const pendingBySeq = new Map(pending.map(item => [item.e.seq, item]));
  let checkedPending = 0;
  const expected = new Map();
  const expectedUsage = new Map();
  const result = scan((entry, record) => {
    const usage = usageKey(record);
    if (usage) expectedUsage.set(usage, entry);
    if (entry.seq > root.indexedSeq) {
      const item = pendingBySeq.get(entry.seq);
      const meta = { status: record.status, ...filterMetadata(record), topic: record.topic || '', choice: record.choice || '' };
      if (!item || JSON.stringify(item.e) !== JSON.stringify(entry) ||
          JSON.stringify(item.w) !== JSON.stringify(terms(record).words) ||
          JSON.stringify(item.m) !== JSON.stringify(meta)) throw fail('Search pending entry differs from journal');
      checkedPending++;
      return;
    }
    for (const key of [...postingKeys(terms(record).words, record), ...(isAuxiliary(record) ? [] : [linkKey(record, entry)])]) {
      const old = expected.get(key) || { df: 0, h: '' };
      old.df++;
      old.h = chain(old.h, [key.startsWith('l:') ? entry : posting(entry, record)]);
      if (key.startsWith('l:')) old.s = summarize(old.s, [entry], new Map([[entry.seq, record]]));
      expected.set(key, old);
    }
  });
  if (result.problems.length || result.head && result.head.seq !== root.seq) throw fail('Search journal verification failed');
  if (checkedPending !== pending.length) throw fail('Search pending entries missing');
  const treeFd = fs.openSync(filename(dir, root.epoch), 'r');
  try {
    const seenUsage = new Set();
    function visitUsage(ref, depth) {
      if (depth > MAX_DEPTH) throw fail('Usage tree depth exceeded');
      const node = readNode(treeFd, ref, root.length);
      if (node.u !== undefined) {
        if (seenUsage.has(node.u) || JSON.stringify(expectedUsage.get(node.u)) !== JSON.stringify(node.e)) {
          throw fail('Usage index differs from journal');
        }
        seenUsage.add(node.u);
      } else {
        if (!node.c || typeof node.c !== 'object') throw fail('Invalid usage branch');
        for (const child of Object.values(node.c)) visitUsage(child, depth + 1);
      }
    }
    if (root.usageRoot) visitUsage(root.usageRoot, 0);
    if (seenUsage.size !== expectedUsage.size) throw fail('Usage index is missing keys');
    const seen = new Set();
    function visit(ref, depth) {
      if (depth > MAX_DEPTH) throw fail('Search tree depth exceeded');
      const n = readNode(treeFd, ref, root.length);
      if (n.k !== undefined) {
        const e = expected.get(n.k);
        if (!e || seen.has(n.k) || e.df !== n.df || e.h !== n.h) throw fail('Search index differs from journal');
        if (n.k.startsWith('l:') && JSON.stringify(e.s) !== JSON.stringify(n.s)) throw fail('Search link summary differs from journal');
        seen.add(n.k);
        let p = n.p, actual = '', remaining = n.df;
        while (p) {
          const b = readNode(treeFd, p, root.length);
          if (!Array.isArray(b.p) || !b.p.length || b.p.length > BLOCK) throw fail('Invalid search block');
          actual = chain(actual, b.p);
          remaining -= b.p.length;
          if (remaining < 0) throw fail('Invalid search posting count');
          p = b.prev;
        }
        if (remaining !== 0 || actual !== n.h) throw fail('Invalid search postings');
      } else {
        if (!n.c || typeof n.c !== 'object') throw fail('Invalid search branch');
        for (const child of Object.values(n.c)) visit(child, depth + 1);
      }
    }
    if (root.root) visit(root.root, 0);
    if (seen.size !== expected.size) throw fail('Search index is missing keys');
  } finally { fs.closeSync(treeFd); }
}
function findUsage(dir, root, key, counters) {
  if (!root || root.version !== VERSION || !Object.hasOwn(root, 'usageRoot')) {
    throw Object.assign(new Error('Usage index requires explicit recovery'), { code: 'LEARNING_RECOVERY_REQUIRED' });
  }
  if (!/^[0-9a-f]{64}$/.test(key)) throw fail('Invalid usage key');
  const fd = fs.openSync(filename(dir, root.epoch), 'r');
  counters.filesRead++;
  try {
    let ref = root.usageRoot;
    const hash = digest(key);
    for (let depth = 0; ref && depth < MAX_DEPTH; depth++) {
      const node = readNode(fd, ref, root.length, counters);
      if (node.u !== undefined) return node.u === key ? node.e : null;
      if (!node.c || typeof node.c !== 'object') throw fail('Invalid usage branch');
      ref = node.c[hash[depth]] || null;
    }
    if (ref) throw fail('Usage tree depth exceeded');
    return null;
  } finally { fs.closeSync(fd); }
}
function openRelated(dir, root, counters, loadedPending) {
  const fd = fs.openSync(filename(dir, root.epoch), 'r');
  counters.filesRead++;
  const cache = new Map();
  let pending;
  try { pending = loadedPending || pendingItems(fd, root, counters, PENDING_BYTES); }
  catch (err) { fs.closeSync(fd); throw err; }
  const pendingGroups = new Map();
  for (const item of pending) {
    if (isAuxiliary(item.m)) continue;
    const key = linkKey(item.m, item.e);
    if (!pendingGroups.has(key)) pendingGroups.set(key, []);
    pendingGroups.get(key).push(item);
  }
  return { close() { fs.closeSync(fd); }, lookup(record) {
    const key = linkKey(record, { id: record.id });
    const hash = digest(key);
    let ref = root.root;
    let summary = null;
    for (let depth = 0; ref && depth < MAX_DEPTH; depth++) {
      const k = ref.join(':');
      if (!cache.has(k)) cache.set(k, readNode(fd, ref, root.length, counters));
      const node = cache.get(k);
      if (node.k !== undefined) {
        if (node.k === key) summary = node.s;
        break;
      }
      if (!node.c) throw fail('Invalid search branch');
      ref = node.c[hash[depth]] || null;
    }
    const incoming = pendingGroups.get(key) || [];
    if (incoming.length) summary = summarize(summary, incoming.map(i => i.e), new Map(incoming.map(i => [i.e.seq, i.m])));
    if (!summary || summary.collision || !summary.anchor) return null;
    return [...new Map([summary.anchor, summary.latest, summary.veto, summary.positive].filter(Boolean).map(e => [e.seq, e])).values()];
  } };
}
module.exports = { append, lookup, openRelated, verify, filename, MAX_POSTINGS, terms, readNode, linkKey,
  VERSION, usageKey, findUsage };
