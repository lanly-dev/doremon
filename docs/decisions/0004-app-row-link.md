# 0004 An Apps row opens that program in Processes

- Date: 2026-12-11
- Status: accepted

## Context

The Apps tab names a program and gives its totals, but the Processes tab holds
the individual processes with their PIDs, threads and actions. The views
already linked one way: a Processes row opens Ports with a PID filter. An app
row had no link, so going from an app to its processes meant typing the name
into the filter box.

## Decision

A click on an Apps row sets the name filter (`state.nameFilter`) to the group's
executable name, expands that group (`state.expandedGroups`) and opens the
Processes tab. The filter keeps only processes whose name matches the whole
name, ignoring case, so the table shows that program's processes and nothing
else. The group is expanded so its member rows are on screen.

The toolbar shows a chip (`#nameChip`, "App <name>") on Processes only, the one
table it filters, and a click on the chip clears it. The PID and name filters
are exclusive: setting one clears the other. Like the PID filter, the name
filter lasts for the session and is not saved.

Carried by `resources/js/app.js` (`setNameFilter`, `renderFilterChips`,
`renderProcesses`, the `data-app` attribute on an app row) and
`resources/index.html` (`#nameChip`, `#appsBody`).

## Consequences

- The filter matches the executable name exactly, not the display name or the
  window title, so an app row always opens a table with rows in it.
- Ports is not filtered by an app click. A user who wants the app's ports
  clicks one of its processes and gets the PID filter there.
- The two links do not conflict, because each clears the other's filter.
- The Apps table is empty on POSIX, so the link cannot be triggered there.
