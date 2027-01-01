'use strict';

// Phase 01 / p01t4 — the red MCP and CLI-parity suite for PHASE-06
// (tests/learning-mcp.test.js; SC-04, SC-10).
//
// PHASE-06 serves learning retrieval to an MCP-enabled agent through one local
// stdio server started with `maestro mcp` from the project directory, and
// offers the same selection through the CLI fallback. The transport tests use
// the REAL CLI child process inside tests/fixtures/learning.js sandboxes.
//
// ============================================================================
// Contract this suite codes against
// ============================================================================
//
//   maestro mcp
//     Runs a local MCP server over stdio in the current project (cwd bound at
//     startup). Outside a project it exits non-zero (2 or 3) with no protocol
//     output and creates nothing. `maestro --help` lists `mcp`;
//     `maestro mcp --help` documents stdio and the one tool.
//
//   Transport
//     Newline-delimited JSON-RPC 2.0 over stdin/stdout, UTF-8. stdout carries
//     protocol messages only (one JSON object per line); diagnostics, if any,
//     go to stderr without echoing the query or stored record prose. EOF ends
//     the server cleanly with exit code 0.
//
//   Protocol versions
//     Both eras are supported. The handshake/legacy era (`2024-11-05` and
//     `2025-06-18`): `initialize` echoes the requested `protocolVersion` when
//     supported, announces the `tools` capability and `serverInfo`, and answers
//     an unsupported version with a supported version string (never the
//     unsupported one). The `notifications/initialized` notification has no
//     reply. `tools/list` and `tools/call` work after the handshake;
//     `notifications/cancelled` is accepted silently.
//
//     The current stateless era (`2026-07-28`): `tools/list` and `tools/call`
//     work WITHOUT `initialize`; every request carries `params._meta` with
//     `io.modelcontextprotocol/protocolVersion`,
//     `io.modelcontextprotocol/clientInfo` and
//     `io.modelcontextprotocol/clientCapabilities`. A current-era request
//     missing that per-request metadata is refused, and an unknown modern
//     protocol version is a JSON-RPC error with code -32022.
//
//   Tools
//     `tools/list` exposes exactly ONE tool: `maestro_memory_search`
//     (inputSchema: type object, required ['query'], properties query, stage,
//     files, limit, additionalProperties false). No owner, review, approval,
//     import/export/clear, maintenance or per-scope follow-up tools exist.
//
//     `tools/call` { name:'maestro_memory_search', arguments:{ query,
//     stage?, files?, limit? } } returns one text content item whose `text` is
//     the SAME bounded model-facing rendering the core selector returns
//     (retrieval.search().text): at most 2,048 UTF-8 bytes, default 3 results,
//     maximum 5, never echoing the raw query or full stored record prose.
//     Hard filters (technology, OS, versions), precedence, conflict handling
//     and untrusted-content exclusion are the shared selector's. The server is
//     read-only: a call never writes either learning store, never records the
//     query and never approves or promotes anything.
//
//     Invalid input is refused without crashing the server: malformed JSON is
//     a JSON-RPC parse error (-32700, id null); an unknown method is -32601; an
//     unknown tool or invalid arguments (missing/oversized query, wrong types,
//     unknown keys such as root/projectRoot/scope) is a JSON-RPC error
//     (-32602) or a tool result with isError:true; the session keeps serving
//     the next valid request. Client-supplied roots are refused: the project
//     root is the launch cwd only, so a sibling project's lessons are never
//     visible.
//
//   CLI fallback parity (disabled-host route)
//     `maestro --json learning search <query> [--stage <s>] [--limit <n>]
//     [--file <path>]` exits 0 and prints
//     { ok:true, results:[{id,scope,status,title,recommendation,...}],
//       conflicts:[...], text, bytes, stats:{bytesRead,filesRead} }
//     from the same core selector. Its `text` equals the MCP tool's text
//     byte-for-byte for the same query/stage/limit, its `bytes` equals the
//     UTF-8 byte length of `text` and stays <= 2,048, and neither route writes
//     or persists the query.
//
// Isolation: one tests/fixtures/learning.js sandbox per test (temp project,
// temp MAESTRO_HOME, temp user home). Lessons are seeded through the trusted
// core store with tests/fixtures/learning-lessons.js records (PHASE-03). The
// real home, the real installation and this repository are never written.
//
// Expected red causes on the current tree:
//   * `maestro mcp` and `maestro learning search` are not registered (exit 2
//     unknown command) — PHASE-05/06;
//   * lib/core/learning-store.js and lib/core/learning-retrieval.js do not
//     exist yet — PHASE-03/06.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const fx = require('./fixtures/learning.js');
const lessons = require('./fixtures/learning-lessons.js');

