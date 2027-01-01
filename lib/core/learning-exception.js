'use strict';

// Project exceptions are immutable records in the project learning journal.
// The searchable token provides a bounded lookup independent of lesson wording.
const schema = require('./learning-schema.js');
const TOKEN = 'maestroexception';
const GLOBAL_ID = /^GL-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MARKER = 'me1-e-';

function validId(id) { return typeof id === 'string' && GLOBAL_ID.test(id); }

function record(id) {
  if (!validId(id)) throw Object.assign(new Error('A global lesson ID is required'), { code: 'LEARNING_INVALID' });
  return schema.validateRecord({
    schema: schema.RECORD_SCHEMA, title: 'Project lesson exception', category: 'exception',
    description: 'An owner recorded a project exception for a global lesson.',
    cause: 'The global lesson requires a local exception.',
    correction: 'Withhold the selected global lesson in this project.',
    prevention: 'Check project exceptions before presenting global lessons.',
    status: 'approved', tags: [TOKEN, MARKER + id.slice(3)], technologies: [], os: [], components: [], evidence: [],
  });
}

function target(entry) {
  if (!entry || !Array.isArray(entry.tags)) return null;
  const markers = entry.tags.filter((tag) => tag.startsWith(MARKER));
  if (!markers.length) return null;
  const id = 'GL-' + markers[0].slice(MARKER.length);
  if (markers.length !== 1 || !entry.tags.includes(TOKEN) || !validId(id) ||
      entry.status !== 'approved' || entry.category !== 'exception') {
    throw Object.assign(new Error('Project exception state is invalid'), { code: 'LEARNING_INVALID' });
  }
  return id;
}

function lookup(handle) {
  const found = handle.searchCandidates(TOKEN, { limit: 128 });
  if (!found || !Array.isArray(found.records) || !found.coverage || !found.coverage.complete || found.coverage.truncated) {
    throw Object.assign(new Error('Project exception coverage is incomplete'), { code: 'LEARNING_INVALID' });
  }
  const ids = new Set();
  for (const entry of found.records) {
    const id = target(entry);
    if (id) ids.add(id);
  }
  return { ids, bytesRead: found.bytesRead, filesRead: found.filesRead };
}

module.exports = { validId, record, target, lookup };
