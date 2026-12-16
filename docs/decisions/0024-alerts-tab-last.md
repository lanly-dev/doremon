# 0024 Alerts tab at the end of the tab row

- Date: 2026-12-16
- Status: accepted

## Context

The Profile tab was added after Alerts, so Alerts stopped being the last tab.
Alerts holds unread notices and its count badge, and should be the final tab in
the row.

## Decision

The tab row order is Ports, Processes, Apps, Activity, Profile, Alerts. The
Alerts tab stays last and keeps its unread count badge. This replaces the
tab-order rule in 0022.

## Consequences

- Profile sits with the other data tabs, and Alerts is the final tab.
- No script uses tab positions: `document.querySelectorAll('.tab')` and
  `fitTabs` follow the DOM order.
- Carried by `resources/index.html`.
