# 0016 The Actions column shows both buttons

- Date: 2026-12-12
- Status: accepted; supersedes the Window title and Procs widths in 0015

## Context

In the ten-column Processes table, the Actions column had 16% of the row. At
601–860 px it was 96–138 px wide, and the Suspend and Kill buttons did not
fit side by side. The cell clipped them and showed an ellipsis.

## Decision

In `styles.css`, Actions takes 18% of the row. Procs drops from 7% to 6% and
Window title from 10% to 9%; these two widths replace the values in 0015.
The other widths stay as 0015 set them: Memory 11%, CPU 9%. Between 601 and
860 px, the action buttons use a 10 px font and 1 px 4 px padding, so both fit
in the narrower column. Below 601 px the six-column layout gives Actions 23%
and the normal button size.

## Consequences

- Both buttons show at every window width.
- The group count and window title columns lose width; long titles truncate
  sooner.
- The action buttons are 0.5 px smaller between 601 and 860 px.
