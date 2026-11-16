# Fixtures

Static inputs that tests copy into the temporary project created by
`mkProject()` (see `../helpers.js`). Fixtures are read-only inputs: tests never
mutate a fixture in place, and no CLI writes into this directory.

House rules for every test file in this repository:

- Run only inside temp dirs from `mkProject()` / `withHome()` — never in the
  real home directory, never directly in this repo.
- Reach the CLI only through `runCli()`; set `MAESTRO_HOME` only through the
  env object that `withHome()` hands over.
- Never invoke a real agent CLI and never touch the network; discovery and
  relay inputs come from fixture files instead.

Later phases add their fixtures next to this README, one subdirectory per
concern (for example `questions/*.md`, `contracts/*.md`, `fake-relay/*.js`,
`payloads/<host>/*.json`, `discovered-*.json`), owned by the phase that needs
them.
