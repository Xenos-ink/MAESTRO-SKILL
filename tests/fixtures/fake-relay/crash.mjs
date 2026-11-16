#!/usr/bin/env node
// Fake relay: dies with exit 1 WITHOUT writing result.json — the shape of a
// relay killed outright (an aborted run per dispatch-and-poll.md: "a relay
// process that is gone without a result.json is an aborted run"). Same CLI as
// ok.mjs. Used by tests/dispatch.test.js: maestro must exit 1 and print the
// word INTERRUPTED instead of pretending the run completed.

process.stderr.write('fake-relay: crashing without writing result.json\n');
process.exit(1);
