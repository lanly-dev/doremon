# 0015 Numeric cells keep their values whole

- Date: 2026-12-12
- Status: accepted; the Window title and Procs widths are superseded by 0016

## Context

Between 601 and 860 px, the Processes table shows all ten columns. Memory and
CPU had 8% of the row, so values such as `5.74 GB` and `100.00%` ended in an
ellipsis. A wider window fixed it, but the default window is narrower.

## Decision

In `styles.css`, Memory takes 11% of the Process row and CPU 9%. Window title
and Procs gave up the space: Window title 10% (superseded by 0016: 9%) and
Procs 7% (superseded by 0016: 6%). Between 601 and 860 px, `#panel-processes
.grid td.num` uses a 10 px font and 4 px side padding, so the shorter room
still fits the value.
Below 601 px the six-column layout applies, and above 860 px the larger
columns fit the normal font.

## Consequences

- Memory, CPU, PID, port and connection values show in full at every width.
- Window titles lose 5% of the row and truncate sooner.
- Headings of narrow columns such as `PORTS` can still ellipsize; this rule
  covers values, not headings.