const BIN = path.join(fx.REPO_ROOT, 'bin', 'maestro.js');
const CONTEXT_BYTE_BUDGET = 2048;
const TOOL_NAME = 'maestro_memory_search';
const SUPPORTED_VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25', '2026-07-28'];
const ID_RE = /(?:PL|GL)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

function loadModule(rel, name) {
  const file = path.join(fx.REPO_ROOT, rel);
  try {
    return require(file);
  } catch (err) {
    if (err && err.code === 'MODULE_NOT_FOUND' && String(err.message).includes(name)) {
      throw new Error(`${rel} is not implemented yet: ${err.message}`);
    }
    throw err;
  }
}

function cleanupSandbox(sb) {
  try {
    sb.cleanup();
  } catch {
    // Left for the exit hook; never deleted blindly.
  }
}

// A sandbox for the surface tests that need no seeded lessons.
function withSandbox(label, fn) {
  const sb = fx.sandbox(label);
  try {
    return fn(sb);
  } finally {
    cleanupSandbox(sb);
  }
}

// A sandbox with MAESTRO_HOME isolated in process and the trusted core store
// loaded for seeding established lessons. The test creates its own projects.
function withStore(label, fn) {
  const sb = fx.sandbox(label);
  const saved = process.env.MAESTRO_HOME;
  process.env.MAESTRO_HOME = sb.home;
  try {
    const store = loadModule('lib/core/learning-store.js', 'learning-store.js');
    return fn({ sb, store });
  } finally {
    if (saved === undefined) delete process.env.MAESTRO_HOME;
    else process.env.MAESTRO_HOME = saved;
    cleanupSandbox(sb);
  }
}

const platformOs = () =>
  process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';

function initProject(sb, proj) {
  const res = sb.run(['init'], { cwd: proj });
  assert.strictEqual(res.status, 0, `maestro init must succeed: ${res.stdout}${res.stderr}`);
}

function projectWithStack(sb, name = 'p1') {
  const proj = sb.project(name);
  fs.writeFileSync(
    path.join(proj, 'package.json'),
    `${JSON.stringify({ name: 'node-app', engines: { node: '22.x' }, dependencies: { express: '^4.18.0' } }, null, 2)}\n`,
  );
  initProject(sb, proj);
  return proj;
}

function append(store, sb, proj, scope, records) {
  const handle = store.open({ scope, projectRoot: proj, home: sb.home });
  const ids = records.map((record) => handle.append(record).id);
  handle.close();
  return ids;
}

// One approved, applicable Node lesson on this platform; overrides tailor each
// case.
function applicableRecord(overrides = {}) {
  return lessons.record({
    title: 'Retry busy file rename EPERM with node',
    category: 'implementation',
    description: 'Retry a busy file rename EPERM failure in the fsx component.',
    cause: 'Another process held the target file open during retry rename busy file EPERM.',
    correction: 'Retry the rename busy file EPERM after a short backoff.',
    prevention: 'Use the shared retry rename busy file EPERM helper.',
    tags: ['rename', 'busy', 'EPERM', 'retry'],
    technologies: ['node'],
    os: [platformOs()],
    components: ['fsx'],
    status: 'approved',
    evidence: [lessons.digest('mcp:default')],
    ...overrides,
  });
}

function fingerprint(dir) {
  const out = {};
  const walk = (current, rel) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const child = rel ? `${rel}/${ent.name}` : ent.name;
      const abs = path.join(current, ent.name);
      if (ent.isDirectory()) walk(abs, child);
      else if (ent.isFile()) out[child] = lessons.sha256(fs.readFileSync(abs));
      else out[child] = 'not-a-plain-file';
    }
  };
  walk(dir, '');
  return out;
}

function anyFileContains(dir, needle) {
  let found = false;
  const walk = (current) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const abs = path.join(current, ent.name);
      if (ent.isDirectory()) walk(abs);
      else if (ent.isFile() && fs.readFileSync(abs, 'utf8').includes(needle)) found = true;
    }
  };
  walk(dir);
  return found;
}

// --- the MCP stdio client fixture -------------------------------------------

const INIT = (id, protocolVersion) => ({
  jsonrpc: '2.0',
  id,
  method: 'initialize',
  params: {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: 'maestro-learning-test', version: '1.0.0' },
  },
});
const INITIALIZED = { jsonrpc: '2.0', method: 'notifications/initialized' };
const LIST = (id) => ({ jsonrpc: '2.0', id, method: 'tools/list', params: {} });
const CALL = (id, args) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name: TOOL_NAME, arguments: args },
});

