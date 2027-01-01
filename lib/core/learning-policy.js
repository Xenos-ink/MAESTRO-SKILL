'use strict';

// Setup constraints are prose. Structured accepted ADR titles supply decisions.
const fs = require('node:fs');
const path = require('node:path');
const { TextDecoder } = require('node:util');
const paths = require('./paths.js');

const MAX_MANIFEST = 65536;
const MAX_CONSTRAINTS = 64;
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const string = (v, max) => typeof v === 'string' && v.trim().length > 0 &&
  v.length <= max && Buffer.byteLength(v, 'utf8') <= max;
const list = (v) => v === undefined || (Array.isArray(v) && v.length <= 32 && v.every((s) => string(s, 256)));

// Match the setup verifier's path semantics without compiling user globs as
// regular expressions. The dynamic program has bounded pattern and path sizes.
function normalize(value) {
  const p = path.posix.normalize(value.replace(/\\/g, '/').trim());
  return p === '.' ? '' : p.replace(/\/+$/, '');
}
function safeFile(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim().replace(/\\/g, '/');
  const unsafe = (p) => /^(?:[a-z]:|\/)|(?:^|\/)\.\.(?:\/|$)/i.test(p);
  if (unsafe(raw)) return '';
  const normalized = normalize(raw);
  return unsafe(normalized) ? '' : normalized;
}
function glob(pattern, value) {
  let row = new Uint8Array(value.length + 1);
  row[0] = 1;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    const next = new Uint8Array(value.length + 1);
    if (ch === '*') {
      const recursive = pattern[i + 1] === '*';
      if (recursive) { i++; if (pattern[i + 1] === '/') i++; }
      next[0] = row[0];
      for (let j = 1; j <= value.length; j++) {
        next[j] = row[j] || (next[j - 1] && (recursive || value[j - 1] !== '/')) ? 1 : 0;
      }
    } else {
      for (let j = 1; j <= value.length; j++) {
        next[j] = row[j - 1] && (ch === '?' ? value[j - 1] !== '/' : ch === value[j - 1]) ? 1 : 0;
      }
    }
    row = next;
  }
  return !!row[value.length];
}
function matches(pattern, file, budget) {
  const p = normalize(pattern);
  if (!p) return false;
  if (!/[*?]/.test(p)) return p === file || file.startsWith(p + '/') || p.startsWith(file + '/');
  budget.remaining -= p.length * (file.length + 1);
  if (budget.remaining < 0) throw new Error('Policy scope budget exceeded');
  return glob(p, file);
}

// A missing setup directory means no configured setup. A missing manifest
// inside an existing setup leaves policy unknown, as do unreadable manifests.
function readPolicy(root) {
  const file = paths.setupManifestPath(root);
  let fd;
  let bytesRead = 0;
  let filesRead = 0;
  const unknown = () => ({ known: false, constraints: [], decisions: [], bytesRead, filesRead });
  try {
    if (paths.unsafePath(root, file, 'file')) return unknown();
    let st;
    try { st = fs.lstatSync(file); } catch (err) {
      if (err.code === 'ENOENT') {
        const dir = paths.setupDir(root);
        if (paths.unsafePath(root, dir, 'directory')) return unknown();
          try { fs.lstatSync(dir); return unknown(); } catch (dirErr) {
          if (dirErr.code === 'ENOENT') return { known: true, constraints: [], decisions: [], bytesRead, filesRead };
          return unknown();
        }
      }
      return unknown();
    }
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_MANIFEST) return unknown();
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(MAX_MANIFEST + 1);
    bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    filesRead = 1;
    if (bytesRead > MAX_MANIFEST || bytesRead !== st.size) return unknown();
    const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, bytesRead)));
    if (!object(manifest) || !Array.isArray(manifest.constraints) || manifest.constraints.length > MAX_CONSTRAINTS) return unknown();
    const seen = new Set();
    for (const c of manifest.constraints) {
      if (!object(c) || !string(c.id, 64) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(c.id) ||
          seen.has(c.id) || !string(c.rule, 4096) || typeof c.blocking !== 'boolean' ||
          !list(c.scope) || !list(c.domains) || (c.scope || []).some((s) => !safeFile(s))) return unknown();
      seen.add(c.id);
    }
    const decisions = [];
    if (manifest.adrs !== undefined) {
      if (!Array.isArray(manifest.adrs) || manifest.adrs.length > 256) return unknown();
      const ids = new Set();
      for (const adr of manifest.adrs) {
        if (!object(adr) || typeof adr.id !== 'string' || !/^ADR-\d{3,6}$/.test(adr.id) ||
            ids.has(adr.id) || !string(adr.title, 512) || !['accepted', 'proposed'].includes(adr.status)) return unknown();
        ids.add(adr.id);
        if (adr.status !== 'accepted') continue;
        // Match the whole title. Free-form ADR prose carries no machine-readable choice.
        const match = /^\s*((?:\.?[A-Za-z0-9])[A-Za-z0-9._#+-]{0,127})\s*=\s*((?:\.?[A-Za-z0-9])[A-Za-z0-9._#+-]{0,127})\s*$/.exec(adr.title);
        if (match) decisions.push({ id: adr.id, topic: match[1].toLowerCase(), choice: match[2].toLowerCase() });
      }
    }
    return { known: true, constraints: manifest.constraints, decisions, bytesRead, filesRead };
  } catch { return unknown(); } finally { if (fd !== undefined) fs.closeSync(fd); }
}

// Setup uses OR between path scope and task domain. Search has no task-domain
// parameter, so a domain cannot be ruled out using query prose or stage names.
// Missing or unsafe file hints likewise leave a scoped constraint unresolved.
function evaluate(policy, files) {
  if (!policy.known) return { blocked: true, notices: [{ topic: 'project-policy', ids: [], controlling: null,
    message: 'Project policy is unavailable or incomplete; advice was withheld.' }] };
  const normalized = (files || []).map(safeFile);
  const notices = [];
  let blocked = false;
  const budget = { remaining: 2000000 };
  for (const c of policy.constraints) {
    const scopes = c.scope || [];
    const domains = c.domains || [];
    let scopeMatch;
    try { scopeMatch = scopes.some((p) => normalized.some((f) => f && matches(p, f, budget))); }
    catch { return evaluate({ known: false }, files); }
    const scopeUnknown = scopes.length > 0 && (!normalized.length || normalized.some((f) => !f));
    const global = !scopes.length && !domains.length;
    if (!global && !scopeMatch && !scopeUnknown && !domains.length) continue;
    if (c.blocking) blocked = true;
    notices.push({ topic: 'project-policy', ids: [c.id], controlling: null,
      message: c.blocking ? 'Project constraint may apply; unresolved advice was withheld.' :
        'Project advisory constraint may apply.' });
  }
  return { blocked, notices };
}

module.exports = { readPolicy, evaluate };
