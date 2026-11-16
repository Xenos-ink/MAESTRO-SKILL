'use strict';

// P6 — capability / safety matrix. MAESTRO supports ONLY the engines vendored
// under delegates/skills/<key>-delegate (owner constraint). Read-only classes
// are copied from the implementers registry
// (delegates/skills/delegate-setup/scripts/implementers.mjs): kimi has no
// CLI-enforced read-only mode; the other four enforce it via --read-only.

const path = require('node:path');

const DELEGATES_DIR = path.join(__dirname, '..', '..', 'delegates', 'skills');

function cell(key, readOnly, readOnlyFlag) {
  return Object.freeze({
    readOnly,
    readOnlyFlag,
    relay: path.join(DELEGATES_DIR, `${key}-delegate`, 'scripts', 'relay.mjs'),
  });
}

const MATRIX = Object.freeze({
  claude: cell('claude', 'cli-enforced', '--read-only'),
  codex: cell('codex', 'cli-enforced', '--read-only'),
  kimi: cell('kimi', 'none', null),
  opencode: cell('opencode', 'cli-enforced', '--read-only'),
  zcode: cell('zcode', 'cli-enforced', '--read-only'),
});

const SUPPORTED = Object.freeze(Object.keys(MATRIX));

function isSupported(key) {
  return Object.prototype.hasOwnProperty.call(MATRIX, key);
}

// USAGE error (exit 2) carrying the UNSUPPORTED_ENGINE code word.
function assertSupported(key) {
  if (isSupported(key)) return;
  const err = new Error(
    `UNSUPPORTED_ENGINE: maestro: engine "${key}" is not supported; supported engines: ${SUPPORTED.join(', ')}`,
  );
  err.code = 'USAGE';
  throw err;
}

// { <key>: readOnlyClass } for every supported engine — a matrix property,
// never influenced by the user's choice of default CLI.
function safetyBlock() {
  return Object.fromEntries(SUPPORTED.map((key) => [key, MATRIX[key].readOnly]));
}

module.exports = { MATRIX, SUPPORTED, isSupported, assertSupported, safetyBlock };
