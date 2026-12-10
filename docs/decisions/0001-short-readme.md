# 0001 Keep the README short, record the rest in docs

- Date: 2026-12-10
- Status: accepted

## Context

The README grew to 431 lines and mixed the user quick start with internals:
the scanner's wire format, the C# enumeration, the pid file, the registry
entries and the storage edge cases. A reader who wanted to install and run the
app had to skip large blocks, and nothing recorded why a rule existed, so each
new session had to rediscover it from the code.

## Decision

- `README.md` covers what the app does, requirements, run and build, autostart,
  notification cleanup, the main actions table, a scanner overview, the layout,
  limitations and ideas. It links to this folder and stops there.
- `docs/how-it-works.md` holds the internals: scanner design, stream protocol,
  Windows enumeration, single instance, notification registration, storage and
  build edge cases.
- `docs/decisions/` holds one numbered record per design choice, using
  `TEMPLATE.md`. Old records are superseded by new ones, never rewritten.
- `AGENTS.md` tells future work to read these docs and update them in the same
  commit as a behavior change.

## Consequences

- Two places must stay in step. A behavior change is not done while
  `how-it-works.md` still describes the old behavior, or while a table in the
  README still lists a removed action.
- Internals stay discoverable without bloating the front page.
- The reason behind a rule survives the chat that produced it and can be
  checked later. Reviews can point at a record instead of an argument.
