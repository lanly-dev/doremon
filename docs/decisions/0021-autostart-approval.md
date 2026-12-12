# 0021 Start with Windows honors the Task Manager switch

- Date: 2026-12-12
- Status: accepted

## Context

Task Manager and Settings turn a startup app off without removing its Run entry:
they write a 12-byte `StartupApproved` value. Doremon's status read only the Run
value, so a disabled Doremon still showed a tick in the tray. Its enable wrote
only the Run value, so it left the off switch in place and Windows still skipped
the app at sign-in.

## Decision

`native/autostart.ps1` reads
`HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run\Doremon`.
A missing value, or a first byte that is even, means the entry may start; an odd
first byte means it is off. Enable writes `02` with eleven zero bytes, the same
enabled value Task Manager writes. Disable removes both the Run value and the
approval value, because Doremon's off removes the entry itself.

The Windows scanner reads the same two values on every snapshot and emits
`A <0|1>`. `scanner.js` parses the line and `app.js` copies it into
`state.autostart`, so the tray tick follows a change made in Task Manager while
Doremon runs. The startup read remains as the initial value and as the place
that upgrades an old `--autostart`-less Run entry.

While monitoring is paused the scanner is stopped. `app.js` then polls the
same values through `autostart.js` `statusFast()` (`reg query`) every
`AUTOSTART_POLL_MS` (2s) and stops the poll on resume. `toggleAutostart()`
also reads the state before it flips, so a stale menu tick cannot send the
toggle the wrong way.

## Consequences

- Task Manager, Settings and Doremon now agree. Turning Doremon off in the tray
  removes the entry; turning it off in Task Manager keeps the entry and writes
  `03`. Either off can be reversed from the tray.
- The approval format is an internal Windows registry detail, not a public API.
  It is stable since Windows 8, but a future change could break the read; an
  absent approval value still leaves the Run entry working.
- `A` is Windows only. The POSIX scanner omits it, and the tray item is hidden
  on POSIX anyway.
- The scanner pays two small registry reads per snapshot. A missing or failed
  approval read is treated as allowed, like a missing value; the Run entry is
  still required, so the entry itself must exist.
- Pausing starts up to two short `reg` commands every 2s; resuming stops them. This is
  much cheaper than starting PowerShell for each check. If the fast read fails,
  the toggle falls back to the helper's full status read, and the paused poll
  keeps the last known tick.
- Carried by `resources/native/autostart.ps1` (`$approvalKey`, `$valueName`,
  `Test-ApprovalDisabled`, `Set-Approval`), `resources/native/scanner.ps1`
  (`$autostartValue`, `Get-AutostartState`), `resources/js/scanner.js`
  (`autostart`), `resources/js/app.js` (`buildSnapshot`, `startAutostartPoll`,
  `refreshAutostart`, `AUTOSTART_POLL_MS`), `resources/js/autostart.js`
  (`statusFast`) and the README's Start with Windows section.
