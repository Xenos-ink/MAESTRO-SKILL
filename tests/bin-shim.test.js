'use strict';

// Regression tests — the `maestro` command must work after `npm install -g
// <skill folder>`, the way a user installs it (the bug was found by doing
// exactly that).
//
// Bug under test: bin/maestro.js starts with 'use strict'; instead of a node
// shebang. npm generates maestro / maestro.cmd / maestro.ps1 shims from the
// package.json "bin" entry; without a `#!/usr/bin/env node` first line the
// shims do not prepend node — the POSIX `maestro` shim execs the .js as a
// shell script ('use strict: command not found') and the Windows maestro.cmd
// hands the .js file to the OS, which has no interpreter for it.
//
// CLI contract the implementer must meet (this file is the authority):
//   * bin/maestro.js line 1 is exactly "#!/usr/bin/env node" — LF-terminated,
//     with no BOM and no CRLF (both keep the shebang broken in bash), and the
//     existing program unchanged below it.
//   * The file stays a loadable CommonJS program: `node bin/maestro.js
//     --help` exits 0 and prints the usage block of lib/cli/main.js, whose
//     first line starts with "Usage: maestro" on stdout.
//   * package.json keeps "bin": { "maestro": "bin/maestro.js" } (P0, fixed).
//   * After `npm install -g <copy of the tracked files>`, the generated shim
//     runs the CLI: on Windows <prefix>\maestro.cmd, elsewhere
//     <prefix>/bin/maestro. `maestro --help` through that shim exits 0 and
//     prints the same "Usage: maestro" line on stdout. No gate code word is
//     involved on this exit-0 path; the usage line on stdout is the
//     discriminator (the broken shim prints nothing there), so every exit-0
//     assertion below is paired with it and cannot pass vacuously.
//
// Test 1 checks the shebang and the direct node load through runCli().
// Test 2 must drive the real generated shim, which runCli() cannot reach (it
// spawns `node bin/maestro.js` itself), so it deviates from the runCli-only
// rule by design and sandbox: it copies the `git ls-files` output into a temp
// folder, installs that folder globally with npm_config_prefix pointed at a
// temp prefix — never the real global prefix — (npm_config_cache at a temp
// dir; update-notifier, fund and audit off; installing a local folder needs
// no network), then spawns the generated shim. It is skipped, with a message,
// only when npm itself cannot be run. Temp state stays under os.tmpdir() and
// MAESTRO_HOME stays a temp dir (withHome); the real home and the real global
// prefix are never touched.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { withHome, runCli } = require('./helpers.js');

const repoRoot = path.resolve(__dirname, '..');
const SHEBANG = '#!/usr/bin/env node';
const USAGE_LINE = 'Usage: maestro';
const NPM_TIMEOUT_MS = 120_000;
const isWindows = process.platform === 'win32';

function tail(text, max = 400) {
  const s = String(text || '').trim();
  return s.length <= max ? s : `${s.slice(0, max)}...`;
}

// Copy every git-tracked file of the repo into dest, preserving relative
// paths — the file set a user gets when they install the skill folder.
function copyTrackedFiles(dest) {
  const ls = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: repoRoot,
    encoding: 'buffer',
  });
  assert.ok(
    ls.status === 0 && !ls.error,
    `git ls-files failed (status ${ls.status}): ${tail(ls.stderr && ls.stderr.toString())}`,
  );
  const files = [...new Set(ls.stdout.toString('utf8').split('\0').filter(Boolean))];
  assert.ok(files.length > 0, 'git ls-files listed no files to copy');
  for (const rel of files) {
    if (rel === '.maestro' || rel.startsWith('.maestro/')) continue;
    const src = path.join(repoRoot, rel);
    if (!fs.existsSync(src)) continue;
    const target = path.join(dest, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(src, target);
  }
}

