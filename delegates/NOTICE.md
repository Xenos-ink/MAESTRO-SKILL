# NOTICE — vendored delegate-skills subset

The files under `delegates/` (everything except `UPSTREAM.json`, this NOTICE,
and the root `.gitattributes` rules) come from the `delegate-skills` repository.
They started as byte-for-byte copies of one upstream commit and now carry a
small, documented set of local fixes on top of it (see **Local changes** below).

- Source: https://github.com/amElnagdy/delegate-skills
- Pin: tag `v0.5.0`, commit `3aa72d681a79e2a9d09bd9a316353003ae1cb4a7`
- Copied from: a hash-verified copy of upstream at the same commit
- License: MIT — see `delegates/LICENSE` (Copyright (c) 2026 Ahmed Mohammed
  (amElnagdy))
- Subset: `skills/{claude,codex,kimi,opencode,zcode}-delegate/`,
  `skills/delegate-setup/`, `LICENSE`, `UPSTREAM-README.md`. The upstream
  harness, the other relays, and `skills.sh.json` are intentionally not
  vendored.

**Do not edit these files** without refreshing the matching sha256 in
`delegates/UPSTREAM.json` in the same change: every byte must keep matching the
recorded hash; `node scripts/verify-delegates.js` fails if any file is changed,
missing, or added. To move the copy to a new upstream state, re-vendor from a
new upstream commit and refresh `UPSTREAM.json` in one atomic change.

## Local changes (pending upstream)

Six files carry local fixes that are **not** in upstream `v0.5.0`. For these
paths the sha256 in `UPSTREAM.json` is the hash of the patched file, not of the
upstream byte sequence; the hash check therefore still guards the vendored tree,
and every other path still pins the upstream bytes exactly. The upstream
provenance above (repo, tag, commit, license, subset) is unchanged and still
describes where the copy came from.

These fixes are meant to go upstream: once delegate-skills ships them, this
copy is re-vendored and the six pins go back to upstream hashes.

| Finding | Affected file(s) | Local change | Why |
|---|---|---|---|
| F-025 | `skills/claude-delegate/scripts/relay.mjs`, `skills/codex-delegate/scripts/relay.mjs`, `skills/kimi-delegate/scripts/relay.mjs`, `skills/opencode-delegate/scripts/relay.mjs`, `skills/zcode-delegate/scripts/relay.mjs` | Without `--out-dir`, the run folder is a private `fs.mkdtempSync` directory (mode `0700`) instead of the shared, predictable `os.tmpdir()/delegate-relay/<repo>-<timestamp>` path. An explicit `--out-dir` behaves exactly as before. | On a shared host the old default let any local user read the engine transcript, or swap the inputs (`profile.json`, `brief.md`) before the engine read them. |
| F-026 | `skills/kimi-delegate/scripts/relay.mjs` | On Windows the brief is checked against the 32,767-character command-line limit (kimi takes the prompt as one argument), and the `spawn` call is wrapped so a failure writes a failed `result.json` instead of crashing the relay. The 120 KB limit still applies off Windows. | A brief between roughly 33 K and 120 K characters passed the old check and then made `spawn` throw on Windows, so the relay died with no `result.json` and the owner saw "INTERRUPTED" instead of "brief too large". |
| F-027 | `skills/codex-delegate/scripts/relay.mjs`, `skills/opencode-delegate/scripts/relay.mjs`, `skills/zcode-delegate/scripts/relay.mjs` | The engine binary is resolved on PATH (absolute entries only, Windows `PATHEXT` extensions tried in order) before the launch, so "engine not installed" (`*_unavailable`, exit 127) is decided by the lookup, not by matching cmd.exe's English "not recognized as an internal or external command" text. | On a localized Windows the old text match failed, so a missing engine was reported as a generic preflight error instead of "not installed". |
| F-003 | the five `relay.mjs` files listed above | `git` and the engine binaries are resolved once to an absolute path from PATH (relative PATH entries are skipped), and `taskkill` is spawned only as the absolute `%SystemRoot%\System32\taskkill.exe`; when no such file exists the watchdog terminates the child directly instead of spawning a bare name. | On Windows libuv searches the current directory before PATH, so a `git.exe` or an engine binary planted in the project root ran with the relay's privileges, outside every engine sandbox. |
| F-028 | `skills/delegate-setup/scripts/config.mjs` | `validateAutonomyConsistency` rejects a zcode lane with `readOnly: true` and a `permissionMode` other than `plan` ("readOnly contradicts permissionMode"). `readOnly: true` with `permissionMode: "plan"` stays valid. | The zcode relay maps `permissionMode` to `--mode` and `--read-only` to `--mode plan`, so the saved lane was contradictory: validation passed and every dispatch then failed with a conflict about flags the user never typed. |

Regression coverage for the fixes lives in
`tests/acceptance/r1802-p06-relays.test.js`; the same delta is recorded in
`references/lineage.md`.
