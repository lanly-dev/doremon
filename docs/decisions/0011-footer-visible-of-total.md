# 0011 The footer shows visible rows and the total

- Date: 2026-12-12
- Status: accepted

## Context

The footer showed only the visible row count. After a filter, a small number
said nothing about how many rows the filter hid, so its effect stayed unclear.

## Decision

Each table renderer calls `setRowTotal(panelId, total)`, which stores the
unfiltered total in the panel's `data-row-total`. `updateRowCount()` counts the
active panel's table rows or list items and writes `statusRows` as
`<visible> of <total> rows`, for example `12 of 170 rows`. When the two match,
it writes only the count. `render()`, `commitAlertChange()`, `init()` and
`setActiveTab()` call `updateRowCount()`. Ports uses the rows in the current
scope: listeners, or all sockets. Processes uses every group with its expanded
members. Apps uses every windowed program, one row per executable name.
Activity and Alerts have no filter total and keep the plain count.

## Consequences

- A search, a Show choice, the unknown filter or a PID click shows what it
  hides without a second count elsewhere.
- The Processes total counts table rows, not processes: a group is one row
  until the user expands it, so the total can differ from the tab count.
- A pinned port that is down appears only in the pinned view, so it is not in
  the Ports total; the footer then shows the visible count alone.
- Activity and Alerts report only their list items.
