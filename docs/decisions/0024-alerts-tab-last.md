# 0024 Alerts tab at the end of the tab row

- Date: 2026-12-16
- Status: accepted; the Profile tab label is renamed to Profiling by 0026

## Context

The tab row holds the data tabs and Alerts. Alerts holds unread notices and its
count badge, and should stay the final tab in the row. Adding the Profile tab
must keep that order.

## Decision

The tab row order is Ports, Processes, Apps, Activity, Profile, Alerts. The
Alerts tab stays last and keeps its unread count badge.

## Consequences

- Profile sits with the other data tabs, and Alerts is the final tab.
- No script uses tab positions: `document.querySelectorAll('.tab')` and
  `fitTabs` follow the DOM order.
- Carried by `resources/index.html`.
