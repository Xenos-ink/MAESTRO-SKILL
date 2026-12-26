# ADR-005: Harden the guard and verify spawned vendored files

- **Status:** accepted
- **Domain:** security
- **Date:** 2026-12-24

## Context

The owner-terminal rule can be defeated by quoting one word. The guard removes every
quoted run before matching `OWNER_ONLY` (`hooks/core/guard.js:506`, pattern at
`hooks/core/guard.js:403`), so `maestro mission shelve x`, `maestro setup protection off`
and `maestro update` are refused with `OWNER_TERMINAL_REQUIRED` while
`maestro mission "shelve" x`, `maestro setup protection "off"` and `maestro "update"` are
allowed (read-only evaluation of `hooks/core/guard.js:385`). The CLI's own gate is
marker-based (`lib/core/owner.js:36`) and three hosts have no verified marker
(`hooks/core/guard.js:105`), so on those hosts the guard is the only barrier — including
for turning setup protection off, after which `hooks/core/guard.js:430` stops refusing
writes under `.maestro/setup/`.

Actor classification is also wrong on at least one host: any non-empty `agent_id` is
treated as a subagent (`hooks/core/guard.js:288`, `hooks/core/guard.js:305`), and the
kimi-code payload carries `agent_id: "main"` (`.maestro/audit/guard.log:22`), so the main
agent is denied every write under `.maestro/setup/` even while the manifest is not active
(`hooks/core/guard.js:429`, `hooks/core/guard.js:436`) and its own subagent launches are
judged as subagent launches. `references/prevention-layers.md:430` says only Claude Code
and Codex are known to send `agent_id`.

Runtime verification covers one file: `lib/delegation/dispatch.js:120` verifies the relay,
while `lib/delegation/discover.js:42` spawns the vendored `discover.mjs` with no hash
check although the manifest pins it (`delegates/UPSTREAM.json:25`);
`scripts/verify-delegates.js:53` checks every entry but is not part of the only npm script
(`package.json:34`), and the tree-comparison test skips without `MAESTRO_DELEGATES_SOURCE`
(`tests/delegates-vendor.test.js:58`).

## Decision

Match the owner-only command set on the quoted and unquoted forms, classify an `agent_id`
that names the main agent as the main agent, and hash-verify every vendored file before it
is spawned, with the vendored-tree check running inside `npm test`.

Rejected alternative: rely on the CLI's marker gate alone. It does not exist on three
hosts, and it cannot see a shell command the guard already refused to classify.

## Consequences

- Easier: the owner-only set holds on every host, protection cannot be turned off from a
  session, and no unpinned vendored script executes.
- Harder: the guard's shell matching gains a quoted-form path with its own tests, and the
  test run gains a vendored-tree check that can fail on a stale copy.
- Updates `01-system-architecture.md` (the guard boundary),
  `07-engineering-standards.md` (security guidelines and testing strategy) and
  `references/prevention-layers.md` (the `agent_id` note).

## Approval

- **Approved by:** owner
- **Approval note:** Q-01 خيار A: يقبل ADR الذي تحتاجه كل مرحلة قبل بدايتها مباشرة — ابدأ التنفيذ وفق المعمارية المحددة ولقد اجبت على الاسئلة ال 3
