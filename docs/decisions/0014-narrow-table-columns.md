# 0014 Narrow windows show fewer process columns

- Date: 2026-12-12
- Status: accepted

## Context

The Processes table is fixed at the window width and has ten columns. Below
600 px, the columns shrunk to 40–90 px, so headings such as `MEMORY` and values
such as `1.44 GB` ended in an ellipsis. A horizontal scrollbar was rejected.

## Decision

At 600 px and narrower, `styles.css` hides the Threads, Conns, Procs and
Window title columns in `#panel-processes`. Procs repeats the count badge next
to the group name. The six remaining columns get wider shares of the row, and
the cell side padding in the Processes table drops from 10 px to 6 px. The
stats row uses shorter labels in `index.html`: Listening, Conns, CPU and
Events, each with a title tooltip that keeps the full meaning.

## Consequences

- The remaining columns show their headings and numeric values in full at the
  minimum window width. Long process names can still truncate.
- The hidden values are not visible below 600 px; a wider window shows all
  columns again.
- No horizontal scrollbar is needed.
