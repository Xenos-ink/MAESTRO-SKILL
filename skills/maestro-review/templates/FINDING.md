# F-NNN <short title>

## Summary

One paragraph: the problem in plain words and why it matters.

## Category

One of: Data leak, Secrets and keys, Silent errors, Errors that expose data, Security,
Performance, Bad engineering practices, Logic that breaks in a scenario. Use the exact
spelling above.

## Severity

critical | high | medium | low

## Where (file:line)

`path/to/file.ext:123`

## How it happens

The real path from the entry point to the defect, step by step, naming the functions and
the values involved. Replace any secret or personal value with `<REDACTED>`.

## Trigger scenario

The concrete input, state or sequence that makes it happen, and what the user or system
then sees. Not "under load"; the actual scenario.

## Impact

What breaks or leaks, for whom, and how bad it is. Name the data, the user, or the
operation that suffers.

## Evidence/proof

The decisive line(s) with any secret, credential, token or personal data replaced by
`<REDACTED>`, a short trace, or a local proof command and its output. For a secret, name
the key or field, its kind and its length; give the first 4 characters only for a long
machine token with a public prefix (`sk_`, `ghp_`, `AKIA`), and for a password, PIN or
personal data only the kind and length — never the value. Something another person can
check without trusting this file.

## Fix direction

The smallest correct change, and the constraint it must keep. Not a full patch; the line
the fix must follow. For a leaked secret, always include rotating it.

## Verification for the fix

The test or scenario that proves the problem is gone without weakening an existing test.
