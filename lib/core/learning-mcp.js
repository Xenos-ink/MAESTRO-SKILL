'use strict';

// Bounded newline-delimited MCP transport for the injected read-only selector.
// This module owns no project paths or stores.
const { TextDecoder } = require('node:util');

const TOOL = 'maestro_memory_search';
const MODERN = '2026-07-28';
const VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25', MODERN]);
const SERVER_INFO = { name: 'maestro-memory', version: '1.0.0' };
const CACHE = { ttlMs: 300000, cacheScope: 'public' };
const FRAME_BYTES = 512 * 1024;
const TEXT_BYTES = 2048;
const QUERY_BYTES = 1024;
const TOOL_SCHEMA = {
  name: TOOL,
  description: 'Search applicable approved learning in the current project and global store.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', minLength: 1, maxLength: QUERY_BYTES },
      stage: { type: 'string', minLength: 1, maxLength: 64 },
      files: { type: 'array', maxItems: 32, items: { type: 'string', minLength: 1, maxLength: 512 } },
      limit: { type: 'integer', minimum: 1, maximum: 5, default: 3 },
    },
    required: ['query'],
    additionalProperties: false,
  },
};

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const boundedString = (value, max) => typeof value === 'string' &&
  value.trim().length > 0 && value.length <= max && Buffer.byteLength(value, 'utf8') <= max;
const onlyKeys = (value, keys) => Object.keys(value).every((key) => keys.includes(key));
const error = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const result = (id, value) => ({ jsonrpc: '2.0', id, result: value });

function argumentsForSearch(args) {
  if (!object(args) || !onlyKeys(args, ['query', 'stage', 'files', 'limit']) ||
      !boundedString(args.query, QUERY_BYTES)) return null;
  if (own(args, 'stage') && !boundedString(args.stage, 64)) return null;
  if (own(args, 'files') && (!Array.isArray(args.files) || args.files.length > 32 ||
      !args.files.every((file) => boundedString(file, 512)))) return null;
  if (own(args, 'limit') && (!Number.isSafeInteger(args.limit) || args.limit < 1)) return null;
  const normalized = { query: args.query, limit: Math.min(args.limit === undefined ? 3 : args.limit, 5) };
  if (own(args, 'stage')) normalized.stage = args.stage;
  if (own(args, 'files')) normalized.files = args.files.slice();
  return normalized;
}

function boundedText(text) {
  // Limit the intermediate allocation even if the selector returns a large string.
  const prefix = text.slice(0, TEXT_BYTES);
  const bytes = Buffer.from(prefix, 'utf8');
  if (bytes.length <= TEXT_BYTES && prefix.length === text.length) return text;
  if (bytes.length <= TEXT_BYTES) return prefix;
  // Streaming decoding omits an incomplete final UTF-8 sequence.
  return new TextDecoder().decode(bytes.subarray(0, TEXT_BYTES), { stream: true });
}

function metadataError(params) {
  const meta = params && params._meta;
  if (!object(meta)) return [-32602, 'Request metadata required'];
  const version = meta['io.modelcontextprotocol/protocolVersion'];
  if (version !== MODERN) {
    if (typeof version === 'string') return [-32022, 'Unsupported protocol version'];
    return [-32602, 'Invalid request metadata'];
  }
  if ((own(meta, 'io.modelcontextprotocol/clientInfo') && !object(meta['io.modelcontextprotocol/clientInfo'])) ||
      !object(meta['io.modelcontextprotocol/clientCapabilities'])) return [-32602, 'Invalid request metadata'];
  return null;
}

