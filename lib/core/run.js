'use strict';

// P25 — the ONE runner for external programs of `maestro link`, `unlink` and
// `update` (npm, npx or $MAESTRO_NPX, git). Never `shell: true`:
//   * POSIX: the program is spawned directly.
//   * Windows, npm/npx: node runs npm's own bin/<npm|npx>-cli.js shipped next
//     to node.exe (no shell at all); only if that file is missing does it fall
//     back to the batch rule below with npm.cmd / npx.cmd.
//   * Windows, a .cmd/.bat program: current Node refuses to spawn batch files
//     without a shell, so it goes through an explicit `cmd.exe /d /s /c` with
//     verbatim arguments and our own quoting (the tests/bin-shim.test.js
//     pattern); an argument cmd.exe cannot carry safely is refused.
//   * Windows, anything else (git, an .exe): spawned directly.
// npm reads its config from the environment, so npm_config_prefix and
// npm_config_cache are honoured as given; update-notifier, fund and audit
// default to off.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const isWindows = process.platform === 'win32';
const TIMEOUT_MS = 300_000;
const NPM_QUIET = { npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false' };

function cmdQuote(arg) {
  if (/["%!^\r\n]/.test(arg)) throw new Error(`cannot pass ${JSON.stringify(arg)} through cmd.exe safely`);
  return /[\s&|<>()]/.test(arg) || arg === '' ? `"${arg}"` : arg;
}

// [command, args, extra spawn options] for program + args on this platform.
function plan(program, args) {
  if (!isWindows) return [program, args, {}];
  const base = path.basename(program).toLowerCase();
  if (program === base && (base === 'npm' || base === 'npx')) {
    const cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', `${base}-cli.js`);
    if (fs.existsSync(cli)) return [process.execPath, [cli, ...args], {}];
    program = `${base}.cmd`;
  }
  if (/\.(cmd|bat)$/i.test(program)) {
    const line = [program, ...args].map(cmdQuote).join(' ');
    return [process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], { windowsVerbatimArguments: true }];
  }
  return [program, args, {}];
}

// Runs program with args; returns {ok, status, stdout, stderr, detail} where
// detail is a one-line reason on failure. Never throws for a failed program.
function runProgram(program, args, { cwd, env = process.env, timeout = TIMEOUT_MS } = {}) {
  let command;
  let argv;
  let extra;
  try {
    [command, argv, extra] = plan(program, args);
  } catch (err) {
    return { ok: false, status: null, stdout: '', stderr: '', detail: err.message };
  }
  const isNpm = ['npm', 'npx'].includes(path.basename(program).toLowerCase().replace(/\.cmd$/, ''));
  const res = spawnSync(command, argv, {
    cwd,
    env: isNpm ? { ...NPM_QUIET, ...env } : env,
    encoding: 'utf8',
    input: '',
    timeout,
    ...extra,
  });
  const stdout = res.stdout || '';
  const stderr = res.stderr || '';
  if (res.error) return { ok: false, status: null, stdout, stderr, detail: `${program}: ${res.error.message}` };
  if (res.status !== 0) {
    const last = stderr.trim().split('\n').filter(Boolean).pop() || stdout.trim().split('\n').filter(Boolean).pop() || '';
    return { ok: false, status: res.status, stdout, stderr, detail: `${program} exited ${res.status}${last ? `: ${last.trim()}` : ''}` };
  }
  return { ok: true, status: 0, stdout, stderr, detail: '' };
}

module.exports = { runProgram };
