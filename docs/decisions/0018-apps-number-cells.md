# 0018 The Apps table keeps its numbers whole

- Date: 2026-12-12
- Status: accepted

## Context

At the minimum window width, the Apps table cut its CPU and Memory values:
`0.00%` showed as `0.0...` and `676.3 MB` as `676.3 ...`. The Processes table
already had a narrow-width fix; Apps did not.

## Decision

`styles.css` gives the Apps table the same treatment. Between 601 and 860 px,
`#panel-apps .grid td.num` uses a 10 px font and 4 px side padding. At 600 px
and narrower, the table uses 6 px side padding and wider numeric columns:
App 42%, Procs 12%, CPU 12%, Memory 20%, Ports 14%.

## Consequences

- CPU, memory, process and port values show in full at the minimum width.
- The App column loses 10% of the row; long app names and window titles
  truncate sooner.
- The Processes table rules are unchanged.
