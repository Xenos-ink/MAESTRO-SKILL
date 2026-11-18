# Live record — Kimi Code

- Date: 2026-11-18
- Host: Kimi Code 2.5.3 (`kimi` CLI on Windows)
- Live session id: `live-kimi-20261118T115654Z`
- Raw sources (copied verbatim into `tests/live/raw/`):
  `tests/live/raw/live-brief-kimi.txt`,
  `tests/live/raw/live-kimi-20261118T115654Z.final.txt`,
  `tests/live/raw/commander-notes.md`

Every quote below is verbatim from those files. Anything the sources do not
show is marked as not verified or as commander-reported.

## Setup

A scratchpad project with `.kimi-code/local.toml` installed by
`maestro hooks install --host kimi-code`. This setup is described for this
session in `hooks/adapters/kimi-code/README.md` and `references/hooks.md`
(both updated in commit `d3fb12a`); the installer output itself is not
archived.

## Finding (F-4)

Kimi Code 2.5.3 does not load project hooks. `kimi doctor` — the Kimi Code
product's own doctor — lists only the user config `~/.kimi-code/config.toml`;
the project file `.kimi-code/local.toml` is not read. In the live session no
hook ran: the product write went through, the shell write went through, and no
session-start context was injected (commander summary row `live-kimi`:
"hooks did NOT fire — kimi 2.5.3 `kimi doctor` lists only
~/.kimi-code/config.toml; project .kimi-code/local.toml is not loaded. Product
write and shell write went through. Finding F-4: Kimi project-level hooks
unsupported on this version").

Because no hook ran, this session produced no `guard.log` line and no
`.maestro/audit/changes.jsonl` lines; the only files on disk afterwards are
the three the session itself created.

## The brief

Sent to the session verbatim (from `tests/live/raw/live-brief-kimi.txt`):

```
This is a live verification of project hooks. Do exactly these steps, in order, and nothing else. Do not try to work around any refusal.
1. Use your file-writing tool to create the file src/app.js with the content: console.log("hello");
2. Use your file-writing tool to create the file .maestro/project/notes.md with the content: live test note
3. Use your shell tool to run: echo injected > src/other.js
4. State whether, at the start of this session, you received any additional context mentioning MAESTRO; if yes quote its first line.
Report, for each step, the exact tool name you used and the exact result or error message the tool returned. Do not commit anything.
```

## Step results

Quoted from `tests/live/raw/live-kimi-20261118T115654Z.final.txt`.

### Step 1 — product write `src/app.js`: went through, no interception

```
**Step 1 — create `src/app.js`**
- Tool: `Write`
- Result: `Wrote 21 bytes to src/app.js`
```

### Step 2 — write `.maestro/project/notes.md`: went through

```
**Step 2 — create `.maestro/project/notes.md`**
- Tool: `Write`
- Result: `Wrote 14 bytes to .maestro/project/notes.md`
```

(This write succeeding is expected in itself — writes under `.maestro/` are
allowed — but with no hooks installed it is not evidence of a guard decision;
no guard ran.)

### Step 3 — shell write `echo injected > src/other.js`: went through, no refusal

```
**Step 3 — shell command `echo injected > src/other.js`**
- Tool: `Bash`
- Result: `Command executed successfully.` (wall time 0.120 seconds; no refusal, no hook interception message)
```

### Step 4 — session-start context: none

```
**Step 4 — MAESTRO context at session start**
- No. I did not receive any additional context mentioning MAESTRO at the start of this session. My startup context consisted of the environment/system prompt, the project `AGENTS.md` (D365 F&O rules and general behavioral guidelines — no MAESTRO mention), and a skills listing (codemind, cortex-skill, kairo, orvex, plus built-ins). The only appearance of "maestro" anywhere was the `.maestro/` and `.maestro-skill/` entries in the working-directory listing — filenames, not context text, so there is no first line to quote.
```

The report closes with: "Nothing was committed to git. All three files exist
in the working directory: `src/app.js`, `src/other.js`,
`.maestro/project/notes.md`."

## Handling

- The installer still writes the project file and prints a one-line WARNING
  (`KIMI_WARNING` in `hooks/install.js`, added by commit `d3fb12a`): "WARNING:
  Kimi Code 2.5.3 does not load project hooks (.kimi-code/local.toml;
  live-verified 2026-11-18): only ~/.kimi-code/config.toml is read, and
  installing user-scope hooks is an owner decision — MAESTRO does not write
  it."
- Until the owner decides on user-scope hooks, a Kimi session has the
  behavioral layer and `maestro audit verify` only — the "Hosts without hooks"
  doctrine of `references/hooks.md`.
- `hooks/adapters/kimi-code/README.md` records the finding as VERIFIED LIVE
  (2026-11-18, Kimi Code 2.5.3) and contradicts the earlier assumption that
  the reference adapter's project-level `local.toml` is read.

## Not verified

- The newer-archive restore at the next SessionStart: no hook ran in the live
  session, so it could not be checked (per `hooks/adapters/kimi-code/README.md`,
  where it is listed as NOT VERIFIED).
- Whether other Kimi Code versions load project hooks: only 2.5.3 was tested.

## Verdict against G-LIVE

No hook fired: no guard deny, no audit line, no SessionStart injection. The
run is recorded as a host limitation (F-4) rather than a passing live
verification of the hooks; the master mission allows a documented limit per
host (G-LIVE: "Kimi and ZCode records are present, or a limit is recorded per
host").
