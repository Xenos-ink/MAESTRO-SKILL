'use strict';

// P4 — execution evidence (master mission §6.4): layout
// .maestro/evidence/<phase>/<task>/, the verify-log format, recording a file
// as evidence and bounded retrieval (`evidence show`: at most 20 lines plus
// file paths; --full at most 200 lines).
//
// Verify-log format: one line `exit <code> <command>` per executed command,
// then a final line `exit <overall>` (0 only when every command exited 0).

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { sha256, writeAtomic } = require('./fsx.js');
const paths = require('./paths.js');

const MAX_BUFFER = 256 * 1024 * 1024;
const SHOW_MAX = 20;
const FULL_MAX = 200;

// Names a recording may not take: they are the CLI-written review artifacts.
const RESERVED = new Set(['contract', 'brief', 'run', 'diff', 'verify', 'review']);
// The contract and review records `task recontract` moves aside (phase 08).
const SUPERSEDED = ['contract.json', 'brief.md', 'diff.patch', 'verify.log', 'review.md', 'report.md', 'summary.md'];

const phaseDir = (root, phase) => path.join(paths.maestroDir(root), 'evidence', phase);
const taskDir = (root, phase, task) => path.join(phaseDir(root, phase), task);
// The evidence report a delegate brief names; `task returned` accepts only it.
const reportPath = (root, phase, task) => path.join(taskDir(root, phase, task), 'report.md');

// Project-relative path with forward slashes (as printed and stored).
function rel(root, abs) {
  return path.relative(root, abs).split(path.sep).join('/');
}

// Copies src to dest (bytes) and returns {path, sha256} with a relative path.
function store(root, src, dest) {
  const bytes = fs.readFileSync(src);
  writeAtomic(dest, bytes);
  return { path: rel(root, dest), sha256: sha256(bytes) };
}

// Writes bytes/text to dest and returns {path, sha256}.
function storeContent(root, dest, content) {
  writeAtomic(dest, content);
  return { path: rel(root, dest), sha256: sha256(content) };
}

// True when the recorded file still exists with the recorded sha256.
function intact(root, record) {
  if (!record) return false;
  const abs = path.join(root, record.path);
  return fs.existsSync(abs) && sha256(fs.readFileSync(abs)) === record.sha256;
}

function formatVerifyLog(results) {
  const overall = results.every((r) => r.code === 0) ? 0 : 1;
  const lines = results.map((r) => `exit ${r.code} ${r.command}`);
  return { overall, text: `${[...lines, `exit ${overall}`].join('\n')}\n` };
}

function unwrapCommand(command) {
  const m = /^\s*`([^`]+)`\s*$/.exec(String(command || ''));
  return m ? m[1].trim() : command;
}

// Runs each command with the system shell, cwd = project root — the one
// runner of `review verify` and `phase evidence`. Returns {overall, text,
// results: [{command, code, stderrTail}]} (text in the verify-log format).
function runCommands(root, commands) {
  const results = commands.map((command) => {
    const execCommand = unwrapCommand(command);
    const res = spawnSync(execCommand, { cwd: root, shell: true, encoding: 'utf8', maxBuffer: MAX_BUFFER });
    const code = typeof res.status === 'number' ? res.status : 1;
    const output = res.error ? res.error.message : `${res.stderr || ''}${res.stdout || ''}`;
    return { command, code, stderrTail: output.trimEnd().split(/\r?\n/).slice(-10).join('\n') };
  });
  return { ...formatVerifyLog(results), results };
}

// True only when the final line of the log is exactly `exit 0`.
function verifyLogPassed(text) {
  return text.trimEnd().split(/\r?\n/).pop() === 'exit 0';
}

// Records file as evidence <name> of the task: <taskDir>/<name><ext of file>.
function record(root, task, file, name) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name) || RESERVED.has(name.toLowerCase())) {
    const err = new Error(
      `maestro evidence record: --as "${name}" must be a simple name (letters, digits, _ or -) and not one of ${[...RESERVED].join(', ')}`,
    );
    err.code = 'USAGE';
    throw err;
  }
  return store(root, file, path.join(taskDir(root, task.phase, task.id), `${name}${path.extname(file)}`));
}

// Moves the task's contract and review records that exist to
// <taskDir>/superseded/<n>/ (n = 1, 2, ...); returns that dir.
function supersede(root, phase, task) {
  const dir = taskDir(root, phase, task);
  let n = 1;
  while (fs.existsSync(path.join(dir, 'superseded', String(n)))) n++;
  const dest = path.join(dir, 'superseded', String(n));
  fs.mkdirSync(dest, { recursive: true });
  for (const name of SUPERSEDED) {
    if (fs.existsSync(path.join(dir, name))) fs.renameSync(path.join(dir, name), path.join(dest, name));
  }
  return dest;
}

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(abs));
    else if (entry.isFile()) out.push(abs);
  }
  return out.sort();
}

const fileLines = (abs) => fs.readFileSync(abs, 'utf8').trimEnd().split(/\r?\n/);

// Keeps at most max lines; the last kept line says how many were cut.
function bounded(lines, max, hint) {
  if (lines.length <= max) return lines;
  return [...lines.slice(0, max - 1), `... ${lines.length - max + 1} more line(s)${hint}`];
}

// Output lines of `evidence show`: header, file paths, then summary.md
// (default) or every file's content (--full), bounded to 20 / 200 lines.
function showLines(root, task, { full = false } = {}) {
  const dir = taskDir(root, task.phase, task.id);
  const files = listFiles(dir);
  const lines = [`task ${task.id} - phase ${task.phase} - status ${task.status} - ${rel(root, dir)}/`];
  lines.push(files.length ? 'files:' : 'files: none recorded');
  for (const abs of files) lines.push(`  ${rel(root, abs)}`);
  if (full) {
    for (const abs of files) lines.push(`--- ${rel(root, abs)}`, ...fileLines(abs));
    return bounded(lines, FULL_MAX, '');
  }
  const summary = path.join(dir, 'summary.md');
  if (fs.existsSync(summary)) lines.push('summary.md:', ...fileLines(summary));
  return bounded(lines, SHOW_MAX, '; use --full');
}

module.exports = {
  phaseDir,
  taskDir,
  reportPath,
  rel,
  store,
  storeContent,
  intact,
  formatVerifyLog,
  runCommands,
  verifyLogPassed,
  record,
  supersede,
  showLines,
};
