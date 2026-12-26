'use strict';

// ADR-001 — the one CLI helper of the commands layer: the usage error, the
// option parser, the JSON printer and the exit-code map every command shares.
// It lives under the commands layer because a command must not require the
// CLI layer and the core must not grow a module every layer uses.

function usageError(command, detail, usage) {
  const head = detail ? `maestro: usage: ${command}: ${detail}` : `maestro: usage: ${command}`;
  const err = new Error(usage ? `${head}\n${usage}` : head);
  err.code = 'USAGE';
  return err;
}

// Option parser: `--name value` for `values`, `--name` for `flags`, a raw
// spelling alias for `aliases`; anything else is positional. An unknown
// option or an option given twice is the one usage error.
function parseOptions(args, { values = [], flags = [], aliases = {}, command = 'maestro', usage } = {}) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < args.length; i += 1) {
    const raw = args[i];
    const name = Object.prototype.hasOwnProperty.call(aliases, raw)
      ? aliases[raw]
      : raw.startsWith('--') ? raw.slice(2) : null;
    if (name === null) {
      positional.push(raw);
    } else if (flags.includes(name)) {
      if (Object.prototype.hasOwnProperty.call(opts, name)) {
        throw usageError(command, `${raw} given more than once`, usage);
      }
      opts[name] = true;
    } else if (values.includes(name)) {
      if (Object.prototype.hasOwnProperty.call(opts, name)) {
        throw usageError(command, `${raw} given more than once`, usage);
      }
      if (i + 1 >= args.length) throw usageError(command, `${raw} needs a value`, usage);
      opts[name] = args[(i += 1)];
    } else {
      throw usageError(command, `unexpected argument "${raw}"`, usage);
    }
  }
  return { opts, positional };
}

// The one JSON printer: every command prints a document in this shape.
function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function printHelp(name, usage) {
  const text = typeof usage === 'function' ? usage() : typeof usage === 'string' ? usage : `Usage: maestro ${name}`;
  process.stdout.write(`${text}\n`);
  return 0;
}

function wantsJson(ctx) {
  return Boolean(ctx && ctx.flags && ctx.flags.json) || Boolean(ctx && Array.isArray(ctx.rest) && ctx.rest.includes('--json'));
}

function refusalCode(err) {
  if (err && err.code === 'GATE') return err.gate || 'GATE';
  if (err && err.code === 'USAGE') return 'USAGE';
  return 'ERROR';
}

// Exit-code map (0 ok, 1 runtime failure, 2 usage, 3 gate refusal); --json
// also prints the refusal document on stdout.
function exitCodeForError(err, json) {
  let code;
  if (err && err.code === 'USAGE') {
    process.stderr.write(`${err.message}\n`);
    code = 2;
  } else if (err && err.code === 'GATE') {
    process.stderr.write(`${err.gate || 'GATE'}: ${err.message}\n`);
    code = 3;
  } else {
    process.stderr.write(`maestro: ${err && err.message ? err.message : err}\n`);
    code = 1;
  }
  if (json) printJson({ ok: false, code: refusalCode(err), error: err && err.message ? err.message : String(err) });
  return code;
}

// Runs one command through the same exit-code map, sync or async: a returned
// Promise's resolved number (or mapped rejection) becomes the process exit
// code. A non-number result is 0.
function runCommand(cmd, ctx, json) {
  let result;
  try {
    result = cmd.run(ctx);
  } catch (err) {
    return exitCodeForError(err, json);
  }
  if (result && typeof result.then === 'function') {
    result.then(
      (code) => {
        process.exitCode = typeof code === 'number' ? code : 0;
      },
      (err) => {
        process.exitCode = exitCodeForError(err, json);
      },
    );
    return 0;
  }
  return typeof result === 'number' ? result : 0;
}

module.exports = {
  usageError,
  parseOptions,
  printJson,
  printHelp,
  wantsJson,
  exitCodeForError,
  runCommand,
};
