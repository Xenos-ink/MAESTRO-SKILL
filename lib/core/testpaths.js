'use strict';

// Test files, for the -d routing rule: with -d, native subagents may write
// test files only (light tests); every other product file is coding and goes
// to a CLI implementer. A path is a test file when a directory segment is
// tests, test, __tests__, spec or specs, or its basename is *.test.*,
// *.spec.*, *_test.*, *_spec.* or test_*.py. Glob characters in a contract
// scope entry are read literally, so `tests/**` counts as a test path.

const TEST_DIRS = new Set(['tests', 'test', '__tests__', 'spec', 'specs']);
const TEST_NAME = /(?:\.(?:test|spec)\.[^./\\]+$)|(?:_(?:test|spec)\.[^./\\]+$)|(?:^test_[^/\\]*\.py$)/i;

function isTestPath(p) {
  if (typeof p !== 'string' || p === '') return false;
  const parts = p.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0) return false;
  const base = parts[parts.length - 1];
  if (TEST_NAME.test(base)) return true;
  return parts.slice(0, -1).some((d) => TEST_DIRS.has(d.toLowerCase()));
}

module.exports = { isTestPath };
