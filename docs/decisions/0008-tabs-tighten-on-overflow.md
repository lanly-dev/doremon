# 0008 Tab controls move below when the row overflows

- Date: 2026-12-11
- Status: accepted

## Context

The tab row holds five buttons with their counts and a right-hand group of
filters. A filter chip makes the group wider, and at the minimum window width
the row runs past the edge. Cutting the button padding alone saved 40 px but
left the row over the edge; the filter group can move below the buttons.

## Decision

`fitTabs` in `app.js` removes `is-tight`, compares the row's `scrollWidth` with
its `clientWidth`, and sets `is-tight` when the content is wider. Under that
class, `styles.css` gives each button 6 px side padding and moves `.tabs-right`
to a second line with `flex-basis: 100%` and `justify-content: flex-end`, so the
chips and checkboxes sit at the right edge. The class is removed before the
measure, so the new layout does not hide the overflow. The check runs on each
filter render and on window resize.

## Consequences

- The buttons stay on the top line when they fit; the filter controls sit below
  and stay right-aligned.
- The row is taller when tight, so the table starts a little lower.
- The buttons keep their normal padding when the row fits.
- The check reads layout only on filter changes and resizes, not on every
  snapshot.