const MODERN_VERSION = '2026-07-28';
const modernMeta = (overrides = {}) => ({
  'io.modelcontextprotocol/protocolVersion': MODERN_VERSION,
  'io.modelcontextprotocol/clientInfo': { name: 'maestro-learning-test', version: '1.0.0' },
  'io.modelcontextprotocol/clientCapabilities': {},
  ...overrides,
});
const MODERN_LIST = (id, meta = modernMeta()) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/list',
  params: { _meta: meta },
});
const MODERN_CALL = (id, args, meta = modernMeta()) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { _meta: meta, name: TOOL_NAME, arguments: args },
});

function runRpc(sb, cwd, messages, { raw, env } = {}) {
  const input =
    raw !== undefined
      ? raw
      : `${messages.map((m) => (typeof m === 'string' ? m : JSON.stringify(m))).join('\n')}\n`;
  return sb.spawn(process.execPath, [BIN, 'mcp'], { cwd, input, env, timeout: 60000 });
}

// Protocol-only stdout: every non-empty line is one JSON-RPC 2.0 message and
// the server exits 0 at EOF.
function protocolMessages(res, label) {
  assert.strictEqual(
    res.spawnError,
    null,
    `${label}: maestro mcp must spawn cleanly (${res.spawnError})`,
  );
  assert.strictEqual(
    res.status,
    0,
    `${label}: maestro mcp must exit 0 at EOF (got ${res.status}); stderr=${res.stderr}`,
  );
  const out = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    let doc;
    try {
      doc = JSON.parse(line);
    } catch {
      assert.fail(`${label}: stdout must be protocol-only newline-delimited JSON; unparsable line: ${line.slice(0, 160)}`);
    }
    assert.ok(
      doc && typeof doc === 'object' && !Array.isArray(doc) && doc.jsonrpc === '2.0',
      `${label}: every stdout line is a JSON-RPC 2.0 message: ${line.slice(0, 160)}`,
    );
    out.push(doc);
  }
  return out;
}

function byId(messages, label) {
  const map = new Map();
  for (const m of messages) {
    if (m.id === undefined || m.id === null) continue;
    assert.ok(!map.has(m.id), `${label}: one response per request id (duplicate id ${m.id})`);
    map.set(m.id, m);
  }
  return map;
}

function toolText(message, label) {
  assert.ok(message, `${label}: the tools/call response is present`);
  assert.ok(
    !message.error,
    `${label}: tools/call must not return a protocol error: ${JSON.stringify(message)}`,
  );
  const result = message.result;
  assert.ok(result && typeof result === 'object', `${label}: tools/call returns a result object`);
  assert.notStrictEqual(result.isError, true, `${label}: the valid call is not an error result: ${JSON.stringify(result)}`);
  assert.ok(Array.isArray(result.content), `${label}: the result carries a content array`);
  assert.strictEqual(result.content.length, 1, `${label}: one content item avoids duplicate representations`);
  assert.strictEqual(result.content[0].type, 'text', `${label}: the content item is text`);
  assert.strictEqual(typeof result.content[0].text, 'string', `${label}: the text content is a string`);
  return result.content[0].text;
}

function uniqueIds(text) {
  return [...new Set(text.match(ID_RE) || [])];
}

function refused(message, label) {
  assert.ok(message, `${label}: a response is present for the refused request`);
  const protocolError = message.error && typeof message.error === 'object';
  const toolError = message.result && message.result.isError === true;
  assert.ok(
    protocolError || toolError,
    `${label}: invalid input is refused by a JSON-RPC error or an isError tool result: ${JSON.stringify(message)}`,
  );
}

// --- the tests ---------------------------------------------------------------

