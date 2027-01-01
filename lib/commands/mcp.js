'use strict';

// Serve read-only memory search over stdio for the project bound at launch.
const fs = require('node:fs');
const paths = require('../core/paths.js');
const { learningRoot } = require('../core/learning-cli.js');
const { gateError } = require('../core/history.js');
const { serve } = require('../core/learning-mcp.js');
const retrieval = require('../core/learning-retrieval.js');
const cli = require('./shared/cli.js');

const USAGE = [
  'usage: maestro mcp',
  'Serve maestro_memory_search over stdio for the current initialized project.',
].join('\n');

async function run(ctx) {
  if (ctx.rest.length) throw cli.usageError('mcp', undefined, USAGE);
  const projectRoot = learningRoot();
  const initialized = [paths.statePath(projectRoot), paths.historyPath(projectRoot)].some((file) => {
    try { return fs.statSync(file).isFile(); } catch { return false; }
  });
  if (!initialized) throw gateError('NO_PROJECT', 'initialize a project with maestro init before starting MCP');
  await serve({ search: (args) => retrieval.search({ ...args, projectRoot }) });
  return 0;
}

module.exports = { name: 'mcp', run, usage: USAGE };
