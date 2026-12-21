# Lineage

## Design

MAESTRO's design rests on:

- mission state with an append-only event log, snapshots, resume-not-redo and a recovery
  step at session start (`.maestro/project/`: state.json, hash-chained history.jsonl, the
  9-item archive);
- project-level hook installation with an installer and a read-only doctor (the merge,
  ownership, one-time backup and restore patterns of `hooks/install.js` and
  `hooks/doctor.js`);
- CLI delegation through the vendored delegate-skills relays, spawned with no shell, with
  the run captured to files.

MAESTRO adds:

- lifecycle gates the CLI enforces (plan approval, freeze, phase evidence);
- acceptance tests on disk before a phase starts;
- a phase closes only on evidence the main agent re-ran, never on checked tasks;
- every task needs the real diff, verification run by the main agent, and an independent
  reviewer;
- four memory types with scopes, and a hash-verified pre-compaction archive.

Design choices:

- Native subagents are MAESTRO's default executor, so MAESTRO does not deny the subagent
  tool.
- `-h` means hooks; help is `--help` or `maestro help`.
- MAESTRO hooks write archives and audit lines (`.maestro/archive/`, `.maestro/audit/`),
  never the state or the history; a hook failure is a `HOOK_ARCHIVE_FAILED` event.

## delegate-skills

The CLI path uses a vendored, pinned subset of `amElnagdy/delegate-skills`:

- source: https://github.com/amElnagdy/delegate-skills
- pin: tag `v0.5.0`, commit `3aa72d681a79e2a9d09bd9a316353003ae1cb4a7`
- copied byte for byte from a hash-verified copy of the same commit, then patched
  locally as listed under [Local delta](#local-delta) below
- subset: `skills/{claude,codex,kimi,opencode,zcode}-delegate/`, `skills/delegate-setup/`,
  `LICENSE`, `UPSTREAM-README.md`
- every file's sha256 is in `delegates/UPSTREAM.json`; `node scripts/verify-delegates.js`
  fails on any changed, missing or extra file, and `maestro doctor` reports the result.

`tests/delegates-vendor.test.js` can also compare this copy against a second source: when
`MAESTRO_DELEGATES_SOURCE` names a directory that holds another hash-verified
`UPSTREAM.json` (an upstream checkout), that one test re-checks every copied file's
sha256 against the source manifest and that both path sets match; unset, it skips. The
local pins above are checked on every run either way.

Only these five engines are supported; no engine outside delegate-skills is supported or
assumed. The vendored files are not edited outside a recorded local fix: a change to a
vendored file always lands with its sha256 refreshed in `delegates/UPSTREAM.json` and its
entry in the delta list below, so the hash check still covers every byte. To move the copy
to a new upstream state, re-vendor from a new upstream commit and refresh `UPSTREAM.json`
in one change.

### Local delta

Findings from the 2026-12-15 review of this repository
(`.maestro/review/20261215-1802/`) that belong to the vendored copies were fixed in
place (decision D-001, option A) and are waiting to be pushed upstream. The upstream
provenance above is unchanged; only the sha256 of the six patched files differs from
upstream `v0.5.0`, and `delegates/NOTICE.md` carries the same table.

| Finding | Affected file(s) | Change and rationale |
|---|---|---|
| F-025 | the five `skills/*-delegate/scripts/relay.mjs` | The default output folder is a private `fs.mkdtempSync` directory (mode `0700`) instead of the shared, predictable `os.tmpdir()/delegate-relay/<repo>-<timestamp>` path, so other local users can neither read the transcript nor swap the run inputs. An explicit `--out-dir` is unchanged. |
| F-026 | `skills/kimi-delegate/scripts/relay.mjs` | On Windows the brief is checked against the 32,767-character command-line limit and the `spawn` is wrapped so a failure writes a failed `result.json`; before, a 33 K–120 K brief passed the 120 KB check and then crashed the relay with no result file. |
| F-027 | `skills/codex-delegate/scripts/relay.mjs`, `skills/opencode-delegate/scripts/relay.mjs`, `skills/zcode-delegate/scripts/relay.mjs` | The engine is resolved on PATH before the launch, so "not installed" no longer depends on matching cmd.exe's English "not recognized" text, which a localized Windows never prints. |
| F-003 | the five `skills/*-delegate/scripts/relay.mjs` | `git` and the engine binaries resolve to an absolute path from PATH (relative entries are skipped) and `taskkill` runs only as the absolute `%SystemRoot%\System32\taskkill.exe`, so a binary planted in the project root cannot run outside the engine sandbox on Windows. |
| F-028 | `skills/delegate-setup/scripts/config.mjs` | `validateAutonomyConsistency` rejects a zcode lane with `readOnly: true` and a `permissionMode` other than `plan`; the zcode relay maps those to `--read-only` and `--mode`, so the saved lane was contradictory and every dispatch of it failed. |

The MAESTRO-side half of F-003 — the bare `git` lookups in `lib/delegation/dispatch.js`,
`lib/core/audit.js` and `lib/core/paths.js` — is not part of this vendored copy; it was
fixed in this repository (PHASE-03).

## Karpathy guidelines

The four practices in [karpathy.md](karpathy.md) come from
[andrej-karpathy-skills](https://github.com/forrestchang/andrej-karpathy-skills) by
forrestchang (MIT, per its README; the repository has no LICENSE file).

## License note

MAESTRO is MIT licensed, Copyright (c) 2026 Ali Nasser; see `LICENSE`. The vendored
delegate-skills files are MIT licensed, Copyright (c) 2026 Ahmed Mohammed (amElnagdy); see
`delegates/LICENSE` and `delegates/NOTICE.md`.