// Run `npm ...` with the given env. On Windows npm is npm.cmd, which current
// Node refuses to spawn without a shell, so it goes through an explicit
// `cmd.exe /d /s /c` with verbatim arguments and our own quoting; elsewhere
// npm is spawned directly, no shell.
function runNpm(args, env, timeout) {
  if (isWindows) {
    const line = ['npm', ...args.map((a) => (/\s/.test(a) ? `"${a}"` : a))].join(' ');
    return spawnSync('cmd.exe', ['/d', '/s', '/c', line], {
      env,
      encoding: 'utf8',
      timeout,
      windowsVerbatimArguments: true,
    });
  }
  return spawnSync('npm', args, { env, encoding: 'utf8', timeout });
}

test('bin/maestro.js starts with a node shebang', () => {
  const binPath = path.join(repoRoot, 'bin', 'maestro.js');
  const firstLine = fs.readFileSync(binPath, 'utf8').split('\n')[0];
  assert.strictEqual(
    firstLine,
    SHEBANG,
    `bin/maestro.js must start with the shebang line "${SHEBANG}" (no BOM, no CRLF) so npm's global shims invoke node; first line is currently ${JSON.stringify(firstLine)}`,
  );

  withHome((home, env) => {
    const result = runCli(['--help'], { env });
    assert.strictEqual(
      result.status,
      0,
      `node bin/maestro.js --help must still exit 0 with the shebang present (stderr: ${tail(result.stderr)})`,
    );
    assert.ok(
      result.stdout.includes(USAGE_LINE),
      `node bin/maestro.js --help must still print the usage line; stdout: ${tail(result.stdout)}`,
    );
  });
});

test('maestro runs through the npm global shim', { timeout: 120_000 }, (t) => {
  const probe = runNpm(['--version'], process.env, 30_000);
  if (probe.error || probe.status !== 0) {
    t.skip(`npm is not available (${probe.error ? probe.error.message : `exit ${probe.status}`}); cannot exercise the npm global shim`);
    return;
  }

  withHome((home, env) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-binshim-'));
    try {
      const src = path.join(tmp, 'pkg');
      copyTrackedFiles(src);
      const prefix = path.join(tmp, 'prefix');
      const npmEnv = {
        ...env,
        npm_config_prefix: prefix,
        npm_config_cache: path.join(tmp, 'npm-cache'),
        npm_config_update_notifier: 'false',
        npm_config_fund: 'false',
        npm_config_audit: 'false',
      };

      const install = runNpm(['install', '-g', src], npmEnv, NPM_TIMEOUT_MS);
      assert.ok(
        !install.error && install.status === 0,
        `npm install -g of the copied skill folder failed (status ${install.status}): ${tail(install.stderr)} ${tail(install.stdout)}`,
      );

      const shim = isWindows
        ? path.join(prefix, 'maestro.cmd')
        : path.join(prefix, 'bin', 'maestro');
      assert.ok(
        fs.existsSync(shim),
        `npm generated no shim at ${shim} for the package.json bin entry`,
      );

      const run = isWindows
        ? spawnSync('cmd.exe', ['/d', '/s', '/c', `"${shim}" --help`], {
            env: npmEnv,
            encoding: 'utf8',
            timeout: NPM_TIMEOUT_MS,
            windowsVerbatimArguments: true,
            input: '',
          })
        : spawnSync(shim, ['--help'], {
            env: npmEnv,
            encoding: 'utf8',
            timeout: NPM_TIMEOUT_MS,
            input: '',
          });

      assert.ok(!run.error, `spawning the generated shim failed: ${run.error && run.error.message}`);
      assert.strictEqual(
        run.status,
        0,
        `maestro --help through the generated shim must exit 0 (stderr: ${tail(run.stderr)}; stdout: ${tail(run.stdout)})`,
      );
      assert.ok(
        (run.stdout || '').includes(USAGE_LINE),
        `maestro --help through the generated shim must print the usage line on stdout (stdout: ${JSON.stringify(tail(run.stdout))}; stderr: ${tail(run.stderr)})`,
      );
    } finally {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {
        // Locked temp files must not fail (or mask the failure of) the test.
      }
    }
  });
});