test('1. maestro mcp is documented and refuses to start outside a project without protocol output', () => {
  withSandbox('mcp-surface', (sb) => {
    const help = sb.run(['--help']);
    assert.strictEqual(help.status, 0, `maestro --help exits 0: ${help.stderr}`);
    assert.match(help.stdout, /\bmcp\b/, 'maestro --help lists the mcp command');

    const cmdHelp = sb.run(['mcp', '--help']);
    assert.strictEqual(cmdHelp.status, 0, `maestro mcp --help exits 0 (got ${cmdHelp.status}): ${cmdHelp.stderr}`);
    assert.match(cmdHelp.stdout, /stdio/i, 'maestro mcp --help documents the stdio transport');
    assert.ok(cmdHelp.stdout.includes(TOOL_NAME), 'maestro mcp --help documents the one search tool');

    const res = runRpc(sb, sb.root, [INIT(1, '2025-06-18'), INITIALIZED, LIST(2)]);
    assert.notStrictEqual(res.status, 0, 'maestro mcp outside a project must exit non-zero');
    assert.ok(
      res.status === 2 || res.status === 3,
      `maestro mcp outside a project exits 2 or 3, got ${res.status}: ${res.stderr}`,
    );
    assert.strictEqual(res.stdout.trim(), '', 'no protocol frame is printed outside a project');
    assert.match(res.stderr, /project|init/i, 'the refusal names the missing project');
    assert.strictEqual(fs.existsSync(path.join(sb.root, '.maestro')), false, 'no project state is created');
    assert.strictEqual(fs.existsSync(path.join(sb.home, 'learning')), false, 'no global store is created');
  });
});

test('2. initialize negotiates the legacy handshake versions 2024-11-05 and 2025-06-18 and falls back from an unknown version', () => {
  withSandbox('mcp-versions', (sb) => {
    const proj = projectWithStack(sb, 'p1');
    for (const version of ['2024-11-05', '2025-06-18']) {
      const msgs = protocolMessages(
        runRpc(sb, proj, [INIT(1, version), INITIALIZED, LIST(2)]),
        `protocol ${version}`,
      );
      const map = byId(msgs, version);
      const init = map.get(1);
      assert.ok(init && init.result, `${version}: initialize returns a result: ${JSON.stringify(init)}`);
      assert.strictEqual(
        init.result.protocolVersion,
        version,
        `${version}: a supported requested version is echoed (got ${init.result && init.result.protocolVersion})`,
      );
      assert.ok(
        init.result.capabilities && init.result.capabilities.tools,
        `${version}: the tools capability is announced`,
      );
      assert.ok(
        init.result.serverInfo && typeof init.result.serverInfo.name === 'string' && init.result.serverInfo.name,
        `${version}: serverInfo names the server`,
      );
      const listed = map.get(2);
      assert.ok(
        listed && listed.result && Array.isArray(listed.result.tools),
        `${version}: tools/list works after the handshake: ${JSON.stringify(listed)}`,
      );
    }

    const fallbackMsgs = protocolMessages(
      runRpc(sb, proj, [INIT(1, '2099-01-01'), INITIALIZED, LIST(2)]),
      'unknown version fallback',
    );
    const init = byId(fallbackMsgs, 'fallback').get(1);
    assert.ok(init && init.result, 'an unknown protocol version still receives an initialize result');
    assert.notStrictEqual(init.result.protocolVersion, '2099-01-01', 'the unsupported version is not echoed');
    assert.ok(
      SUPPORTED_VERSIONS.includes(init.result.protocolVersion),
      `the server answers a supported protocol version (got ${init.result.protocolVersion})`,
    );
  });
});

test('3. tools/list exposes only maestro_memory_search with a bounded input schema for both legacy handshake versions', () => {
  withSandbox('mcp-tools', (sb) => {
    const proj = projectWithStack(sb, 'p1');
    for (const version of ['2024-11-05', '2025-06-18']) {
      const msgs = protocolMessages(
        runRpc(sb, proj, [INIT(1, version), INITIALIZED, LIST(2)]),
        `tools ${version}`,
      );
      const listed = byId(msgs, version).get(2);
      assert.ok(listed && listed.result && Array.isArray(listed.result.tools), `${version}: tools/list result`);
      assert.strictEqual(listed.result.tools.length, 1, `${version}: exactly one tool is exposed`);
      const tool = listed.result.tools[0];
      assert.strictEqual(tool.name, TOOL_NAME, `${version}: the one tool is ${TOOL_NAME}`);
      assert.ok(typeof tool.description === 'string' && tool.description.length > 0, `${version}: the tool is described`);
      const schema = tool.inputSchema;
      assert.ok(schema && typeof schema === 'object', `${version}: the tool carries an inputSchema`);
      assert.strictEqual(schema.type, 'object', `${version}: the schema is an object`);
      assert.ok(
        Array.isArray(schema.required) && schema.required.includes('query'),
        `${version}: query is required`,
      );
      const props = schema.properties || {};
      for (const name of ['query', 'stage', 'files', 'limit']) {
        assert.ok(props[name] && typeof props[name] === 'object', `${version}: the schema declares ${name}`);
      }
      for (const forbidden of ['root', 'projectRoot', 'project', 'home', 'scope', 'approve', 'command', 'shell']) {
        assert.ok(!(forbidden in props), `${version}: the schema exposes no ${forbidden} input`);
      }
      assert.strictEqual(schema.additionalProperties, false, `${version}: unknown arguments are refused by the schema`);
    }
  });
});

