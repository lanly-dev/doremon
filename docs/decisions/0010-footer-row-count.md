# 0010 The footer shows the open row count

- Date: 2026-12-11
- Status: superseded by 0011

## Context

A search, a Show choice or an expanded group changes how many rows a table
holds, but the footer only reported scan age and the scanner pass. The user had
to count rows to see a filter's effect.

## Decision

`updateRowCount` in `app.js` counts the rows in the active panel's `tbody`, or
the `li` items when the panel is a list, and writes `statusRows` in the footer.
Each table renderer, the list renderers and `setActiveTab` call it, so the
count follows filters, expansions and tab changes.

## Consequences

- The count is the visible row count, not the process total; the tab label
  still shows the process count.
- An expanded process group adds one row per member.
- Activity and Alerts report their list items as rows.
- A snapshot re-render keeps the count current, so no separate timer is needed.
