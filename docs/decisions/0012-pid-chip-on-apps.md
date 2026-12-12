# 0012 The PID chip also shows on Apps

- Date: 2026-12-12
- Status: accepted

## Context

Apps applies the PID filter: its rows come from `processRows()`, which drops
every process but the selected PID. The PID chip was hidden outside Ports and
Processes, so Apps could show a short list with no visible cause. The new
footer total made this clear: it could read `1 of 15 rows` while the control
that made the 1 was not on screen.

## Decision

`renderFilterChips` in `app.js` shows the `pidChip` on Apps as well as Ports
and Processes. The filter still applies to the Apps table, and a click on the
chip clears it as before. This replaces the rule that the chip is hidden
outside Ports and Processes.

## Consequences

- The Apps list can be narrowed to one process, with the PID and name on the
  chip and a visible way to clear it.
- The Apps total still counts every windowed program, so the footer shows the
  rows the filter hides, like `1 of 15 rows`.
- Ports and Processes keep the chip and the filter as before.
