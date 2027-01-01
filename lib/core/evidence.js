'use strict';

// P4 — execution evidence (master mission §6.4): layout
// .maestro/evidence/<phase>/<task>/, the verify-log format, recording a file
// as evidence and bounded retrieval (`evidence show`: at most 20 lines plus
// file paths; --full at most 200 lines).
//
// Verify-log format: one line `exit <code> <command>` per executed command
// (followed by bounded `stdout:`/`stderr:` sections when non-empty), then a
// final line `exit <overall>` (0 only when every command exited 0).

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');

const { sha256, writeAtomic } = require('./fsx.js');
const paths = require('./paths.js');

const MAX_BUFFER = 256 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const TRUNCATION_MARKER = `\n... [truncated; output exceeded ${MAX_OUTPUT_BYTES} bytes]`;
const SHOW_MAX = 20;
const FULL_MAX = 200;

// Names a recording may not take: they are the CLI-written review artifacts.
const RESERVED = new Set(['contract', 'brief', 'run', 'diff', 'verify', 'review']);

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

function truncateUtf8(str, maxBytes) {
  const buf = Buffer.from(str, 'utf8');
  if (buf.length <= maxBytes) return { text: str, truncated: false };
  // Walk back at most 3 bytes to avoid splitting a multi-byte UTF-8 character.
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return { text: buf.subarray(0, end).toString('utf8'), truncated: true };
}

// Bounds a command's combined stdout + stderr to maxBytes while preserving
// the smaller stream intact when only one stream overflows.
function capStreamPair(rawStdout, rawStderr, maxBytes = MAX_OUTPUT_BYTES) {
  const stdout = rawStdout ? String(rawStdout) : '';
  const stderr = rawStderr ? String(rawStderr) : '';
  const outBytes = Buffer.byteLength(stdout, 'utf8');
  const errBytes = Buffer.byteLength(stderr, 'utf8');
  if (outBytes + errBytes <= maxBytes) {
    return { stdout, stderr, truncated: false };
  }
  const half = Math.floor(maxBytes / 2);
  let outBudget;
  let errBudget;
  if (outBytes <= half) {
    outBudget = outBytes;
    errBudget = maxBytes - outBytes;
  } else if (errBytes <= half) {
    errBudget = errBytes;
    outBudget = maxBytes - errBytes;
  } else {
    outBudget = half;
    errBudget = maxBytes - half;
  }
  const out = truncateUtf8(stdout, outBudget);
  const err = truncateUtf8(stderr, errBudget);
  return {
    stdout: out.truncated ? `${out.text}${TRUNCATION_MARKER}` : out.text,
    stderr: err.truncated ? `${err.text}${TRUNCATION_MARKER}` : err.text,
    truncated: out.truncated || err.truncated,
  };
}

function formatVerifyLog(results) {
  const overall = results.every((r) => r.code === 0) ? 0 : 1;
  const lines = [];
  for (const r of results) {
    lines.push(`exit ${r.code} ${r.command}`);
    const capped = typeof r.truncated === 'boolean'
      ? { stdout: r.stdout || '', stderr: r.stderr || '' }
      : capStreamPair(r.stdout, r.stderr);
    if (capped.stdout !== '') {
      lines.push('stdout:');
      lines.push(capped.stdout.replace(/\r?\n$/, ''));
    }
    if (capped.stderr !== '') {
      lines.push('stderr:');
      lines.push(capped.stderr.replace(/\r?\n$/, ''));
    }
  }
  lines.push(`exit ${overall}`);
  return { overall, text: `${lines.join('\n')}\n` };
}