test('4. tools/call returns scoped, ranked and bounded guidance in one call with hard filters and authority', () => {
  withStore('mcp-search', ({ sb, store }) => {
    const proj = projectWithStack(sb, 'p1');
    const query = 'retry rename busy file EPERM QUERY-CANARY-5e2';
    const descriptionCanary = 'MCP-DESCRIPTION-CANARY-91a';
    const [projectId, rejectedId, dotnetId] = append(store, sb, proj, 'project', [
      applicableRecord({
        description: `Retry a busy file rename EPERM failure in the fsx component. ${descriptionCanary}`,
        evidence: [lessons.digest('mcp:project')],
      }),
      applicableRecord({
        status: 'rejected',
        title: 'Retry busy file rename EPERM rejected candidate',
        evidence: [lessons.digest('mcp:rejected')],
      }),
      applicableRecord({
        title: 'Retry busy file rename EPERM in a dotnet service',
        technologies: ['.net'],
        components: ['service'],
        evidence: [lessons.digest('mcp:dotnet')],
      }),
    ]);
    const [globalId] = append(store, sb, proj, 'global', [
      applicableRecord({
        title: 'Retry busy file rename EPERM general guidance',
        description: 'Retry a busy file rename EPERM failure with general guidance.',
        evidence: [lessons.digest('mcp:global')],
      }),
    ]);

    const res = runRpc(sb, proj, [INIT(1, '2025-06-18'), INITIALIZED, CALL(2, { query, limit: 5 })]);
    const msgs = protocolMessages(res, 'search');
    const text = toolText(byId(msgs, 'search').get(2), 'search');
    assert.ok(text.includes(projectId), 'the approved project lesson is returned');
    assert.ok(text.includes(globalId), 'the approved global lesson is returned in the same call');
    assert.ok(!text.includes(rejectedId), 'a rejected lesson is excluded');
    assert.ok(!text.includes(dotnetId), 'a .NET lesson is excluded by the hard technology filter');
    assert.ok(!text.includes(descriptionCanary), 'the full stored description is never echoed');
    assert.ok(!res.stdout.includes('QUERY-CANARY-5e2'), 'the raw query is never echoed');
    assert.ok(!text.includes('QUERY-CANARY-5e2'), 'the rendered text never echoes the raw query');
    assert.ok(Buffer.byteLength(text, 'utf8') <= CONTEXT_BYTE_BUDGET, `text stays within ${CONTEXT_BYTE_BUDGET} UTF-8 bytes`);
    assert.ok(!/[\u0600-\u06FF]/.test(text), 'rendered guidance is English-only prose');
    assert.ok(Array.isArray(msgs) && msgs.length <= 4, 'one search call needs no follow-up tool calls');
  });
});

