# NOTICE — vendored delegate-skills subset

The files under `delegates/` (everything except `UPSTREAM.json`, this NOTICE,
and the root `.gitattributes` rules) are vendored, byte for byte, from the
`delegate-skills` repository. They are **not** maintained in this repo.

- Source: https://github.com/amElnagdy/delegate-skills
- Pin: tag `v0.5.0`, commit `3aa72d681a79e2a9d09bd9a316353003ae1cb4a7`
- Copied from: `orvex-claude-delegate vendored copy (hash-verified)`
  (`~/.claude/skills/orvex-claude-delegate/delegates/` at the same commit)
- License: MIT — see `delegates/LICENSE` (Copyright (c) 2026 Ahmed Mohammed
  (amElnagdy))
- Subset: `skills/{claude,codex,kimi,opencode,zcode}-delegate/`,
  `skills/delegate-setup/`, `LICENSE`, `UPSTREAM-README.md`. The upstream
  harness, the other relays, and `skills.sh.json` are intentionally not
  vendored.

**Do not edit these files.** Every byte must keep matching the sha256 recorded
in `delegates/UPSTREAM.json`; `node scripts/verify-delegates.js` fails if any
file is changed, missing, or added. To update the vendored copy, re-vendor from
a new upstream commit and refresh `UPSTREAM.json` in one atomic change.
