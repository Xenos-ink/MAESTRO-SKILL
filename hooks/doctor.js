'use strict';

// P10 — read-only doctor (master mission §6.7 "Doctor"). Never writes and
// never creates a directory. Per host it reports one state:
//   installed            our entries cover every event of the host and invoke this checkout's core
//   broken               the config is unparsable, or our entries are partial or point elsewhere
//   foreign-contaminated a backup exists and the foreign part of the config changed since it
//                        (so `maestro hooks restore` would refuse with FOREIGN_DRIFT)
//   backup-pending       no entries of ours, but an original backup waits for `maestro hooks restore`
//   not-installed        none of the above
// plus the vendored delegate-skills status from scripts/verify-delegates.js.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const installer = require('./install.js');

function codexRuntime(root, entries) {
  const script = path.join(__dirname, 'adapters', 'codex', 'probe.js');
  const res = spawnSync(process.execPath, [script, root], {
    input: JSON.stringify(entries), encoding: 'utf8', windowsHide: true, timeout: 9000, maxBuffer: 4096,
  });
  const state = res.status === 0 ? res.stdout.trim() : 'unknown';
  const messages = {
    trusted: 'trusted and enabled in Codex (execution not tested)',
    untrusted: 'UNTRUSTED: Codex skips unapproved hooks. Review them in /hooks',
    disabled: 'DISABLED: check /hooks and features.hooks',
    'not-loaded': 'NOT LOADED: check project trust, features.hooks and /hooks',
    unknown: 'UNKNOWN: cannot verify runtime trust. Check /hooks in Codex',
  };
  const runtime = Object.hasOwn(messages, state) ? state : 'unknown';
  return { runtime, detail: messages[runtime] };
}

function inspect(root, host, { runtime = false } = {}) {
  const target = installer.targetFile(root, host);
  const config = installer.rel(root, target);
  const buf = installer.readBuffer(target);
  const text = buf ? buf.toString('utf8') : '';
  const record = installer.readRecord(root, host);
  const hasBackup = fs.existsSync(installer.backupFile(root, host));
  const fact = { host, state: 'not-installed', config, exists: Boolean(buf), backup: hasBackup, advisory: Boolean(record && record.advisory) };

  let ours;
  try {
    ours = installer.ourEntries(host, text, config);
  } catch (err) {
    return { ...fact, state: 'broken', detail: err.message };
  }
  if (hasBackup && record && installer.foreignFingerprint(host, text, config) !== record.foreign_sha256) {
    return { ...fact, state: 'foreign-contaminated', detail: 'the config changed by another hand since the backup' };
  }
  if (ours.length > 0) {
    const covered = new Set(ours.map((e) => e.event));
    const missing = installer.expectedEvents(host).filter((e) => !covered.has(e));
    const stale = ours.some((e) => !e.command.replace(/\\/g, '/').includes(installer.CORE));
    if (missing.length || stale || !fs.existsSync(installer.CORE)) {
      const detail = missing.length ? `missing events: ${missing.join(', ')}` : `entries do not invoke ${installer.CORE}`;
      return { ...fact, state: 'broken', detail };
    }
    if (host === 'codex') {
      const trust = runtime ? codexRuntime(root, ours) : { runtime: 'unknown', detail: 'runtime trust not verified' };
      return { ...fact, state: 'installed', ...trust };
    }
    return { ...fact, state: 'installed' };
  }
  if (hasBackup) return { ...fact, state: 'backup-pending', detail: 'run "maestro hooks restore --host ' + host + '"' };
  return fact;
}

function vendored() {
  const script = path.join(__dirname, '..', 'scripts', 'verify-delegates.js');
  const res = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  const output = `${res.stdout || ''}${res.stderr || ''}`.trim().split('\n')[0] || (res.error ? res.error.message : '');
  return { ok: res.status === 0, summary: output };
}

function report(root) {
  const delegates = vendored();
  return installer.HOSTS.map((host) => ({ ...inspect(root, host, { runtime: true }), delegates }));
}

module.exports = { inspect, report, vendored };
