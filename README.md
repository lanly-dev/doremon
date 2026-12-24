# Doremon

A tray app that watches running processes and the ports they open, built with
[Neutralino.js](https://neutralino.js.org). It answers "who is listening on this
port, and when did that change?". Close the window and it keeps monitoring from
the system tray, where the menu shows a live port/process count.

Technical internals and
the decisions behind them live in [`docs/`](docs/README.md).

## What it does

- **Processes** — every process with PID, CPU %, memory, threads and window
  title. Processes are grouped by executable name: one row per name with the
  instance count, CPU, memory, ports and connections, which expands to the
  individual PIDs. Each group also shows the executable's publisher and file
  description, or a built-in description for protected Windows processes. The
  `Show` menu limits the list to apps, background processes or Windows
  processes: an app has a window, a Windows process runs from the Windows
  folder or has no readable path, and the rest are background. The `Unknown`
  toggle shows only groups with no publisher or description.
- **Apps** — one row per program with a visible window: its file icon, process
  count, CPU and memory totals, listening ports and the window title. Programs
  with no window stay in Processes.
- **Group alerts** — when a process name passes a limit (50 by default), Doremon
  adds one row per name to the Alerts tab and paints that group's count badge.
  The row follows the count; a new notification comes only when the count moves
  more than 5 from the last toast. A drop under the limit resolves the row, and
  the next rise reopens it. The row shows the group's memory range and source
  path (or the number of paths), and a click opens a count graph over this
  session; hover a point for its count and time. The limit is the `Alert over`
  field; `0` turns it off.
- **Unknown listener alerts** — turn on `Unknown listeners` in the Alerts
  header to get a notification and an alert row when a process with no
  publisher, description or built-in explanation starts listening. The first
  scan sets the baseline, so ports already open at launch stay quiet.
- **Alert center** — group, pinned-port and unknown-listener alerts are kept in
  the Alerts tab, newest first, and survive a restart. Unread ones mark the tab
  and the tray icon red until the Alerts tab is on screen.
- **Ports** — every listening TCP socket and bound UDP endpoint with its owner,
  PID and bind address.
- **Open/close tracking** — each snapshot is diffed against the previous one, so
  a port that appears or disappears becomes an event with a timestamp. The first
  snapshot sets the baseline. The newest 500 events are saved and restored after
  a restart, and **Clear** removes both the list and the saved copy. The
  **Hide UDP churn** toggle keeps UDP opens and closes out of the log.
- **Link between views** — click a process to see only its ports, or a port to
  filter by its PID. Click an app to open its processes in Processes. Click the
  chip to clear the filter.
- **Pinned ports** — star a port to get a desktop notification when it starts or
  stops listening, even while the window is hidden.
- **Process actions** — suspend, resume or kill a process after a confirmation;
  Doremon refuses to act on itself or on `System`/`Idle`.
- **Memory profile** — right-click a process row and choose
  `Profile <name> memory`, or a group row and choose `Profile <name> group` to
  add up every process with that name. The four graphs show private memory,
  handles, GDI objects and USER objects. Pick a Duration (1–1440 minutes) or
  tick `1 day`, then `Start`; `Clear` removes the samples. Runs over an hour
  sample once a minute.
- **Tray and single instance** — the tray menu opens the window, pauses
  monitoring, toggles autostart or quits. A second launch brings the running
  window back instead of starting a second monitor.

## Requirements

- Node.js (only to run the Neutralino CLI).
- **Windows**: PowerShell 5.1 or newer. This is the fully supported target.
- **macOS / Linux**: `lsof`, or `ss` as a fallback on Linux; best-effort, not yet
  run on a real machine.

## Run

```bash
npm run update   # fetch the Neutralino binaries + client library (neu update)
npm start        # launch the app (neu run)
```

DevTools are off by default. To inspect while developing:

```bash
npx --yes @neutralinojs/neu@latest run -- --window-enable-inspector
```

## Build

```bash
npm run build          # scripts/build.mjs -> dist/doremon/doremon-win_x64.exe
npm run release-check  # clean tree: build, footer label, tray check
```

`npm run release-check` needs a clean git tree. It builds, reads the footer
commit label from the running build, and tests that the tray helper adds a
missing icon.

The build embeds the resources, so the result is a single executable: copy it
anywhere and run it. Preferences and alert history live in a `.storage` folder
beside the executable, so keep that folder writable and expect a fresh copy to
start with default settings. Quit Doremon first; the build overwrites `dist/`.
Flags: `--clean` wipes `dist/` first, `--no-update` never touches `bin/`.

## Start with Windows

`Tray → Start with Windows` registers Doremon in the current user's Run key and
launches it hidden to the tray at sign-in. The item is ticked while the entry
exists and is allowed to start. If Task Manager or Settings turns Doremon off,
the tick clears; turn it on in the tray to allow it again. The tick stays in
step while monitoring is paused. Clicking a ticked item removes the entry. This
needs the packaged executable; under `neu run` the toggle refuses. A shortcut
in `shell:startup` works as well.

## Notifications

Clickable toasts need a per-user registration — a `doremon:` URL protocol, an
AppUserModelID entry and a Start-menu shortcut — created by the first
notification. To remove it, quit Doremon and run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File resources\native\notify.ps1 -Cleanup
```

## Using it

| Action | Result |
| --- | --- |
| Click a column header | Sort by that column (click again to reverse) |
| Type in the filter box | Filter by name, PID, port, address or state |
| Click a group header | Expand or collapse every process with that name |
| `Alert over` in Processes | Set the instance limit for a group alert; `0` turns it off |
| `Show` in Processes | Limit the list to apps, background processes or Windows processes |
| Click a group alert | Show or hide its count graph; hover a point for count and time |
| Click a process or port row | Show only that process's ports, or filter by the owning PID |
| Click an app row | Open Processes with only that program's processes |
| `☆` / `★` | Pin or unpin a port for open/close alerts |
| `Pinned` / `Unknown` toggles | Show only pinned ports / publisher-less groups |
| `Suspend` / `Resume` / `Kill` | Freeze, continue or terminate a process |
| Right-click a process or group row → `Profile <name> memory` / `group` | Open the Profiling tab for that process or group |
| Profiling `Start` / `Stop` / `Clear` | Record the four graphs for the chosen Duration; `1 day` sets 1440 and locks the field; `Clear` removes the samples |
| `All sockets` | Include established TCP connections, not just listeners |
| Close the window | Hide it; monitoring continues in the tray |

Refresh interval, tab, toggles, the alert limit, pins, filters, the newest 500
Activity events and the alert history — including each group row's count, peak,
memory range and source paths — persist through `Neutralino.storage`.

## How monitoring works

Neutralino has no process or port API, so Doremon runs one long-lived helper and
streams tab-separated snapshots from it: `resources/native/scanner.ps1` on
Windows, `scanner.sh` on macOS/Linux. On Windows the helper compiles C# once
(`Process.GetProcesses` and `OpenProcess` for CPU and paths,
`GetExtendedTcpTable`/`GetExtendedUdpTable` for sockets) and falls back to
cmdlets when that fails. The UI diffs each snapshot against the last one for the
open/close log. To run the scanner on its own:

```bash
powershell -NoProfile -ExecutionPolicy Bypass -File resources/native/scanner.ps1 -Interval 2000
```

Closing the window hides it but keeps the page running. A 30-second bridge
probe reloads the page when Neutralino's socket drops, and WebView2 flags in
`neutralino.config.json` stop Windows from freezing the hidden page.

Native access is limited in `neutralino.config.json` to `app.*`, `os.*`,
`window.*`, `storage.*`, `filesystem.*` and `debug.log`.

## Project layout

```
neutralino.config.json     # app id, window settings, permissions
resources/index.html       # UI shell
resources/styles.css       # palette and table styles
resources/js/app.js        # snapshot diffing, tables, tray menu, preferences
resources/js/scanner.js    # spawns the helper and parses its output
resources/js/actions.js    # kill/suspend/resume helper
resources/native/          # scanner + action scripts per platform
resources/icons/           # app + tray icons
```

## Limitations

- Protected processes and processes of other users need Doremon to run elevated.
- Suspended state is known only for processes this session touched.
- The group count graph lives in memory and starts empty after a restart. The
  Activity log keeps the newest 500 events, and the alert rows' peak, memory
  range and source paths are stored.
- Linux tray icons need an app-indicator library.
- The POSIX scanner is best-effort and not yet tested on macOS/Linux.
- Publisher and description come from the executable's version resource, not a
  verified signature; treat them as context and check the path.
- An app is recognised by its window title, so a program with a hidden or
  untitled window appears only in Processes.
- Some Store apps show as `ApplicationFrameHost.exe`, because that Windows
  program owns their window, not the app. The name then reads
  `ApplicationFrameHost · Store app`; the small line keeps the window title,
  and the icon is the frame host's.
- The `Show` split is a guess. A Microsoft tool outside the Windows folder
  counts as background, and a protected third-party process with no path
  counts as Windows.
- Profiles are Windows-only and live in memory; a restart clears them. An
  unreadable protected process reports zero values, and the fallback scanner
  reports zero GDI/USER objects.

## Ideas for later

- A `Restart as administrator` action.
- A per-process socket detail view.
- A network monitor: per-process upload and download rates with a small traffic
  graph, so a busy connection can be tied to the process using it.
- A CPU and GPU use graph over time, per process or for the whole machine, to
  show sustained load instead of one snapshot value.
- A tray submenu for pinned ports and a shortcut to suspend the top CPU user.
- Pinning `@neutralinojs/neu` and the Neutralino binaries to fixed versions.
