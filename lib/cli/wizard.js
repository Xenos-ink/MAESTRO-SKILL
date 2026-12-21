'use strict';

// P6 — one-time configuration wizard: one state machine, two drivers.
//
//   state   incomplete (no config.json, or wizard_completed !== true)
//           -> complete (config.json written with all required fields)
//   step 1  question(): the discovered supported keys (plus model info when an
//           engine like opencode requires a model)
//   step 2  answer(key, opts): validate, then write <MAESTRO_HOME>/config.json
//
//   headless driver: `maestro config wizard --json` (step 1) then
//                    `maestro config wizard --answer default-cli=<key> [--model <m>]` (step 2)
//   TTY driver:      promptTTY() — a readline prompt, used only when stdin is
//                    a terminal and the wizard is incomplete.
//
// `config --reset-wizard` (reset()) is the only way back to incomplete.
// `config model <engine> <model> [--variant <v>]` sets or updates an engine's
// model without resetting the wizard.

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

// The parsed config, or null when it does not exist yet. A config that cannot
// be read or parsed is an error that names the file (F-019), so the owner can
// find it; `config --reset-wizard` is the only way back.
function readConfig() {
  const file = configPath();
  if (!fs.existsSync(file)) return null;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`cannot read the configuration ${file}: ${err.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(
      `cannot parse the configuration ${file}: ${err.message}; run "maestro config --reset-wizard" to recover it`,
    );
  }
}

// A copy of the file's exact bytes; an older backup is never overwritten.
function backupFile(file) {
  let target = `${file}.bak`;
  let n = 1;
  while (fs.existsSync(target)) {
    target = `${file}.bak.${n}`;
    n += 1;
  }
  fs.copyFileSync(file, target);
  return target;
}

function isCompleted(cfg = readConfig()) {
  return Boolean(cfg && cfg.wizard_completed === true);
}

function discoveredModelValues(entry) {
  return entry && entry.models && Array.isArray(entry.models.values) ? entry.models.values : [];
}

function question() {
  const entries = discover();
  const keys = entries.map((entry) => entry.key);
  const out = { discovered: keys, default_candidates: [...keys] };
  const modelRequired = entries.filter((entry) => capabilities.MATRIX[entry.key].requiresModel);
  if (modelRequired.length) {
    out.model_required = modelRequired.map((entry) => entry.key);
    out.models = Object.fromEntries(modelRequired.map((entry) => [entry.key, discoveredModelValues(entry)]));
  }
  return out;
}

function resolveModelOption(choice, found, opts) {
  const cell = capabilities.MATRIX[choice];
  const hasModelOpt = opts.model !== undefined || opts.variant !== undefined;
  if (!hasModelOpt) {
    if (!cell.requiresModel) return null;
    const entry = found.find((item) => item.key === choice);
    const sample = discoveredModelValues(entry).slice(0, 5);
    const hint = sample.length ? ` (discovered: ${sample.join(', ')})` : '';
    throw usageError(
      `maestro: engine "${choice}" requires a model; pass --model <provider/model[#variant]>${hint}`,
    );
  }
  if (!cell.supportsModel) {
    throw usageError(`maestro: engine "${choice}" does not support --model`);
  }
  if (opts.variant !== undefined && !cell.supportsVariant) {
    throw usageError(`maestro: engine "${choice}" does not support --variant`);
  }
  return capabilities.parseModelSpec(opts.model, opts.variant, cell.supportsVariant);
}

function answer(choice, opts = {}) {
  if (isCompleted()) {
    throw usageError('maestro: the wizard is already completed; run "maestro config --reset-wizard" to run it again');
  }
  return saveDefault(choice, opts);
}

// Owner shortcut and initial wizard share discovery and model validation.
function saveDefault(choice, opts = {}) {
  if (choice !== NONE) capabilities.assertSupported(choice);
  const found = discover();
  if (choice !== NONE && !found.some((entry) => entry.key === choice)) {
    const keys = found.map((entry) => entry.key);
    throw usageError(
      `maestro: engine "${choice}" was not discovered on this machine; choose one of: ${[...keys, NONE].join(', ')}`,
    );
  }
  if (choice === NONE && (opts.model !== undefined || opts.variant !== undefined)) {
    throw usageError('maestro: --model cannot be used with default-cli=none');
  }
  const existing = readConfig();
  if (isCompleted(existing)) {
    if (choice !== NONE && capabilities.MATRIX[choice].requiresModel) {
      const saved = existing.models?.[choice];
      if (!saved?.model) {
        throw usageError(`maestro: configure a model first with "maestro config model ${choice} <provider/model>"`);
      }
      resolveModelOption(choice, found, saved);
    }
    const next = { ...existing, default_cli: choice === NONE ? null : choice };
    writeJson(configPath(), next);
    return next;
  }
  const parsedModel = choice === NONE ? null : resolveModelOption(choice, found, opts);
  const existingModels = existing && existing.models && typeof existing.models === 'object' ? existing.models : null;
  const models = parsedModel
    ? {
        ...(existingModels || {}),
        [choice]: { model: parsedModel.model, ...(parsedModel.variant ? { variant: parsedModel.variant } : {}) },
      }
    : existingModels;
  const cfg = {
    wizard_completed: true,
    default_cli: choice === NONE ? null : choice,
    clis: Object.fromEntries(found.map((entry) => [entry.key, { path: entry.path, version: entry.version }])),
    safety: capabilities.safetyBlock(),
    ...(models ? { models } : {}),
  };
  writeJson(configPath(), cfg);
  return cfg;
}

