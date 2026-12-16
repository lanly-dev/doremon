# 0023 Profile process groups and named menu items

- Date: 2026-12-16
- Status: accepted

## Context

The first profile view only allowed individual process rows, so a group of
processes with the same executable name needed several runs or an expanded row.
The fixed `Profile memory` menu item also did not say which process it would
profile. The Processes table already groups by executable name.

## Decision

A group row's menu item is `Profile <name> group`; a process row's item is
`Profile <name> memory`. Long labels truncate with an ellipsis and keep the full
text in the title. Group rows are focusable, so `ContextMenu` and Shift+F10 open
the group menu.

A group target sums the current processes with the same name as the group row.
The header reads `<name> group · N processes`; when none remain the run stops
with `Process ended` and keeps the graph. Group targets use the duration,
sampling, pause, Clear and chart rules of 0022.

Carried by `resources/js/app.js` (`openProcessMenu`, `openProfileForTarget`,
`profileTargetProcesses`, `profileTargetLabel`, `setProfileTarget`,
`groupRowHtml`), `resources/index.html` (`profileMenuItem`) and
`resources/styles.css`.

## Consequences

- Group membership follows the name across new and exited instances.
- Group rows join expanded process rows in the Tab order.
- Long names truncate in the menu; the title and Profile header show the full
  name.
- The 0022 rules that group rows have no profile action and that the menu item
  is the fixed `Profile memory` are superseded by this record.
