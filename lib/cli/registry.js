'use strict';

// P1 — Router: auto-loads every *.js file directly inside commandsDir.
// Each command module exports { name, run(ctx) }. The contract is defined by
// tests/router.test.js.

const fs = require('node:fs');
const path = require('node:path');

function createRegistry(commandsDir) {
  const commands = new Map();
  for (const entry of fs.readdirSync(commandsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
    const mod = require(path.join(commandsDir, entry.name));
    commands.set(mod.name, mod);
  }
  return {
    get(name) {
      return commands.get(name);
    },
    names() {
      return [...commands.keys()];
    },
  };
}

module.exports = { createRegistry };
