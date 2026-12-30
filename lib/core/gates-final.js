'use strict';

// P12 — final gates of the §6.3 lifecycle, picked up by state.loadGates():
//   final_audit -> reporting   an independent final audit is recorded in this
//                              final_audit stay (AUDIT_MISSING) with 0 open
//                              critical findings (AUDIT_OPEN_CRITICAL) and a
//                              clean audit (AUDIT_NOT_CLEAN, round 3 R5)
//   reporting   -> archived    .maestro/project/FINAL-REPORT.md exists and is
//                              non-empty (REPORT_MISSING) and a clean audit
//                              (AUDIT_NOT_CLEAN, R5)
// plus recordFinalAudit(), the core of `maestro audit final` (refused
// AUDIT_NOT_CLEAN when the audit is not clean, R5): the report is
// copied verbatim to .maestro/project/FINAL-AUDIT.md, a FINAL_AUDIT_RECORDED
// event is appended to the history chain and state.json gains
// final_audit {reviewer, open_critical, sha256, path, seq}.

const fs = require('node:fs');
const path = require('node:path');

const auditLog = require('./audit.js');
const evidence = require('./evidence.js');
const guardPause = require('./guard-pause.js');
const history = require('./history.js');
const { withLock } = require('./lock.js');
const paths = require('./paths.js');
const phases = require('./phases.js');
const state = require('./state.js');

const { gateError } = history;

const finalAuditPath = (root) => path.join(paths.projectDir(root), 'FINAL-AUDIT.md');
const finalReportPath = (root) => path.join(paths.projectDir(root), 'FINAL-REPORT.md');

const normId = (id) => String(id).trim().toLowerCase();

// Records the independent final audit under the project lock; only in state
// final_audit, and only by a reviewer who implemented no task (any status).
// When openCritical === 0, promotes any phases in under_review to accepted
// inside the same lock before atomically recording FINAL_AUDIT_RECORDED and
// state.final_audit via history.appendEvent patch.
function recordFinalAudit(root, { report, reviewer, openCritical }) {
  return withLock(root, () => {
    const { state: current } = state.load(root);
    if (current.state !== 'final_audit') {
      throw gateError('ILLEGAL_TRANSITION', `the final audit is recorded only in state final_audit (now ${current.state})`);
    }
    guardPause.assertNotPaused(root, 'maestro audit final');
    const store = phases.load(root);
    const implementers = Object.entries(store.tasks || {})
      .filter(([, t]) => t && t.implementer)
      .filter(([, t]) => normId(t.implementer) === normId(reviewer))
      .map(([id]) => id);
    if (implementers.length) {
      throw gateError(
        'REVIEWER_NOT_INDEPENDENT',
        `reviewer "${reviewer}" implemented task(s) ${implementers.join(', ')}; the final audit needs an independent reviewer`,
      );
    }
    auditLog.assertClean(root, current, 'maestro audit final');
    const copy = evidence.store(root, report, finalAuditPath(root));
    if (openCritical === 0) {
      const pending = Object.entries(store.phases || {})
        .filter(([, p]) => p && p.status === 'under_review')
        .map(([id]) => id);
      for (const id of pending) {
        phases.setPhaseStatus(root, store, id, 'accepted', 'final audit passed (0 open critical findings)');
      }
    }
    const latest = history.readStateFile(root);
    const record = {
      reviewer,
      open_critical: openCritical,
      sha256: copy.sha256,
      path: copy.path,
      seq: latest.history_seq + 1,
    };
    history.appendEvent(
      'FINAL_AUDIT_RECORDED',
      { reviewer, open_critical: openCritical, ...copy },
      { root, patch: { final_audit: record } },
    );
    return record;
  });
}

// Seq of the last transition into final_audit (0 when none).
function enteredFinalAuditAt(root) {
  const hit = [...history.readHistory(root)].reverse().find((l) => l.to === 'final_audit');
  return hit ? hit.seq : 0;
}

state.registerGate('final_audit', 'reporting', ({ root, state: current }) => {
  guardPause.assertNotPaused(root, 'final_audit -> reporting');
  const audit = current.final_audit;
  if (!audit || !(audit.seq > enteredFinalAuditAt(root)) || !evidence.intact(root, audit)) {
    return 'AUDIT_MISSING: no intact independent final audit is recorded since entering final_audit (run "maestro audit final --report <file> --reviewer <id> --open-critical <n>")';
  }
  if (audit.open_critical > 0) {
    return `AUDIT_OPEN_CRITICAL: the final audit by ${audit.reviewer} has ${audit.open_critical} open critical finding(s); fix them (final_audit -> executing) and audit again`;
  }
  auditLog.assertClean(root, current, 'final_audit -> reporting');
  return true;
});

state.registerGate('reporting', 'archived', ({ root, state: current }) => {
  guardPause.assertNotPaused(root, 'reporting -> archived');
  const report = finalReportPath(root);
  const ok = fs.existsSync(report) && fs.readFileSync(report, 'utf8').trim() !== '';
  if (!ok) return 'REPORT_MISSING: .maestro/project/FINAL-REPORT.md is missing or empty (write it from templates/FINAL-REPORT.md)';
  auditLog.assertClean(root, current, 'reporting -> archived');
  return true;
});

module.exports = { finalAuditPath, finalReportPath, recordFinalAudit };
