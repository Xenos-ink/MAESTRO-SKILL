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
- copied byte for byte from a hash-verified copy of the same commit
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
assumed. The vendored files are never edited. To update, re-vendor from a new upstream
commit and refresh `UPSTREAM.json` in one change.

## Karpathy guidelines

The four practices in [karpathy.md](karpathy.md) come from
[andrej-karpathy-skills](https://github.com/forrestchang/andrej-karpathy-skills) by
forrestchang (MIT, per its README; the repository has no LICENSE file).

## License note

MAESTRO is MIT licensed, Copyright (c) 2026 Ali Nasser; see `LICENSE`. The vendored
delegate-skills files are MIT licensed, Copyright (c) 2026 Ahmed Mohammed (amElnagdy); see
`delegates/LICENSE` and `delegates/NOTICE.md`.
