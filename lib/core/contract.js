'use strict';

// P4 — the 9-field delegation contract validator (master mission §6.5, §6.6,
// §6.10). A contract is a JSON document with exactly the nine keys below plus
// the optional metadata keys "implementer", "domain" and "verification_shell".
// Every violation is a CONTRACT_INVALID gate refusal whose single-line reason names the key.

const fs = require('node:fs');

const { gateError } = require('./history.js');

const FIELDS = [
  'task_id',
  'objective',
  'context',
  'scope',
  'constraints',
  'assumptions',
  'verification',
  'expected_output',
  'completion_criteria',
];
const ARRAY_FIELDS = ['scope', 'verification', 'completion_criteria'];
const METADATA = ['implementer', 'domain', 'verification_shell'];
const VERIFICATION_SHELLS = ['default', 'pwsh'];
const TIERS = ['light', 'specialized', 'heavy'];

// Heuristic for "a runnable command": the item contains a `backticked`
// command, or its first word is a known program runner or a path.
const RUNNERS = new Set([
  'node', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno', 'git', 'maestro',
  'python', 'python3', 'py', 'pytest', 'pip', 'uv', 'go', 'cargo', 'rustc',
  'make', 'cmake', 'bash', 'sh', 'zsh', 'pwsh', 'powershell', 'cmd',
  'dotnet', 'mvn', 'gradle', 'gradlew', 'flutter', 'dart', 'java', 'ruby', 'bundle', 'rake', 'php',
  'composer', 'jest', 'vitest', 'tsc', 'eslint', 'docker',
]);

// The "<...>" placeholders of templates/GOAL.md, in the order the template
// carries them (keep this list in sync with that file). Only these exact
// strings are refused: real goal text may hold angle brackets ("Array<string>",
// "a < b", "<https://example.com>", "<user@example.com>").
const TEMPLATE_PLACEHOLDERS = [
  '<one line: the request as the user stated it>',
  "<The user's request, verbatim or as close as the source allows.>",
  '<what the user asked for in words.>',
  '<what they actually need; the outcome behind the words.>',
  '<questions that change the work, asked in conversation.>',
  '<questions that change a decision, recorded with options.>',
  '<small calls taken alone, stated here.>',
  "<What is true when the mission is done, from the user's point of view.>",
  '<The problem this mission removes.>',
  '<The current state of the code and situation, including what is unknown.>',
  '<limits: runtime, dependencies, platform, time.>',
  '<paths or behaviours outside the mission.>',
  '<runnable command>',
  '<what its success proves>',
  '<acceptance test>',
  '<the behaviour it pins>',
  '<an owner check that no command can make>',
];

// The template placeholders a text still carries, in template order.
function templatePlaceholders(text) {
  return TEMPLATE_PLACEHOLDERS.filter((placeholder) => text.includes(placeholder));
}

