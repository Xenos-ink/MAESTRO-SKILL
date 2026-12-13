# UI detection and driving

UI means the running program. Detect the tools on this machine and in this project
before you classify or run a UI scenario; never assume one is installed.

## Detect

Run each probe from the project root. Record the result in `UI.md` even when it is
negative.

| Target | Probe | Usable when |
|---|---|---|
| Web (project-local driver) | `package.json` and the lockfile name `playwright`, `@playwright/test`, `puppeteer`, `cypress`, or `webdriverio`; `node_modules/.bin/<driver> --version`; `npx playwright --version` | the driver runs and, for Playwright, its browsers are installed (`npx playwright install --dry-run` or a first launch succeeds) |
| Web (host tool) | the host's browser tool, if the host exposes one | it opens the scenario's URL and can click, type and screenshot |
| Desktop | the host's desktop / computer-use tool | it can see the app window and click, type and screenshot |
| CLI / TUI | a shell; `expect` or a pty tool when installed (`expect -v`, `script -V`, `winpty --version`) | the command runs in the project and its output can be captured |
| API with a local server | the project's own server command; `curl` | the server starts locally with synthetic data |

A driver that is not installed is not a reason to run `npm install` on the user's
machine without asking. If installing it is part of the project's normal setup and the
owner already has it configured, use it; otherwise the scenario moves to Manual with
that reason.

## Drive

- **Isolation.** Use a fresh browser profile with no logged-in session for a web UI.
  Launch a desktop app with a throwaway profile or data directory, or a test build,
  never the user's real profile or data directory. If the scenario cannot run without
  the user's real profile or account, it is Manual. A real account is used only through
  a test account the owner provides for this run; its credential is never written into
  `UI.md`, the plan or a report.
- **Web.** Start the project's dev or test server on a local port with a disposable
  database and a fresh browser profile, open the scenario's path, perform the numbered
  steps literally, and assert on the visible state (text, role, URL). Save a screenshot
  at the decisive step and after the last step under `evidence/UI-S-NNN/`. Capture the
  console and page errors; a silent console error is part of the result.
- **Desktop.** Launch the built app with a throwaway profile or data directory (or the
  test build), wait for its main window, perform the steps with the desktop tool, and
  screenshot the decisive state. Read the app's log if it has one.
- **CLI / TUI.** Run the exact command from the scenario in the project directory,
  capture stdout, stderr and the exit code, and compare each with the scenario's exact
  expected result. For a TUI, drive it through the installed pty tool and capture the
  transcript.
- **Evidence.** Screenshots for web and desktop; transcript plus exit code plus files
  changed for a CLI; a log excerpt for a service. Redact any secret, token or personal
  value before the file is written; prefer synthetic data so there is nothing to
  redact.

## When a scenario cannot be driven

Move it to Manual at classification time (or after detection), and write the reason in
`TEST-PLAN.md` (`Category: Manual`), `UI.md` and `MANUAL.md`:

- no driver for the target and no host tool;
- the project cannot start locally without a credential or a paid third party;
- the scenario needs a real mailbox, SMS, phone, printer, payment or second device;
- the result needs a human judgement (visual taste, a native dialog, an OS prompt).

Then run `maestro testplan check` again. A scenario whose tool failed mid-run is
`blocked` in `REPORT.md` with the exact error; it is not silently moved to Manual
after the fact.
