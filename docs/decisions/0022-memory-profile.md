# 0022 Memory profile view

- Date: 2026-12-16
- Status: accepted; the group-row and menu-label rules are superseded by 0023; the Doremon tree target is superseded by 0025; the Profile tab label is renamed to Profiling by 0026

## Context

Doremon showed each process's memory only as a live working-set number. A leak
in private memory, handles or GDI/USER objects had to be watched by hand, and
Doremon's own process tree had no single view. Task Manager shows current counts
but keeps no history. A button on every row would crowd Actions; a separate
window would add window management. A Profile tab leaves the table unchanged
and has room for controls and four graphs. Recording is an explicit Start/Stop
run, not continuous capture: a long profile costs memory, and a day-long run
needs a slower sample rate.

## Decision

The Profile tab is Windows-only and starts with an empty message and `Profile
Doremon`. On Windows, right-clicking a process row opens a one-item menu with
`Profile memory` (now named by 0023), and a group row opens the group item from
0023. The `ContextMenu` key or Shift+F10 opens the menu on a focused row; it
closes on blur, Escape, a click elsewhere or a choice.

Only one profile runs at a time; a new target stops the run and clears its
samples. Targets are a process, a process group, or the Doremon tree rooted at
`NL_PID` and joined through `ppid`. The header names the process and PID,
`<name> group · N processes`, or `Doremon process tree · N processes`.

Four cards show private memory, handles, GDI objects and USER objects: label,
current value, peak and a line graph. The y axis fits the samples with a margin;
one sample draws a flat line; gaps over three sample intervals break the line;
no samples show `Collecting samples…`. End labels use `HH:MM` with a date for
long runs or midnight crossing; a meta line shows start time, low–high range and
end time. Hover shows the nearest value and time. Memory uses `fmtBytes`; counts
use `fmtCount`.

Controls are Start/Stop, Duration (1–1440 minutes, default 10), `1 day`, Clear
and a status line. `1 day` sets 1440 and disables the field; unchecking restores
the previous value. While recording, Duration and `1 day` are locked and status
shows `Recording · m:ss left` (`h:mm:ss` from an hour up), with `· paused` when
monitoring is paused. Stop freezes the graph with `Stopped`; Start clears and
begins; Clear removes samples and returns to `Ready`. The wall-clock duration
ends capture with `Complete`; a missing target ends it with `Process ended` and
keeps the graph.

Runs up to 60 minutes sample once per snapshot; longer runs sample once per
minute, at most 1440 points. Pausing stops snapshots but not the countdown, so
the graph shows a gap; hiding the window does not stop capture. Samples and
target live only in memory; a restart clears them.

The Windows scanner appends `privateBytes`, `handles`, `gdi`, `user` and `ppid`
to `P` rows. `DoremonProcesses` reads the first four through the existing
`PROCESS_QUERY_LIMITED_INFORMATION` handle with `GetProcessMemoryInfo`
(`PROCESS_MEMORY_COUNTERS_EX.PrivateUsage`), `GetProcessHandleCount` and
`GetGuiResources(handle, 0/1)`. One toolhelp snapshot gives parent PIDs.
`Emit-PsProcesses` uses `PrivateMemorySize64`, `HandleCount` and a CIM parent
map, and reports zero GDI/USER counts. `scanner.js` defaults missing fields to
zero.

Carried by `resources/native/scanner.ps1`, `resources/js/scanner.js`,
`resources/js/app.js` (`state.profile`, `PROFILE_METRICS`,
`PROFILE_LONG_RUN_MIN`, `PROFILE_LONG_INTERVAL_MS`, `PROFILE_MAX_MINUTES`,
`sampleProfile`, `startProfile`, `stopProfile`, `renderProfile`,
`profileChartSvg`, `openProcessMenu`, `wireProfileUi`),
`resources/index.html` (`panel-profile`, `processMenu`) and
`resources/styles.css`.

## Consequences

- The Process table keeps its columns and actions; profiling does not persist.
- On POSIX the Profile tab is hidden; a saved `profile` tab falls back to Ports.
- A protected process that denies the handle reports zero for the four metrics;
  fallback rows report zero GDI/USER objects.
- The Doremon tree is a best-effort snapshot of parent links; a single-process
  target matches by PID, so PID reuse after exit is not distinguished.
- Samples stay in page memory: a 60-minute run at 1s holds up to 3600 points per
  metric; longer runs stay at or below 1440.
- The scanner reuses the existing handle for metrics and adds one toolhelp
  snapshot per report.
- Checks: scanner smoke run, `node --check`, packaged build and manual UI checks
  in the debug build; the project has no automated test suite.
