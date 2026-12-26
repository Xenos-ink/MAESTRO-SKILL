'use strict';

// P6 — capability / safety matrix. MAESTRO supports ONLY the engines vendored
// under delegates/skills/<key>-delegate (owner constraint). Read-only classes
// are copied from the implementers registry
// (delegates/skills/delegate-setup/scripts/implementers.mjs): kimi has no
// CLI-enforced read-only mode; the other four enforce it via --read-only.

const path = require('node:path');

const { usageError } = require('../core/history.js');

const DELEGATES_DIR = path.join(__dirname, '..', '..', 'delegates', 'skills');

// Matches opencode-delegate/scripts/relay.mjs MODEL_TOKEN / SAFE_TOKEN.
const MODEL_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:@~/#-]*$/;
const VARIANT_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;

// The default_cli value that selects no delegation engine, and the command
// that completes the one-time wizard without a terminal.
const NONE = 'none';
const HEADLESS_COMMAND = 'maestro config wizard --json';

function cell(key, readOnly, readOnlyFlag, opts = {}) {
  return Object.freeze({
    readOnly,
    readOnlyFlag,
    requiresModel: Boolean(opts.requiresModel),
    supportsModel: opts.supportsModel !== false,
    supportsVariant: Boolean(opts.supportsVariant),
    relay: path.join(DELEGATES_DIR, `${key}-delegate`, 'scripts', 'relay.mjs'),
  });
}

const MATRIX = Object.freeze({
  claude: cell('claude', 'cli-enforced', '--read-only'),
  codex: cell('codex', 'cli-enforced', '--read-only'),
  kimi: cell('kimi', 'none', null),
  opencode: cell('opencode', 'cli-enforced', '--read-only', { requiresModel: true, supportsVariant: true }),
  zcode: cell('zcode', 'cli-enforced', '--read-only', { supportsModel: false }),
});

const SUPPORTED = Object.freeze(Object.keys(MATRIX));

function isSupported(key) {
  return Object.prototype.hasOwnProperty.call(MATRIX, key);
}

// USAGE error (exit 2) carrying the UNSUPPORTED_ENGINE code word.
function assertSupported(key) {
  if (isSupported(key)) return;
  throw usageError(
    `UNSUPPORTED_ENGINE: maestro: engine "${key}" is not supported; supported engines: ${SUPPORTED.join(', ')}`,
  );
}

// Parse "provider/model" or "provider/model#variant" plus optional --variant.
// "#variant" is accepted only for an engine with variants (opencode); for any
// other engine it would be dropped silently, so it is refused.
function parseModelSpec(rawModel, rawVariant, supportsVariant = true) {
  const modelInput = typeof rawModel === 'string' ? rawModel.trim() : '';
  const variantInput = typeof rawVariant === 'string' ? rawVariant.trim() : '';
  if (!modelInput) throw usageError('maestro: --model must be a non-empty model identifier');
  if (!MODEL_TOKEN.test(modelInput)) {
    throw usageError('maestro: --model contains unsupported characters (allowed: letters, digits, . _ : @ ~ / # -)');
  }
  if (rawVariant !== undefined && !variantInput) {
    throw usageError('maestro: --variant must be a non-empty identifier');
  }
  if (variantInput && !VARIANT_TOKEN.test(variantInput)) {
    throw usageError('maestro: --variant contains unsupported characters (allowed: letters, digits, . _ : / -)');
  }
  const hashAt = modelInput.indexOf('#');
  if (hashAt !== -1) {
    if (!supportsVariant) throw usageError(`maestro: --model "${modelInput}" has a #variant, which this engine does not support`);
    if (variantInput) {
      throw usageError('maestro: --model already carries #variant; pass either provider/model#variant or --model with --variant, not both');
    }
    const base = modelInput.slice(0, hashAt);
    const suffix = modelInput.slice(hashAt + 1);
    if (!base || !suffix || !VARIANT_TOKEN.test(suffix)) {
      throw usageError(`maestro: invalid model#variant specification "${modelInput}"`);
    }
    return { model: base, variant: suffix };
  }
  return { model: modelInput, variant: variantInput || null };
}

// { <key>: readOnlyClass } for every supported engine — a matrix property,
// never influenced by the user's choice of default CLI.
function safetyBlock() {
  return Object.fromEntries(SUPPORTED.map((key) => [key, MATRIX[key].readOnly]));
}

module.exports = { MATRIX, SUPPORTED, NONE, HEADLESS_COMMAND, isSupported, assertSupported, parseModelSpec, safetyBlock };
