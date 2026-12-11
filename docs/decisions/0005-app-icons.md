# 0005 App rows show the program's file icon

- Date: 2026-12-11
- Status: accepted

## Context

A list of executable names is slow to scan. Windows can give the same icon
Explorer shows for a file, and the scanner already reads each executable's
details by path, so the image can travel with the snapshot. There was no icon
source for a path that denies access or has no icon.

## Decision

The Windows scanner reads the icon of every executable path that belongs to a
process with a window title, using `ExtractAssociatedIcon` from System.Drawing
in `scanner.ps1`. It sends each image once per scanner run as
`I <path> <base64Png>`. The app stores it in `state.icons` by path for the
session (`buildSnapshot` in `app.js`). Each Apps row takes the icon of its first
member with a readable icon.

A path that gives no icon is cached as empty, so the scanner does not read it
again. The row then draws the plain `app-icon-empty` square.

## Consequences

- Only the first snapshot of a run carries the images; later snapshots carry
  none. A page reload starts a new scanner run and sends them again.
- The image keeps the size the file reports and is drawn at 16 px. It stays
  sharp on a high-DPI screen.
- Store apps show the `ApplicationFrameHost.exe` icon, not the app logo, because
  the window belongs to that host.
- The POSIX scanner sends no icons, so those rows always show the placeholder.
