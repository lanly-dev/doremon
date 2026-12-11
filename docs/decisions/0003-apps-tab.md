# 0003 — The Apps tab lists programs with a window

## Context

The Processes tab groups every process by executable name, so it mixes the
programs a person is using with services, updaters and other background
helpers. There was no view of just the running programs. Windows already gives
each process one visible top-level window title through the scanner's
`EnumWindows` pass, so the UI can tell an app from a background process without
new enumeration code.

## Decision

An **app** is a process with a non-empty window title. The Apps tab groups those
processes by executable name, one row per name. The name has the group's
longest window title under it, and the row shows the process count, CPU,
memory and listening ports. It uses the same group totals, sorting and search
as Processes, so it adds no scanner fields. Programs without a visible window
stay in Processes only.

## Consequences

- A program whose window is hidden, minimised to the tray without a window, or
  has no title does not appear as an app. It is still in Processes.
- The POSIX scanner leaves window titles empty, so the Apps tab is empty there
  until a title source is added.
- Window titles are not unique or stable; they label a row, they do not
  identify it. The group name still comes from the executable.

Carried by `resources/js/app.js` (`appRows`, `renderApps`), `resources/index.html`
(`panel-apps`) and the README's Apps bullet.
