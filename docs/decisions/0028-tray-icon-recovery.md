# 0028 Tray icon recovery

- Date: 2026-12-21
- Status: accepted

## Context

The port fix explains the error page, but a running Doremon can still lose its
tray icon. The original process started on Dec 17. Explorer restarted on Dec 20,
and the machine woke from sleep on Dec 21 before the icon was reported missing.
In Neutralino 6.10.0, `lib/tray/tray.h` is included in both `api/os/os.cpp` and
`lib/webview/webview.h`, so its static `nid`, `hwnd` and `hmenu` exist twice.
`tray_recreate()` in `webview.h` runs from the `TaskbarCreated` handler with an
empty record and cannot add Doremon's icon again. `os.setTray` only sends
`NIM_MODIFY`, which also fails when the icon is gone. Updating or patching
Neutralino was rejected; Doremon already uses short PowerShell helpers.

Windows 11 also stores icon state in
`HKCU\Control Panel\NotifyIconSettings` and can put an icon in the hidden-icons
overflow. Only the user's taskbar setting can promote it; an app must not write
that key.

## Decision

Add `resources/native/tray.ps1`. It finds the `Neutralinojs_webview` window
owned by the Doremon pid, calls `Shell_NotifyIconGetRect` for icon ID 1000, and
when that fails adds the icon with `Shell_NotifyIcon(NIM_ADD)` using the current
icon PNG and callback message `WM_USER + 2`. Neutralino's window procedure
already handles that callback for the tray menu.

`resources/js/tray.js` fetches the icon from the resource server and runs the
helper through `ScriptRunner`. `ensureTrayIcon()` in `app.js` calls it on the
first snapshot until one run succeeds, when Explorer's pid changes, after a
tick gap longer than 5 seconds, and on window show/focus/restore. Focus checks
are throttled to once per 10 seconds.

## Consequences

- The icon is added again after an Explorer restart, sleep/wake, a page reload
  or a start-up race, and the existing tray menu keeps working.
- The helper checks the icon on Doremon's own window, so another Neutralino app
  is never used. It changes no registry values and leaves an icon in the
  hidden-icons overflow where Windows put it.
- A failed run logs `Tray repair failed`; the next trigger retries it. It does
  not interrupt monitoring.
- `docs/how-it-works.md` describes this under "Tray icon recovery". Check:
  delete the icon of a running copy with `NIM_DELETE`, run
  `tray.ps1 -TargetPid <pid> -Icon64 <base64>`, and confirm
  `Shell_NotifyIconGetRect` succeeds again. To check the focus path, delete the
  icon, show the window and confirm the icon returns without a manual helper
  call.