function setModel(engine, rawModel, rawVariant) {
  capabilities.assertSupported(engine);
  const cell = capabilities.MATRIX[engine];
  if (!cell.supportsModel) {
    throw usageError(`maestro: engine "${engine}" does not support --model`);
  }
  if (rawVariant !== undefined && !cell.supportsVariant) {
    throw usageError(`maestro: engine "${engine}" does not support --variant`);
  }
  const parsed = capabilities.parseModelSpec(rawModel, rawVariant, cell.supportsVariant);
  const cfg = readConfig();
  if (!isCompleted(cfg)) {
    throw notCompletedError();
  }
  const next = {
    ...cfg,
    models: {
      ...(cfg.models && typeof cfg.models === 'object' ? cfg.models : {}),
      [engine]: { model: parsed.model, ...(parsed.variant ? { variant: parsed.variant } : {}) },
    },
  };
  writeJson(configPath(), next);
  return { engine, ...next.models[engine] };
}

function reset() {
  // F-019: a corrupt config is recovered only here, and only after its exact
  // bytes are kept in a .bak copy. Every other command reports the file.
  const file = configPath();
  let cfg = {};
  if (fs.existsSync(file)) {
    try {
      cfg = readConfig() || {};
    } catch {
      const backup = backupFile(file);
      process.stderr.write(
        `maestro: the configuration ${file} was not usable; its bytes are kept at ${backup}\n`,
      );
      cfg = {};
    }
  }
  const next = {
    wizard_completed: false,
    default_cli: cfg.default_cli === undefined ? null : cfg.default_cli,
    clis: cfg.clis || {},
    safety: capabilities.safetyBlock(),
    ...(cfg.models ? { models: cfg.models } : {}),
  };
  writeJson(configPath(), next);
  return next;
}

// Runtime error (exit 1) for a run that needs the wizard but cannot ask.
function notCompletedError() {
  const q = question();
  const { discovered } = q;
  const listed = discovered.length ? discovered.join(', ') : '(no supported engine found)';
  const lines = [
    'the one-time setup wizard is not completed and stdin is not a terminal, so it cannot ask.',
    `  discovered engines: ${listed}`,
    `  complete it with: ${HEADLESS_COMMAND}`,
    `  then: maestro config wizard --answer default-cli=<key>   (or default-cli=${NONE})`,
  ];
  if (q.model_required && q.model_required.length) {
    lines.push(
      `  for ${q.model_required.join(', ')}, also pass: --model <provider/model[#variant]>`,
    );
  }
  return new Error(lines.join('\n'));
}

function askLine(rl, text) {
  return new Promise((resolve, reject) => {
    let answered = false;
    const onClose = () => {
      if (!answered) reject(usageError('maestro: wizard cancelled (no answer given)'));
    };
    rl.once('close', onClose);
    rl.question(text, (reply) => {
      answered = true;
      rl.removeListener('close', onClose);
      resolve(reply.trim());
    });
  });
}

// TTY driver. Resolves to 0 once config.json is complete.
async function promptTTY() {
  if (isCompleted()) {
    throw usageError('maestro: the wizard is already completed; run "maestro config --reset-wizard" to run it again');
  }
  const entries = discover();
  const keys = entries.map((entry) => entry.key);
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  try {
    const choice = await askLine(
      rl,
      `maestro: one-time setup — default CLI for delegation [${[...keys, NONE].join('/')}]: `,
    );
    let modelOpts = {};
    if (choice !== NONE && capabilities.isSupported(choice) && capabilities.MATRIX[choice].requiresModel) {
      const entry = entries.find((item) => item.key === choice);
      const sample = discoveredModelValues(entry).slice(0, 8);
      if (sample.length) {
        process.stderr.write(`maestro: discovered ${choice} models: ${sample.join(', ')}\n`);
      }
      const modelReply = await askLine(
        rl,
        `maestro: model for ${choice} (provider/model or provider/model#variant): `,
      );
      modelOpts = { model: modelReply };
    }
    const cfg = answer(choice, modelOpts);
    const modelNote =
      cfg.default_cli && cfg.models && cfg.models[cfg.default_cli]
        ? `, model: ${cfg.models[cfg.default_cli].model}${cfg.models[cfg.default_cli].variant ? `#${cfg.models[cfg.default_cli].variant}` : ''}`
        : '';
    process.stderr.write(`maestro: wizard completed (default CLI: ${cfg.default_cli || NONE}${modelNote})\n`);
    return 0;
  } finally {
    rl.close();
  }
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
  saveDefault,
  setModel,
  reset,
  notCompletedError,
  promptTTY,
  settle,
};
