'use strict';

// P1 — Router: lists every *.js file directly inside commandsDir and loads a
// command module only when it is asked for. Each command module exports
// { name, run(ctx) } (ADR-001); a module that does not follow the shape is
// rejected. The contract is defined by tests/router.test.js.

const fs = require('node:fs');
const path = require('node:path');

function createRegistry(commandsDir) {
  const files = new Map();
  for (const entry of fs.readdirSync(commandsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
    files.set(entry.name.slice(0, -3), path.join(commandsDir, entry.name));
  }
  const loaded = new Map();
  function load(name) {
    if (loaded.has(name)) return loaded.get(name);
    const file = files.get(name);
    if (!file) return undefined;
    const mod = require(file);
    if (!mod || mod.name !== name || typeof mod.run !== 'function') {
      throw new Error(`maestro: command module ${path.basename(file)} must export { name: "${name}", run(ctx) }`);
    }
    loaded.set(name, mod);
    return mod;
  }
  return {
    get(name) {
      return load(name);
    },
    names() {
      return [...files.keys()];
    },
  };
}

module.exports = { createRegistry };