function unwrapCommand(command) {
  const m = /^\s*`([^`]+)`\s*$/.exec(String(command || ''));
  return m ? m[1].trim() : command;
}

// Runs each command with the system shell, cwd = project root — the one
// runner of `review verify` and `phase evidence`. Returns {overall, text,
// results: [{command, code, stderrTail}]} (text in the verify-log format).
function runCommands(root, commands, opts = {}) {
  const shell = opts && opts.shell;
  let pwshBin = 'pwsh';
  const results = commands.map((command) => {
    const execCommand = unwrapCommand(command);
    const spawnOpts = { cwd: root, encoding: 'utf8', maxBuffer: MAX_BUFFER, env: opts.env || process.env };
    let res;
    if (shell === 'pwsh') {
      const args = ['-NoProfile', '-NonInteractive', '-Command', execCommand];
      res = spawnSync(pwshBin, args, { ...spawnOpts, shell: false });
      if (process.platform === 'win32' && pwshBin === 'pwsh' && res.error && res.error.code === 'ENOENT') {
        pwshBin = 'powershell.exe';
        res = spawnSync(pwshBin, args, { ...spawnOpts, shell: false });
      }
    } else {
      res = spawnSync(execCommand, { ...spawnOpts, shell: true });
    }
    const code = typeof res.status === 'number' ? res.status : 1;
    const rawStdout = res.stdout || '';
    const rawStderr = res.error
      ? `${res.stderr || ''}${res.stderr ? '\n' : ''}${res.error.message}`
      : (res.stderr || '');
    const capped = capStreamPair(rawStdout, rawStderr);
    const output = res.error ? res.error.message : `${res.stderr || ''}${res.stdout || ''}`;
    return {
      command,
      code,
      stdout: capped.stdout,
      stderr: capped.stderr,
      truncated: capped.truncated,
      stderrTail: output.trimEnd().split(/\r?\n/).slice(-10).join('\n'),
    };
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

// Hash raw file bytes without relying on Git rendering or its environment.
function invalid(message) { return new Error(message); }

function rawSnapshot(root, scope) {
  if (!Array.isArray(scope) || scope.length > 256) throw invalid('a bounded correction scope is required');
  const entries = new Map();
  let total = 0;
  function visit(rel) {
    if (typeof rel !== 'string' || !rel || path.isAbsolute(rel) || path.win32.isAbsolute(rel) ||
        rel.split(/[\\/]/).some((part) => !part || part === '.' || part === '..' || ['.git', '.maestro'].includes(part.toLowerCase()))) {
      throw invalid('the correction scope must contain safe project-relative paths');
    }
    const abs = path.resolve(root, rel);
    let stat;
    try { stat = fs.lstatSync(abs); } catch (err) {
      if (err.code !== 'ENOENT') throw invalid('the correction scope cannot be read');
      if (paths.unsafePath(root, abs, 'file')) throw invalid('the correction scope cannot be read safely');
      entries.set(rel, null);
      return;
    }
    if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()) ||
        (stat.isFile() && stat.nlink !== 1) || paths.unsafePath(root, abs, stat.isDirectory() ? 'dir' : 'file')) {
      throw invalid('the correction scope contains an unsafe path');
    }
    if (stat.isDirectory()) {
      entries.set(rel + '/', true);
      for (const name of fs.readdirSync(abs).sort()) visit(rel + '/' + name);
    } else {
      total += stat.size;
      if (total > 64 * 1024 * 1024) throw invalid('the correction scope exceeds the snapshot limit');
      const fd = fs.openSync(abs, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      let bytes;
      try {
        const opened = fs.fstatSync(fd);
        if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== stat.dev || opened.ino !== stat.ino ||
            opened.size !== stat.size) throw invalid('the correction changed during inspection');
        bytes = Buffer.alloc(stat.size);
        let offset = 0;
        while (offset < bytes.length) {
          const read = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
          if (!read) break;
          offset += read;
        }
        const end = fs.fstatSync(fd);
        const leaf = fs.lstatSync(abs);
        if (offset !== bytes.length || end.size !== stat.size || end.mtimeMs !== opened.mtimeMs ||
            end.ctimeMs !== opened.ctimeMs || leaf.isSymbolicLink() || leaf.dev !== opened.dev ||
            leaf.ino !== opened.ino || leaf.nlink !== 1) throw invalid('the correction changed during inspection');
      } finally {
        fs.closeSync(fd);
      }
      entries.set(rel, crypto.createHash('sha256').update(bytes).digest('hex'));
    }
    if (entries.size > 10000) throw invalid('the correction scope exceeds the snapshot limit');
  }
  for (const entry of scope) {
    if (typeof entry !== 'string') throw invalid('invalid correction scope');
    visit(entry.replace(/\\/g, '/').replace(/\/+$/, ''));
  }
  return [...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

function digest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function correctionSnapshot(root, scope) {
  return digest(rawSnapshot(root, scope));
}

module.exports = {
  rawSnapshot,
  digest,
  correctionSnapshot,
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
  showLines,
};