test('5. invalid JSON, unknown input and oversized queries are refused without crashing or echoing input', () => {
  withStore('mcp-invalid', ({ sb, store }) => {
    const proj = projectWithStack(sb, 'p1');
    const [lessonId] = append(store, sb, proj, 'project', [
      applicableRecord({ evidence: [lessons.digest('mcp:invalid-seed')] }),
    ]);
    const query = 'retry rename busy file EPERM QUERY-CANARY-7c3';
    const messages = [
      INIT(1, '2025-06-18'),
      INITIALIZED,
      '{"jsonrpc":"2.0",',
      { jsonrpc: '2.0', id: 2, method: 'owner/approve', params: {} },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'maestro_learning_approve', arguments: {} } },
      CALL(4, { stage: 'verification' }),
      CALL(5, { query, root: proj, scope: 'global' }),
      CALL(6, { query, limit: 'many' }),
      { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 99, reason: 'test cancellation' } },
      CALL(7, { query }),
    ];
    const res = runRpc(sb, proj, messages);
    const msgs = protocolMessages(res, 'invalid input');
    const map = byId(msgs, 'invalid input');
    assert.strictEqual(msgs.filter((m) => m.error && m.error.code === -32700 && m.id === null).length, 1, 'malformed JSON yields one parse error with id null');
    assert.strictEqual(map.get(1).result.protocolVersion, '2025-06-18', 'the handshake succeeded before the invalid lines');
    assert.strictEqual(map.get(2).error.code, -32601, 'an unknown method is -32601');
    refused(map.get(3), 'unknown tool');
    refused(map.get(4), 'missing query');
    refused(map.get(5), 'unknown root/scope arguments');
    refused(map.get(6), 'wrong limit type');
    const text = toolText(map.get(7), 'valid call after invalid input');
    assert.ok(text.includes(lessonId), 'the session keeps serving valid requests after the refusals');
    assert.ok(!res.stdout.includes('QUERY-CANARY-7c3'), 'no refusal echoes the query');
    assert.ok(!res.stderr.includes('QUERY-CANARY-7c3'), 'stderr never echoes the query');

    const oversized = `QUERY-OVERSIZE-CANARY-2f8 ${'a'.repeat(300000)}`;
    const res2 = runRpc(sb, proj, [
      INIT(1, '2025-06-18'),
      INITIALIZED,
      CALL(2, { query: oversized }),
      CALL(3, { query }),
    ]);
    const msgs2 = protocolMessages(res2, 'oversized query');
    const map2 = byId(msgs2, 'oversized query');
    refused(map2.get(2), 'oversized query');
    const after = toolText(map2.get(3), 'call after oversized query');
    assert.ok(after.includes(lessonId), 'the session survives an oversized query');
    assert.ok(!res2.stdout.includes('QUERY-OVERSIZE-CANARY-2f8'), 'the oversized query is never echoed');
    assert.ok(!res2.stderr.includes('QUERY-OVERSIZE-CANARY-2f8'), 'the oversized query is never echoed on stderr');
    assert.ok(
      Buffer.byteLength(res2.stdout, 'utf8') < 64 * 1024,
      'the whole response stream stays bounded after an oversized request',
    );
  });
});

test('6. the project root is bound to the launch cwd: sibling projects stay invisible and client roots are refused', () => {
  withStore('mcp-root', ({ sb, store }) => {
    const projA = projectWithStack(sb, 'project-a');
    const projB = projectWithStack(sb, 'project-b');
    const [aId] = append(store, sb, projA, 'project', [
      applicableRecord({ title: 'Retry busy file rename EPERM project alpha', evidence: [lessons.digest('mcp:alpha')] }),
    ]);
    const [bId] = append(store, sb, projB, 'project', [
      applicableRecord({ title: 'Retry busy file rename EPERM project beta', evidence: [lessons.digest('mcp:beta')] }),
    ]);
    const [globalId] = append(store, sb, projA, 'global', [
      applicableRecord({ title: 'Retry busy file rename EPERM global guidance', evidence: [lessons.digest('mcp:shared')] }),
    ]);
    const query = 'retry rename busy file EPERM';

    const beforeA = [fingerprint(path.join(projA, '.maestro', 'learning')), fingerprint(path.join(sb.home, 'learning'))];
    const resA = runRpc(sb, projA, [
      INIT(1, '2025-06-18'),
      INITIALIZED,
      CALL(2, { query, limit: 5 }),
      CALL(3, { query, root: projB, limit: 5 }),
      CALL(4, { query, projectRoot: projB, limit: 5 }),
    ]);
    const msgsA = protocolMessages(resA, 'root A');
    const mapA = byId(msgsA, 'root A');
    const textA = toolText(mapA.get(2), 'root A call');
    assert.ok(textA.includes(aId), 'project A sees its own lesson');
    assert.ok(textA.includes(globalId), 'project A sees the global lesson');
    assert.ok(!textA.includes(bId), 'project A never sees its sibling project lesson');
    refused(mapA.get(3), 'client-supplied root argument');
    refused(mapA.get(4), 'client-supplied projectRoot argument');
    assert.ok(!resA.stdout.includes(bId), 'a client-supplied root never exposes project B');
    assert.deepStrictEqual(
      [fingerprint(path.join(projA, '.maestro', 'learning')), fingerprint(path.join(sb.home, 'learning'))],
      beforeA,
      'a search never writes either store',
    );

    const resB = runRpc(sb, projB, [INIT(1, '2024-11-05'), INITIALIZED, CALL(2, { query, limit: 5 })]);
    const textB = toolText(byId(protocolMessages(resB, 'root B'), 'root B').get(2), 'root B call');
    assert.ok(textB.includes(bId), 'project B sees its own lesson');
    assert.ok(!textB.includes(aId), 'project B never sees project A lesson');
    assert.ok(textB.includes(globalId), 'project B sees the global lesson');
  });
});

