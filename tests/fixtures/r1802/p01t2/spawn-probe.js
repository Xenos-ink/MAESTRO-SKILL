'use strict';

// Runs the MAESTRO CLI in-process with child_process.spawnSync patched to
// record the options passed for the relay spawn (finding F-015: the relay
// spawn must carry a timeout). Writes {exitCode, records} to the out file.
//
//   node spawn-probe.js <repoRoot> <outFile> <cli args...>

const fs = require('node:fs');
const path = require('node:path');

const repoRoot = process.argv[2];
const outFile = process.argv[3];
const cliArgs = process.argv.slice(4);

const cp = require('node:child_process');
const realSpawnSync = cp.spawnSync;
const result = { exitCode: null, records: [] };

cp.spawnSync = function patchedSpawnSync(command, args, options) {
  const opts = options || {};
  const isRelay =
    command === process.execPath &&
    Array.isArray(args) &&
    args.some((arg) => /relay\.mjs$/.test(String(arg)));
  if (isRelay) {
    result.records.push({
      hasTimeout: Object.prototype.hasOwnProperty.call(opts, 'timeout'),
      timeout: opts.timeout === undefined ? null : opts.timeout,
      argv: args.slice(1),
    });
  }
  const res = realSpawnSync(command, args, options);
  if (isRelay) fs.writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);
  return res;
};

try {
  const { run } = require(path.join(repoRoot, 'lib', 'cli', 'main.js'));
  result.exitCode = run(cliArgs);
} catch (err) {
  result.error = String((err && err.stack) || err);
}

fs.writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);
process.exitCode = result.exitCode === null ? 1 : result.exitCode;
