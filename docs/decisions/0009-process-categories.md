# 0009 A Show menu splits Processes into three groups

- Date: 2026-12-11
- Status: accepted

## Context

Task Manager splits its process list into Apps, Background processes and
Windows processes. Doremon had one Processes list and a separate Apps tab, so a
user could not narrow Processes to the background or Windows groups.

## Decision

The Processes tab has a Show menu: All, Apps, Background, Windows. `app.js`
classifies each process. A non-empty window title makes it an app. Without a
title, a path under a folder named `Windows` at the drive root, or an empty
path, makes it a Windows process; every other no-title process is background.
The filter runs before grouping, so group counts hold only matching members.
`state.procCategory` carries the choice, and prefs store it. The menu shows
only on Processes.

## Consequences

- The split is a guess like Task Manager's. There is no package or signature
  lookup: a Microsoft tool outside the Windows folder counts as background,
  and a protected third-party process with no path counts as Windows.
- On POSIX there is no Windows folder; the Windows choice then holds only
  processes with no readable path.
- A name filter from an Apps row and a Show choice can apply together, so the
  list can be empty until one is cleared.
- Apps already had a tab with the same window-title rule; this menu applies it
  inside Processes.
