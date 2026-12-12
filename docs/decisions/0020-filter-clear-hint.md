# 0020 Filtered lists offer a clear link

- Date: 2026-12-12
- Status: accepted

## Context

A search, a PID or name chip, the Show choice or a toggle can leave a short or
empty table. A user who forgot the filter may think the data is gone.

## Decision

`index.html` adds a `Clear filter` link to each table's empty message and a
hint under the table when a filter leaves 1–7 rows; `SHORT_LIST_ROWS` (8)
sets that limit. `app.js` adds `hasActiveFilter()`, which reports a filter
that applies to the open table, and `clearFilters()`, which resets the
search, the PID and name chips, the Show choice, and the Unknown and Pinned
toggles. The hint and the empty link call it. All sockets is not a filter and
stays as set.

## Consequences

- A short or empty filtered list shows how to get back to all rows.
- Clearing filters does not change the tab, the sort or All sockets.
