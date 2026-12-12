# 0017 Short headings for the narrow process columns

- Date: 2026-12-12
- Status: accepted

## Context

At medium widths, the ten-column Processes table leaves 6–9% of the row for
Threads, Procs and Window title. Their headings were cut: `THREADS` and
`PROCS` lost letters, and `WINDOW TITLE` showed only `WINDOW`.

## Decision

`index.html` uses shorter labels: `Thr`, `Proc` and `Title`. Each th has a
`title` tooltip with the full meaning. Between 601 and 860 px, `styles.css`
sets the Processes table headings to a 9 px font, 0.3 px letter spacing and
4 px side padding, so the short labels fit the 6–9% columns.

## Consequences

- The three headings read in full at medium widths.
- The full words appear only in the tooltips.
- Processes heading text is 0.5 px smaller and tighter between 601 and 860 px.
