'use strict';

// The owner-terminal rule: some commands are the owner's act and run only
// from their own terminal, never inside an agent session (`hooks remove`,
// `hooks restore` and `hooks install --advisory` of P10, `maestro update` of
// P25, `maestro uninstall` of P27, `maestro mission shelve|resume` of P29).
// The rule lives here so every command shares one implementation; the owner
// escape (MAESTRO_OWNER_TERMINAL=1) is logged to guard.log.

const fs = require('node:fs');
const path = require('node:path');

const { appendJsonl } = require('./fsx.js');
const { gateError } = require('./history.js');
const paths = require('./paths.js');

// Any non-empty marker means an agent session (the non-Claude ones are best
// effort). Kimi Code 2.10.0 exports KIMI_CODE_SESSION_ID and
// KIMI_CODE_WORKSPACE_ID into every Bash tool child; KIMI_SESSION_ID is kept
// for older builds (2.5.3).
const SESSION_MARKERS = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CODEX_SANDBOX',
  'CODEX_THREAD_ID',
  'KIMI_SESSION_ID',
  'KIMI_CODE_SESSION_ID',
  'KIMI_CODE_WORKSPACE_ID',
  'ZCODE_SESSION',
  'OPENCODE',
  'MAESTRO_EXECUTOR_TOKEN',
];

// Throws OWNER_TERMINAL_REQUIRED when `what` runs inside an agent session.
// MAESTRO_OWNER_TERMINAL=1 is the owner's escape and is logged. A delegated
// executor cannot use that escape, including for learning operations.
function requireOwnerTerminal(what, env = process.env) {
  const markers = SESSION_MARKERS.filter((key) => typeof env[key] === 'string' && env[key] !== '');
  // A delegated implementer is never the owner's terminal: the escape
  // switches do not apply while the executor token is present.
  const isExecutor = typeof env.MAESTRO_EXECUTOR_TOKEN === 'string' && env.MAESTRO_EXECUTOR_TOKEN !== '';
  if (markers.length === 0 && !isExecutor) return;
  if (env.MAESTRO_OWNER_TERMINAL === '1' && !isExecutor) {
    try {
      const dir = paths.maestroDir(paths.projectRoot());
      if (!fs.existsSync(dir)) return; // no project: nothing to log into
      appendJsonl(path.join(dir, 'audit', 'guard.log'), {
        ts: new Date().toISOString(),
        decision: 'allow',
        code: 'MAESTRO_OWNER_TERMINAL',
        command: what,
        markers,
      });
    } catch {
      // logging must never change the outcome
    }
    return;
  }
  const hint = isExecutor ? '' : '; the owner may set MAESTRO_OWNER_TERMINAL=1';
  throw gateError(
    'OWNER_TERMINAL_REQUIRED',
    `${what} runs only from the owner's own terminal, not inside an agent session (${markers.join(', ')} set)${hint}`,
  );
}

module.exports = { SESSION_MARKERS, requireOwnerTerminal };
