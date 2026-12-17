'use strict';

// Read the host's decision about this project's exact commands. Never approve
// a hook or open a model session. The CLI supervisor bounds this probe too.
const { spawn } = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline');

function normalized(file) {
  const resolved = path.resolve(file);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function classify(root, expected, data) {
  const project = data.find((d) => d.cwd && normalized(d.cwd) === normalized(root));
  if (!project || project.errors?.length || !Array.isArray(project.hooks)) return 'unknown';
  const target = normalized(path.join(root, '.codex', 'hooks.json'));
  const hooks = project.hooks.filter((h) =>
    h.source === 'project' && h.sourcePath && normalized(h.sourcePath) === target);
  const matched = expected.map(({ event, command }) => hooks.filter((h) =>
    h.eventName?.replace(/_/g, '').toLowerCase() === event.replace(/_/g, '') && h.command === command));
  if (matched.some((group) => group.length !== 1)) return 'not-loaded';
  const all = matched.flat();
  if (all.some((h) => h.enabled === false)) return 'disabled';
  if (all.some((h) => h.trustStatus === 'untrusted')) return 'untrusted';
  return all.length && all.every((h) => h.enabled === true && ['trusted', 'managed'].includes(h.trustStatus))
    ? 'trusted' : 'unknown';
}

function probe(root, expected) {
  const child = spawn('codex', ['app-server'], {
    cwd: require('node:os').homedir(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  let done = false;
  const timer = setTimeout(() => { finish('unknown'); child.kill(); }, 7000);
  function finish(state) {
    if (done) return;
    done = true;
    process.stdout.write(state);
    child.stdin.end();
  }
  child.once('error', () => finish('unknown'));
  child.stdin.on('error', () => finish('unknown'));
  child.once('close', () => { clearTimeout(timer); finish('unknown'); });
  const send = (request) => child.stdin.write(JSON.stringify(request) + '\n');
  const lines = readline.createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    if (done) return;
    try {
      const response = JSON.parse(line);
      if (response.id === 1 && response.result) {
        send({ method: 'initialized' });
        send({ id: 2, method: 'hooks/list', params: { cwds: [root] } });
      } else if (response.id === 2) {
        finish(classify(root, expected, response.result.data));
      } else if (response.error) finish('unknown');
    } catch { finish('unknown'); }
  });
  send({ id: 1, method: 'initialize', params: {
    clientInfo: { name: 'maestro_doctor', version: '1' }, capabilities: { experimentalApi: true },
  } });
}

if (require.main === module) probe(process.argv[2], JSON.parse(require('node:fs').readFileSync(0, 'utf8')));
module.exports = { classify };