test('7. CLI fallback learning search matches MCP byte-for-byte, stays bounded and neither route writes or persists the query', () => {
  withStore('mcp-parity', ({ sb, store }) => {
    const proj = projectWithStack(sb, 'p1');
    append(store, sb, proj, 'project', [
      applicableRecord({ evidence: [lessons.digest('mcp:parity-project')] }),
    ]);
    append(store, sb, proj, 'global', [
      applicableRecord({
        title: 'Retry busy file rename EPERM general guidance',
        description: 'Retry a busy file rename EPERM failure with general guidance.',
        evidence: [lessons.digest('mcp:parity-global')],
      }),
    ]);
    const query = 'retry rename busy file EPERM QUERY-CANARY-3a7';
    const projectDir = path.join(proj, '.maestro', 'learning');
    const globalDir = path.join(sb.home, 'learning');
    const before = [fingerprint(projectDir), fingerprint(globalDir)];

    const res = runRpc(sb, proj, [
      INIT(1, '2025-06-18'),
      INITIALIZED,
      CALL(2, { query, stage: 'verification', limit: 5 }),
    ]);
    const mcpText = toolText(byId(protocolMessages(res, 'parity mcp'), 'parity mcp').get(2), 'parity mcp');

    const cli = sb.run(['learning', 'search', query, '--stage', 'verification', '--limit', '5'], {
      cwd: proj,
      json: true,
    });
    assert.strictEqual(
      cli.status,
      0,
      `maestro --json learning search must exit 0 (got ${cli.status}): ${cli.stdout}${cli.stderr}`,
    );
    assert.ok(cli.json && typeof cli.json === 'object', `learning search prints one JSON document: ${cli.stdout.slice(0, 200)}`);
    assert.strictEqual(cli.json.ok, true, `learning search reports ok:true: ${JSON.stringify(cli.json)}`);
    assert.ok(Array.isArray(cli.json.results) && cli.json.results.length >= 1, 'CLI search returns results');
    assert.ok(Array.isArray(cli.json.conflicts), 'CLI search reports conflicts');
    assert.strictEqual(typeof cli.json.text, 'string', 'CLI search renders bounded text');
    assert.strictEqual(
      cli.json.bytes,
      Buffer.byteLength(cli.json.text, 'utf8'),
      'CLI bytes is the UTF-8 byte length of text',
    );
    assert.ok(cli.json.bytes <= CONTEXT_BYTE_BUDGET, `CLI text stays within ${CONTEXT_BYTE_BUDGET} UTF-8 bytes`);
    assert.ok(
      cli.json.stats && typeof cli.json.stats.bytesRead === 'number' && typeof cli.json.stats.filesRead === 'number',
      'CLI search reports query cost stats',
    );
    assert.strictEqual(mcpText, cli.json.text, 'MCP and CLI return the exact same bounded rendering');
    for (const result of cli.json.results) {
      assert.ok(mcpText.includes(result.id), `the MCP rendering names every CLI result id (${result.id})`);
    }
    assert.ok(!mcpText.includes('QUERY-CANARY-3a7'), 'the query is never echoed in the guidance');
    assert.deepStrictEqual([fingerprint(projectDir), fingerprint(globalDir)], before, 'neither route writes either store');
    assert.ok(!anyFileContains(projectDir, 'QUERY-CANARY-3a7'), 'the project store never persists the query');
    assert.ok(!anyFileContains(globalDir, 'QUERY-CANARY-3a7'), 'the global store never persists the query');
  });
});

