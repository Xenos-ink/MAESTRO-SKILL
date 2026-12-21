'use strict';

// P10 — read-only doctor (master mission §6.7 "Doctor"). Never writes and
// never creates a directory. Per host it reports one state:
//   installed            our entries cover every event of the host and invoke this checkout's core
//   broken               the config is unparsable, or our entries are partial or point elsewhere
//   foreign-contaminated a backup exists and the foreign part of the config changed since it
//                        (so `maestro hooks restore` would refuse with FOREIGN_DRIFT)
//   disabled             our entries exist, but a host-wide switch disables hooks
//   backup-pending       no entries of ours, but an original backup waits for `maestro hooks restore`
//   not-installed        none of the above
// plus the vendored delegate-skills status from scripts/verify-delegates.js.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const installer = require('./install.js');

function inspect(root, host) {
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
  if (hasBackup && record && !installer.foreignMatches(host, text, config, record)) {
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
    const disabled = disabledReason(root, host, text);
    if (disabled) return { ...fact, state: 'disabled', detail: disabled };
    const mismatched = installer.matcherMismatches(host, text, config);
    if (mismatched.length) {
      return { ...fact, state: 'broken', detail: `matcher differs from the installed one: ${mismatched.join(', ')}` };
    }
    if (host === 'codex') return { ...fact, state: 'installed', detail: 'configuration present, runtime trust not verified' };
    return { ...fact, state: 'installed' };
  }
  if (hasBackup) return { ...fact, state: 'backup-pending', detail: 'run "maestro hooks restore --host ' + host + '"' };
  return fact;
}

function parseObject(text) {
  try {
    const doc = JSON.parse(text);
    return doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : null;
  } catch {
    return null;
  }
}

function disabledReason(root, host, text) {
  if (host === 'claude-code') {
    const doc = parseObject(text);
    if (doc && doc.disableAllHooks === true) return 'disableAllHooks is true in .claude/settings.json';
    const local = path.join(root, '.claude', 'settings.local.json');
    const buf = installer.readBuffer(local);
    const localDoc = buf ? parseObject(buf.toString('utf8')) : null;
    if (localDoc && localDoc.disableAllHooks === true) return 'disableAllHooks is true in .claude/settings.local.json';
  }
  if (host === 'zcode') {
    const doc = parseObject(text);
    if (doc && doc.hooks && doc.hooks.enabled === false) return 'hooks.enabled is false in .zcode/config.json';
  }
  return null;
}

function vendored() {
  const script = path.join(__dirname, '..', 'scripts', 'verify-delegates.js');
  const res = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  const output = `${res.stdout || ''}${res.stderr || ''}`.trim().split('\n')[0] || (res.error ? res.error.message : '');
  return { ok: res.status === 0, summary: output };
}

function report(root) {
  const delegates = vendored();
  return installer.HOSTS.map((host) => ({ ...inspect(root, host), delegates }));
}

module.exports = { inspect, report, vendored };
