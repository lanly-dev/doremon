# 0026 Profiling tab label

- Date: 2026-12-17
- Status: accepted

## Context

The tab records samples over time, but its label read `Profile`. The Processes
menu uses the action `Profile <name> memory` or `group`, so the tab name did not
match the view.

## Decision

The tab label is `Profiling`. The Help list entry uses the same name. The tab
keeps `data-tab="profile"`, `panel-profile` and the saved preference value
`profile`, so existing saved tabs and tab logic do not change.

Carried by `resources/index.html` (`data-tab="profile"`). `README.md` and
`docs/how-it-works.md` name the tab `Profiling`.

## Consequences

- The tab reads `Profiling`; tab order stays Ports, Processes, Apps, Activity,
  Profiling, Alerts.
- Internal ids, classes, functions and stored preferences still use `profile`.
- The longer label fits through the existing tab row shrink logic.
