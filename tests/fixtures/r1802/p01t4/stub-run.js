'use strict';

// Copied by tests/acceptance/r1802-p05-install.test.js into a temp skill tree
// as lib/core/run.js (after the real file is renamed to run.real.js). It keeps
// the real runProgram for everything except npm/npx, which it routes to
// tests/fixtures/r1802/p01t4/fake-program.js so no test ever launches a real
// npm or npx.

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const real = require('./run.real.js');

const FAKE = process.env.MAESTRO_TEST_FAKE_PROGRAM;

function runProgram(program, args, opts = {}) {
  const base = path
    .basename(String(program))
    .toLowerCase()
    .replace(/\.(cmd|bat|exe)$/, '');
  if (FAKE && (base === 'npm' || base === 'npx')) {
    const env = { ...(opts.env || process.env), FAKE_PROGRAM_NAME: base };
    const res = spawnSync(process.execPath, [FAKE, ...args], {
      cwd: opts.cwd,
      env,
      encoding: 'utf8',
      input: '',
      timeout: opts.timeout,
    });
    const stdout = res.stdout || '';
    const stderr = res.stderr || '';
    if (res.error) {
      return { ok: false, status: null, stdout, stderr, detail: `${program}: ${res.error.message}` };
    }
    if (res.status !== 0) {
      const last =
        stderr.trim().split('\n').filter(Boolean).pop() ||
        stdout.trim().split('\n').filter(Boolean).pop() ||
        '';
      return {
        ok: false,
        status: res.status,
        stdout,
        stderr,
        detail: `${program} exited ${res.status}${last ? `: ${last.trim()}` : ''}`,
      };
    }
    return { ok: true, status: 0, stdout, stderr, detail: '' };
  }
  return real.runProgram(program, args, opts);
}

module.exports = { runProgram };