test('8. the MCP tool honors the default-three, maximum-five budget deterministically and never echoes long prose', () => {
  withStore('mcp-budget', ({ sb, store }) => {
    const proj = projectWithStack(sb, 'p1');
    const longCanary = 'MCP-LONG-DESCRIPTION-CANARY-8c1';
    const records = [];
    for (let i = 0; i < 8; i += 1) {
      records.push(
        applicableRecord({
          title: `Retry busy file rename EPERM node variant ${i}`,
          description: `Retry a busy file rename EPERM failure in the fsx component variant ${i}. ${longCanary}`,
          cause: `Another process held the target file open during retry rename busy file EPERM variant ${i}.`,
          correction: `Retry the rename busy file EPERM after a short backoff variant ${i}.`,
          prevention: `Use the shared retry rename busy file EPERM helper variant ${i}.`,
          evidence: [lessons.digest(`mcp:budget:${i}`)],
        }),
      );
    }
    append(store, sb, proj, 'project', records);
    const query = 'retry rename busy file EPERM';

    const res = runRpc(sb, proj, [
      INIT(1, '2025-06-18'),
      INITIALIZED,
      CALL(2, { query }),
      CALL(3, { query, limit: 50 }),
      CALL(4, { query, limit: 1 }),
      CALL(5, { query }),
    ]);
    const msgs = protocolMessages(res, 'budget');
    const map = byId(msgs, 'budget');
    const defaultText = toolText(map.get(2), 'default limit');
    const maxText = toolText(map.get(3), 'limit 50');
    const oneText = toolText(map.get(4), 'limit 1');
    const againText = toolText(map.get(5), 'default again');
    const defaultIds = uniqueIds(defaultText);
    const maxIds = uniqueIds(maxText);
    const oneIds = uniqueIds(oneText);
    assert.ok(defaultIds.length >= 1 && defaultIds.length <= 3, `the default returns at most three results (got ${defaultIds.length})`);
    assert.ok(maxIds.length >= 1 && maxIds.length <= 5, `a large limit never exceeds five results (got ${maxIds.length})`);
    assert.strictEqual(oneIds.length, 1, `limit 1 returns one result (got ${oneIds.length})`);
    assert.strictEqual(oneIds[0], defaultIds[0], 'limit 1 returns the same top result as the default');
    assert.deepStrictEqual(
      defaultIds,
      maxIds.slice(0, defaultIds.length),
      'the default results are an ordered prefix of the larger limit',
    );
    assert.strictEqual(againText, defaultText, 'repeated calls render the same deterministic text');
    for (const [label, text] of [['default', defaultText], ['max', maxText], ['one', oneText]]) {
      assert.ok(Buffer.byteLength(text, 'utf8') <= CONTEXT_BYTE_BUDGET, `${label}: within ${CONTEXT_BYTE_BUDGET} UTF-8 bytes`);
      assert.ok(!text.includes(longCanary), `${label}: long stored description text is never echoed`);
      assert.ok(!text.includes(query), `${label}: the raw query is never echoed`);
    }
  });
});

test('9. the modern 2026-07-28 era serves tools/list and tools/call without initialize using per-request _meta', () => {
  withStore('mcp-modern', ({ sb, store }) => {
    const proj = projectWithStack(sb, 'p1');
    const query = 'retry rename busy file EPERM';
    const [lessonId] = append(store, sb, proj, 'project', [
      applicableRecord({ evidence: [lessons.digest('mcp:modern')] }),
    ]);

    const res = runRpc(sb, proj, [
      MODERN_LIST(1),
      MODERN_CALL(2, { query, limit: 3 }),
      { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} },
      MODERN_LIST(4, modernMeta({ 'io.modelcontextprotocol/protocolVersion': '2099-01-01' })),
      MODERN_LIST(5, { 'io.modelcontextprotocol/protocolVersion': MODERN_VERSION }),
      MODERN_CALL(6, { query }),
    ]);
    const msgs = protocolMessages(res, 'modern era');
    const map = byId(msgs, 'modern era');

    const listed = map.get(1);
    assert.ok(
      listed && listed.result && Array.isArray(listed.result.tools),
      `tools/list works without initialize: ${JSON.stringify(listed)}`,
    );
    assert.strictEqual(listed.result.tools.length, 1, 'the modern era exposes exactly one tool');
    assert.strictEqual(listed.result.tools[0].name, TOOL_NAME, `the modern era exposes ${TOOL_NAME}`);

    const text = toolText(map.get(2), 'modern tools/call');
    assert.ok(text.includes(lessonId), 'a modern tools/call returns the seeded lesson');
    assert.ok(Buffer.byteLength(text, 'utf8') <= CONTEXT_BYTE_BUDGET, `modern text stays within ${CONTEXT_BYTE_BUDGET} UTF-8 bytes`);

    const noMeta = map.get(3);
    assert.ok(
      noMeta && noMeta.error && typeof noMeta.error === 'object',
      `the current era requires per-request metadata: ${JSON.stringify(noMeta)}`,
    );
    const unknown = map.get(4);
    assert.ok(
      unknown && unknown.error && typeof unknown.error === 'object',
      `an unknown modern protocol version is a JSON-RPC error: ${JSON.stringify(unknown)}`,
    );
    assert.strictEqual(
      unknown.error.code,
      -32022,
      `an unknown modern protocol version uses -32022 (got ${unknown.error.code})`,
    );
    const partial = map.get(5);
    assert.ok(
      partial && partial.error && typeof partial.error === 'object',
      `missing clientInfo/clientCapabilities is refused: ${JSON.stringify(partial)}`,
    );

    const after = toolText(map.get(6), 'modern call after refusals');
    assert.ok(after.includes(lessonId), 'the session keeps serving current-era requests after refusals');
  });
});
