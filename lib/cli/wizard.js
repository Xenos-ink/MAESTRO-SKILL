'use strict';

// P6 — one-time configuration wizard: one state machine, two drivers.
//
//   state   incomplete (no config.json, or wizard_completed !== true)
//           -> complete (config.json written with all four fields)
//   step 1  question(): the discovered supported keys
//   step 2  answer(key): validate, then write <MAESTRO_HOME>/config.json
//
//   headless driver: `maestro config wizard --json` (step 1) then
//                    `maestro config wizard --answer default-cli=<key>` (step 2)
//   TTY driver:      promptTTY() — a readline prompt, used only when stdin is
//                    a terminal and the wizard is incomplete.
//
// `config --reset-wizard` (reset()) is the only way back to incomplete.
// The answer `none` completes the wizard with default_cli null (no CLI
// delegation default), so a machine with no supported engine is not stuck.

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const { writeJson } = require('../core/fsx.js');
const paths = require('../core/paths.js');
const capabilities = require('../delegation/capabilities.js');
const { discover } = require('../delegation/discover.js');

const NONE = 'none';
const HEADLESS_COMMAND = 'maestro config wizard --json';

function usageError(message) {
  const err = new Error(message);
  err.code = 'USAGE';
  return err;
}

function configPath() {
  return path.join(paths.globalHome(), 'config.json');
}

// The parsed config, or null when it does not exist yet.
function readConfig() {
  const file = configPath();
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function isCompleted(cfg = readConfig()) {
  return Boolean(cfg && cfg.wizard_completed === true);
}

function question() {
  const keys = discover().map((entry) => entry.key);
  return { discovered: keys, default_candidates: [...keys] };
}

function answer(choice) {
  if (isCompleted()) {
    throw usageError('maestro: the wizard is already completed; run "maestro config --reset-wizard" to run it again');
  }
  if (choice !== NONE) capabilities.assertSupported(choice);
  const found = discover();
  if (choice !== NONE && !found.some((entry) => entry.key === choice)) {
    const keys = found.map((entry) => entry.key);
    throw usageError(
      `maestro: engine "${choice}" was not discovered on this machine; choose one of: ${[...keys, NONE].join(', ')}`,
    );
  }
  const cfg = {
    wizard_completed: true,
    default_cli: choice === NONE ? null : choice,
    clis: Object.fromEntries(found.map((entry) => [entry.key, { path: entry.path, version: entry.version }])),
    safety: capabilities.safetyBlock(),
  };
  writeJson(configPath(), cfg);
  return cfg;
}

function reset() {
  const cfg = readConfig() || {};
  const next = {
    wizard_completed: false,
    default_cli: cfg.default_cli === undefined ? null : cfg.default_cli,
    clis: cfg.clis || {},
    safety: capabilities.safetyBlock(),
  };
  writeJson(configPath(), next);
  return next;
}

// Runtime error (exit 1) for a run that needs the wizard but cannot ask.
function notCompletedError() {
  const { discovered } = question();
  const listed = discovered.length ? discovered.join(', ') : '(no supported engine found)';
  return new Error(
    [
      'the one-time setup wizard is not completed and stdin is not a terminal, so it cannot ask.',
      `  discovered engines: ${listed}`,
      `  complete it with: ${HEADLESS_COMMAND}`,
      `  then: maestro config wizard --answer default-cli=<key>   (or default-cli=${NONE})`,
    ].join('\n'),
  );
}

// TTY driver. Resolves to 0 once config.json is complete.
function promptTTY() {
  if (isCompleted()) {
    throw usageError('maestro: the wizard is already completed; run "maestro config --reset-wizard" to run it again');
  }
  const { default_candidates: keys } = question();
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  const text = `maestro: one-time setup — default CLI for delegation [${[...keys, NONE].join('/')}]: `;
  return new Promise((resolve, reject) => {
    let answered = false;
    rl.on('close', () => {
      if (!answered) reject(usageError('maestro: wizard cancelled (no answer given)'));
    });
    rl.question(text, (reply) => {
      answered = true;
      rl.close();
      resolve(reply.trim());
    });
  }).then((choice) => {
    const cfg = answer(choice);
    process.stderr.write(`maestro: wizard completed (default CLI: ${cfg.default_cli || NONE})\n`);
    return 0;
  });
}

// For command run() functions that may return a Promise: main.js only maps
// synchronous results and errors, so an async outcome is mapped here onto
// process.exitCode with the same rules (2 usage, 3 gate, 1 otherwise).
function settle(result) {
  if (!result || typeof result.then !== 'function') return result;
  result.then(
    (code) => {
      if (typeof code === 'number') process.exitCode = code;
    },
    (err) => {
      if (err.code === 'USAGE') {
        process.stderr.write(`${err.message}\n`);
        process.exitCode = 2;
      } else if (err.code === 'GATE') {
        process.stderr.write(`${err.gate || 'GATE'}: ${err.message}\n`);
        process.exitCode = 3;
      } else {
        process.stderr.write(`maestro: ${err.message}\n`);
        process.exitCode = 1;
      }
    },
  );
  return undefined;
}

module.exports = {
  NONE,
  HEADLESS_COMMAND,
  configPath,
  readConfig,
  isCompleted,
  question,
  answer,
  reset,
  notCompletedError,
  promptTTY,
  settle,
};