function createHandler(search) {
  if (typeof search !== 'function') throw new TypeError('A search function is required');
  let initialized = false;
  let negotiatedVersion;
  return async function handle(message) {
    if (!object(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
        (own(message, 'id') && !(typeof message.id === 'string' && Buffer.byteLength(message.id) <= 128 ||
          Number.isSafeInteger(message.id)))) return error(null, -32600, 'Invalid request');
    const { id, method } = message;
    const params = message.params === undefined ? {} : message.params;
    // Notifications have no response, including cancellation and initialization.
    if (!own(message, 'id')) return null;
    if (!object(params)) return error(id, -32602, 'Invalid parameters');
    if (method === 'initialize') {
      if (typeof params.protocolVersion !== 'string') return error(id, -32602, 'Invalid parameters');
      negotiatedVersion = VERSIONS.has(params.protocolVersion) ? params.protocolVersion : '2025-06-18';
      initialized = true;
      return result(id, {
        protocolVersion: negotiatedVersion,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
    }
    const declaredVersion = object(params._meta) && own(params._meta, 'io.modelcontextprotocol/protocolVersion');
    const modern = method === 'server/discover' || !initialized || negotiatedVersion === MODERN || declaredVersion;
    if (method === 'ping' && initialized && negotiatedVersion !== MODERN && !declaredVersion) {
      return result(id, {});
    }
    if (method !== 'tools/list' && method !== 'tools/call' && method !== 'server/discover') {
      return error(id, -32601, 'Method not found');
    }
    if (modern) {
      const invalid = metadataError(params);
      if (invalid) {
        const reply = error(id, ...invalid);
        const requested = params._meta && params._meta['io.modelcontextprotocol/protocolVersion'];
        if (invalid[0] === -32022 && typeof requested === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(requested)) {
          reply.error.data = { supported: [MODERN], requested };
        }
        return reply;
      }
    }
    const complete = (value) => modern ? { resultType: 'complete', ...value } : value;
    if (method === 'server/discover') {
      if (!onlyKeys(params, ['_meta'])) return error(id, -32602, 'Invalid parameters');
      return result(id, complete({
        supportedVersions: [...VERSIONS], capabilities: { tools: {} },
        _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO }, ...CACHE,
      }));
    }
    if (method === 'tools/list') {
      if (!onlyKeys(params, ['_meta'])) return error(id, -32602, 'Invalid parameters');
      return result(id, complete({ tools: [TOOL_SCHEMA], ...(modern ? CACHE : {}) }));
    }
    if (!onlyKeys(params, ['_meta', 'name', 'arguments']) || params.name !== TOOL) {
      return error(id, -32602, 'Unknown tool or invalid parameters');
    }
    const args = argumentsForSearch(params.arguments);
    if (!args) return error(id, -32602, 'Invalid search arguments');
    try {
      const found = await search(args);
      if (!found || typeof found.text !== 'string') throw new Error('Invalid search result');
      return result(id, complete({ content: [{ type: 'text', text: boundedText(found.text) }] }));
    } catch {
      return result(id, complete({ isError: true, content: [{ type: 'text', text: 'Memory search failed.' }] }));
    }
  };
}

// Process one frame at a time and await writes to bound pending requests and
// output. Oversized frames are discarded through their newline, then serving
// resumes. An unterminated final frame is handled at EOF.
async function serve({ input = process.stdin, output = process.stdout, search } = {}) {
  const handle = createHandler(search);
  const frame = Buffer.allocUnsafe(FRAME_BYTES);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let oversized = false;
  async function send(message) {
    if (message === null) return;
    await new Promise((resolve, reject) => {
      output.write(JSON.stringify(message) + '\n', (err) => err ? reject(err) : resolve());
    });
  }
  async function finish() {
    if (oversized) {
      await send(error(null, -32700, 'Frame too large'));
    } else if (size) {
      let message;
      try {
        message = JSON.parse(decoder.decode(frame.subarray(0, size)));
      } catch {
        await send(error(null, -32700, 'Parse error'));
        size = 0;
        return;
      }
      await send(await handle(message));
    }
    size = 0;
    oversized = false;
  }
  for await (const chunk of input) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let start = 0;
    while (start < bytes.length) {
      const newline = bytes.indexOf(10, start);
      const end = newline < 0 ? bytes.length : newline;
      const length = end - start;
      if (!oversized && size + length > FRAME_BYTES) oversized = true;
      if (!oversized) {
        bytes.copy(frame, size, start, end);
        size += length;
      }
      if (newline < 0) break;
      await finish();
      start = newline + 1;
    }
  }
  if (size || oversized) await finish();
}

module.exports = { serve, createHandler };
