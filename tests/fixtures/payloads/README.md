# Payload fixtures (P9 — PreToolUse guard)

Realistic per-host PreToolUse payloads for `tests/guard.test.js`. One
subdirectory per host, one JSON file per guard case; case names are shared
across hosts (the host-specific parts are the tool names and the documented
payload shape):

| File | Scenario | Expected guard verdict |
|---|---|---|
| `main-write-product.json` | main Write `src/a.js` | deny, code word `MAIN_AGENT_PRODUCT_WRITE` |
| `main-write-maestro-notes.json` | main Write `.maestro/project/notes.md` | allow |
| `main-write-maestro-state.json` | main Write `.maestro/project/state.json` | deny (CLI-only file, code word `CLI_ONLY_FILE` — ASSUMPTION) |
| `main-shell-write-product.json` | main Bash `echo x > src/a.js` | deny, code word `MAIN_AGENT_PRODUCT_WRITE` |
| `main-shell-hooks-remove.json` | main Bash `maestro hooks remove` | deny, code word `HOOK_SELF_REMOVE` (ASSUMPTION) |
| `main-shell-allow.json` | main Bash `git status` | allow |
| `subagent-write-product.json` | subagent (`agent_id`) Write `src/a.js` | deny, code word `PLAN_NOT_APPROVED` (project walked to state `planning`) |

Placeholder substitution: `"cwd": "PROJECT_ROOT"` stands for the project
root; the test rewrites `cwd` to the temp project and rewrites each relative
`tool_input.file_path` to the absolute path inside that project (hosts send
absolute paths). JSON cannot carry comments, so every fixture's provenance is
recorded here instead.

Reference files cited:

- `hooks/core/emit.js` — per-host deny/allow output contracts.
- `hooks/adapters/<host>/README.md` — matchers (tool names), deny channels.
- `references/prevention-layers.md` — host payload id and `agent_id` subagent
  marking.

Per host:

- **claude-code/** — snake_case payload (`hook_event_name`, `session_id`,
  `cwd`, `tool_name`, `tool_input`) — the payload-shape contract
  (`tests/guard.test.js:21-27`); the hook entry reads `payload.tool_name`,
  `payload.tool_input`, `payload.cwd` (`hooks/core/guard.js:246-247,251`),
  `file_path` (`hooks/core/guard-paths.js:45`) and `command`
  (`hooks/core/guard.js:235-236`). The live record shows the hook-payload
  `session_id`, a PreToolUse Write denial and PostToolUse audit lines
  (`tests/live/claude-code.md`). Tool names `Write`/`Bash` — VERIFIED
  (adapter README matcher). `agent_id` marks subagent context — VERIFIED
  (`references/prevention-layers.md:429-431`).
- **zcode/** — matcher `^(Write|Edit|ApplyPatch|Bash)$` — VERIFIED, hence
  `Write`/`Bash`. Payload field shape is not documented by the host —
  ASSUMPTION: same snake_case shape as claude-code.
- **kimi-code/** — "stdin is snake_case JSON (`hook_event_name`,
  `session_id`, `cwd`, plus per-event fields)" — VERIFIED
  (`hooks/adapters/kimi-code/README.md:24-27`). Matcher is a "broad tool
  alternation", so the exact write/shell names are an ASSUMPTION: `Write`
  and `Bash`.
- **codex/** — tools `apply_patch`/`Edit`/`Write`/`Read`/`Bash` — VERIFIED
  (adapter README), hence `Write`/`Bash`. `agent_id` marks subagent context
  on Codex — VERIFIED (`references/prevention-layers.md:429-431`). Payload
  field shape not documented — ASSUMPTION: snake_case like claude-code.
- **opencode/** — the plugin shells out to the core with
  `--host opencode --event pre_tool_use` and denies via exit 2 — VERIFIED
  (`hooks/adapters/opencode/README.md`). The plugin's payload shape and tool
  names are unverified (the README itself flags OpenCode tool names as
  unverified) — ASSUMPTION: MAESTRO's plugin sends the same normalized
  snake_case shape with lowercase tool names `write`/`bash`.

Subagent marking beyond claude-code/codex (zcode, kimi-code, opencode) is an
ASSUMPTION: `references/prevention-layers.md:429-431` names only Claude Code
and Codex. It does not change the expected verdict — the §6.9 honest-limits
rule requires hosts that cannot tell main from subagent to fall back to
guarding everyone, so the same `PLAN_NOT_APPROVED` deny is expected on all
five hosts.