function isRunnable(text) {
  if (typeof text !== 'string' || text.trim() === '') return false;
  const spans = text.match(/`[^`]+`/g) || [];
  // A backticked span that carries a template placeholder ("<runnable
  // command>") is a placeholder, not a command: it never counts as runnable.
  if (spans.some((span) => templatePlaceholders(span.slice(1, -1).trim()).length === 0)) return true;
  const first = text.trim().split(/\s+/)[0];
  return RUNNERS.has(first.toLowerCase().replace(/\.(exe|cmd)$/, '')) || /[\\/]/.test(first);
}

const nonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';

// "none — <reason>" (or "none: <reason>", "none - <reason>") is allowed; a bare
// "none" states no reason and is refused.
function assumptionsProblem(value) {
  if (!nonEmptyString(value)) return 'is empty; state assumptions explicitly or write "none — <reason>"';
  const m = /^none\b\s*[—–:-]*\s*(.*)$/is.exec(value.trim());
  if (m && m[1].trim() === '') return 'is "none" without a reason; write "none — <reason>"';
  return null;
}

// List of violations (strings, each naming its key); [] when valid.
function problems(doc, tier) {
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return ['the contract is not a JSON object'];
  const out = [];
  FIELDS.forEach((key, i) => {
    const label = `field ${i + 1} "${key}"`;
    const value = doc[key];
    if (value === undefined || value === null) {
      out.push(`${label} is missing`);
    } else if (ARRAY_FIELDS.includes(key)) {
      if (!Array.isArray(value) || value.some((item) => !nonEmptyString(item))) {
        out.push(`${label} must be an array of non-empty strings`);
      }
    } else if (!nonEmptyString(value)) {
      out.push(`${label} is empty`);
    }
  });
  for (const key of Object.keys(doc)) {
    if (!FIELDS.includes(key) && !METADATA.includes(key)) out.push(`unknown key "${key}" (tier and mode are dispatch metadata)`);
  }
  if (doc.implementer !== undefined && !nonEmptyString(doc.implementer)) out.push('metadata "implementer" is empty');
  if (doc.domain !== undefined) {
    const validDomain = nonEmptyString(doc.domain) ||
      (Array.isArray(doc.domain) && doc.domain.length > 0 && doc.domain.every(nonEmptyString));
    if (!validDomain) out.push('metadata "domain" must be a non-empty string or a non-empty array of non-empty strings');
  }
  if (doc.verification_shell !== undefined && !VERIFICATION_SHELLS.includes(doc.verification_shell)) {
    out.push('metadata "verification_shell" must be "default" or "pwsh"');
  }
  if (out.length) return out;

  const assumption = assumptionsProblem(doc.assumptions);
  if (assumption) out.push(`field 6 "assumptions" ${assumption}`);
  const hasRunnableVerification = doc.verification_shell === 'pwsh'
    ? doc.verification.length > 0
    : doc.verification.some(isRunnable);
  if (!hasRunnableVerification) out.push('field 7 "verification" lists no runnable command');
  if (!doc.completion_criteria.some(isRunnable)) out.push('field 9 "completion_criteria" contains no runnable command');
  if (tier === 'light' && doc.scope.length > 0) {
    out.push(`field 4 "scope" lists files to write (${doc.scope.join(', ')}); the light tier is read and analysis only`);
  }
  return out;
}

// Throws CONTRACT_INVALID unless doc is a valid contract for tier (tier may be
// undefined: field rules only). Returns doc.
function validate(doc, tier) {
  const found = problems(doc, tier);
  if (found.length) throw gateError('CONTRACT_INVALID', found.join('; '));
  return doc;
}

// True when `command` quotes an argument with single quotes outside any
// double-quoted part ('a b' at the start of a word). MAESTRO runs
// verification commands with the system shell, which on Windows is cmd.exe:
// cmd passes such quotes through literally, so a command written for bash
// (git diff --name-only -- 'src/*.js') fails there every time. A command run
// by PowerShell (powershell / pwsh first) parses its own quotes and is skipped.
function cmdSingleQuoted(command) {
  const text = String(command).trim().replace(/^`([^`]+)`$/, '$1');
  const first = (text.split(/\s+/)[0] || '').toLowerCase().replace(/\.exe$/, '');
  if (first === 'powershell' || first === 'pwsh') return false;
  const outsideDouble = text.replace(/"[^"]*"/g, '""');
  return /(?:^|[\s=(])'[^']*'/.test(outsideDouble);
}

// CONTRACT_INVALID when a verification command would fail on this platform's
// shell for its quoting alone (Windows: single quotes, see cmdSingleQuoted).
// Applied when a contract is registered (task add, task recontract), so the
// mistake shows before any work is done.
function assertShellPortable(doc, platform = process.platform) {
  if (platform !== 'win32' || (doc && doc.verification_shell === 'pwsh')) return doc;
  const bad = (doc.verification || []).filter(cmdSingleQuoted);
  if (bad.length) {
    throw gateError(
      'CONTRACT_INVALID',
      `field 7 "verification": ${bad.map((c) => JSON.stringify(c)).join(', ')} quote${bad.length > 1 ? '' : 's'} with single quotes, which cmd.exe (the shell maestro runs verification commands with on Windows) does not understand, so the check would fail every time; use double quotes`,
    );
  }
  return doc;
}

// Reads and parses a contract file; unparseable JSON is CONTRACT_INVALID.
function readContract(file) {
  const text = fs.readFileSync(file, 'utf8');
  try {
    return JSON.parse(text);
  } catch (err) {
    throw gateError('CONTRACT_INVALID', `${file} is not valid JSON (${err.message})`);
  }
}

module.exports = { FIELDS, TIERS, TEMPLATE_PLACEHOLDERS, templatePlaceholders, isRunnable, problems, validate, readContract, cmdSingleQuoted, assertShellPortable };
