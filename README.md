# Doremon

A tray app that watches running processes and the ports they open, built with
[Neutralino.js](https://neutralino.js.org). Think of it as a small task manager
that also answers "who is listening on this port, and when did that change?".

The window is optional: close it and Doremon keeps monitoring from the system
tray, where the menu shows a live port/process count.

![Doremon icon](resources/icons/appIcon.png)

The interface borrows the character's palette: a blue body for the header, a thin
red collar line under it, white surfaces for the tables, and bell yellow for
pinned ports and alerts. The app and tray icons are the same mark in miniature.

## What it does

- **Processes** — every process with PID, CPU %, memory, thread count and window
  title, sortable and filterable. CPU is computed from the delta of cumulative
  CPU time between snapshots, normalized by core count. Processes are grouped by
  executable name: one summary row carries the group's instance count, CPU,
  memory, threads, ports and connections, and expands to its individual PIDs —
  a name with a single instance is still a group with one child row. Groups
  start collapsed. Each group also carries a quiet second line from its
  executable's version details — publisher and file description, with the full
  path in the tooltip — so a surprising `svchost` or `msedgewebview2` group can
  be checked instead of guessed at. Protected Windows processes fall back to
  built-in descriptions. The `Unknown` toggle narrows the table to groups with
  no publisher, file description or built-in explanation.
- **Group alerts** — when one process name grows past a configurable number of
  instances (50 by default), Doremon adds one row per name to the Alerts tab
  and paints that group's count badge in the alert color. The row follows the
  count instead of adding a row at every crossing; another notification comes
  only when the count moves more than 5 instances from the last toast. A drop
  back under the limit marks the row resolved, and the next rise reopens it.
  The row shows the group's total memory range (lowest and highest since it
  opened) and its executable source, or how many paths when the instances come
  from several folders. Click it for a small count graph, and hover a point for
  its count and time. The graph covers this session, so it starts again after a
  restart. The limit is the `Alert over` field in the Processes toolbar; `0`
  turns the check off.
- **Alert center** — group and pinned-port alerts are kept in the Alerts tab,
  newest first by when each row opened, and survive a restart. Unread ones show
  a red count on the tab and turn the tray icon red; they are marked read only when the Alerts tab is
  actually on screen, so alerts raised while the window sits in the tray stay
  unread until it is shown. `Clear` empties the history.
- **Ports** — every listening TCP socket and bound UDP endpoint with the process
  that owns it, PID, bind address and how long it has been listening.
- **Open/close tracking** — each snapshot is diffed against the previous one, so a
  port that appears or disappears becomes an event with a timestamp, the port, the
  protocol and the owning process. This is the part a plain `netstat` run cannot
  show you. The **Hide UDP churn** toggle in the Activity header leaves UDP
  opens and closes out of the log (pinned ports and TCP events are always
  shown) and reports how many events it has hidden.
- **Tray menu** — status line (including how many pinned ports are down), open
  window, pause/resume monitoring, start with Windows, quit. The count portion
  refreshes every 30 seconds so the native menu is not rebuilt on every
  snapshot; state changes still update immediately. While monitoring is paused,
  the icon shows a pause badge in its top-right corner; an unread alert adds its
  red dot at the bottom-right. Closing the window hides it to the tray instead of
  quitting.
- **Single instance** — on Windows, starting Doremon while it is already
  running brings the existing window back, says so in a short prompt and exits,
  so two monitors never compete for the scanner, the tray icon or the pins. A
  start from the autostart entry exits quietly instead of prompting at logon.
- **Link between the two views** — click a process to see only the ports it owns;
  click a port to isolate its owner. An "All sockets" toggle adds established
  connections on top of listeners.
- **Process actions** — suspend, resume or kill a process straight from the table.
  Killing and suspending both ask for confirmation in a native dialog first, and
  Doremon refuses to act on itself or on `System`/`Idle` (PID 4/0).
- **Pinned ports** — star a port in the Ports table and Doremon raises a desktop
  notification whenever that port starts or stops listening, whether or not the
  window is open. The `Pinned` filter shows only pinned ports and keeps
  pinned-but-down ports visible, and pins are remembered across restarts. On
  Windows, clicking a notification brings the window back if it is hidden.

## Requirements

- Node.js (only to run the Neutralino CLI).
- **Windows**: built-in Windows PowerShell 5.1 or newer. This is the fully
  supported target.
- **macOS / Linux**: `lsof`, or `ss` as a fallback on Linux. The POSIX scanner is
  best-effort and has not been exercised on a real macOS/Linux machine yet.

## Run

```bash
npm run update   # fetch the Neutralino binaries + client library (neu update)
npm start        # launch the app (neu run)
```

Or with the CLI directly:

```bash
npm i -g @neutralinojs/neu
neu update
neu run
```

DevTools are off by default (`modes.window.enableInspector` in
`neutralino.config.json`), so a packaged build never opens them. To inspect while
developing, pass the internal flag through the CLI:

```bash
npx --yes @neutralinojs/neu@latest run -- --window-enable-inspector
```

## Build a distributable

```bash
npm run build          # scripts/build.mjs -> dist/doremon/doremon-win_x64.exe
```

`scripts/build.mjs` fetches the Neutralino binaries with `neu update` when they
are missing, runs `neu build --release --embed-resources`, then lists what
actually landed in `dist/`. The resources are packed inside the executable, so
the build produces a single file with no `resources.neu` to keep beside it: copy
`dist/doremon/doremon-win_x64.exe` anywhere and run it. Preferences and alert
history live in a `.storage` folder beside the executable, so a copy in a new
folder starts with the default settings. That folder must be writable. If the
file cannot be opened or a save fails, Doremon says so in the status bar and
logs a warning in `neutralinojs.log`. An existing file that cannot be opened is
left untouched, and saving pauses for that session so defaults cannot replace
it; restart Doremon after fixing the file. Unusable JSON only gets a log entry;
the next save replaces it with the defaults. Quit any running Doremon first,
because the build overwrites `dist/` while the app holds those files.
Flags: `--clean` wipes `dist/` first, `--no-update` never touches `bin/`.

`neu` copies every platform binary and also bundles all of them into a ZIP. The
build deletes the other platforms and that ZIP, so on Windows `dist/` ends up
with just `doremon-win_x64.exe`.

## Start with Windows

`Tray → Start with Windows` registers Doremon in the current user's Run key and
launches it with `--window-hidden --autostart`, so at sign-in it comes up in the
tray without showing a window. `--window-hidden` is Neutralino's own switch, not
an option Doremon parses: it makes the framework create the window hidden, the
same state as closing the window to the tray afterwards. `--autostart` is
Doremon's marker on that Run-key command: a start carrying it which finds a copy
already running exits quietly, while a manual start — even one that also uses
`--window-hidden` from a shortcut — still raises the running window and shows the
prompt. An entry for the running executable that predates `--autostart` is
upgraded in place at the next start, so an older install stops prompting at
logon without touching the toggle. The item is ticked while the entry exists and
removes it when clicked again; the state is read back from the registry at
start-up, so a change made outside the app is reflected too. This needs the
packaged executable — under `neu run` the toggle refuses, because the
development binary is not the app.

If you would rather not touch the registry, a shortcut in the per-user Startup
folder works as well: keep the executable in a permanent, writable folder (e.g.
`%LOCALAPPDATA%\Programs\Doremon\`, since `neutralinojs.log` is written beside
it), press `Win+R`, run `shell:startup`, and drop the shortcut into the folder
that opens. Startup entries are per user; `shell:common startup` (as
administrator) covers every account.

## Single instance

Two copies would fight over the scanner's per-app lock, the tray icon and the
saved pins, so every launch first checks whether Doremon is already running.

- The running copy records its pid in `.storage/instance` beside its
  preferences. A launch that finds no file, or its own pid (which is what a
  watchdog reload of the page looks like), claims the file and continues.
- A different pid is trusted only after `native/instance.ps1` confirms that
  process still exists and runs the same executable. A dead pid, or one Windows
  recycled for another program, is simply claimed by the new launch. The probe
  compares image paths and falls back to the image name when an elevated copy
  hides its path.
- A real duplicate hides its own window, calls `notify.ps1 -Raise` once to show
  and focus the running window — the same Win32 path a notification click uses —
  then shows the short `Doremon is already running.` prompt and exits. It never
  starts the scanner, a tray icon or notification setup.
- A launch carrying `--autostart`, which is what the Run key writes, exits
  silently instead. A manual start is never silenced, even when it also carries
  `--window-hidden`.
- Quit deletes the pid file when it still belongs to that process, so the next
  launch is immediate. A crash leaves the file behind and costs the next launch
  one probe.

If the probe itself fails, the launch continues and the failure is shown in the
status bar and recorded in Alerts, since a second copy may now be running. The
check is not an OS-level lock, so two launches within the same instant can both
claim the slot; and it is Windows-only.

## Notification registration

Windows only shows a clickable toast for an app that has an identity, so the
first notification Doremon raises registers three things for the current user:
the `doremon:` URL protocol, whose command carries the PID of the window to
raise; an `app.doremon` AppUserModelID entry with the display name and icon; and
a `Doremon.lnk` shortcut in the Start-menu Programs folder carrying that ID plus
a toast activator CLSID. Clicking the toast opens the protocol, which shows and
focuses the Doremon window that is already running, so no second copy starts.

If the setup fails, the status bar says `Clickable notification setup failed`
for the rest of the session and Doremon records a notice alert, so the Alerts
tab badge and the red tray icon carry it even while the window is hidden.
Clicking a notification may not bring the app back; restarting Doremon tries
the setup again. If the next session fails too, the stored notice is reused
with a fresh timestamp; it stays unread unless the Alerts tab is on screen.

The registration lives outside the app's own directory and is created
automatically, so it has a teardown:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File resources\native\notify.ps1 -Cleanup
```

`-Cleanup` removes the protocol key, the AppUserModelID key (and the container,
when -Setup created it and nothing else has registered there), the shortcut and
the helper copy in `%LOCALAPPDATA%\Doremon\native\`, with that folder and
`Doremon` above it once they are empty. It prints `OK` whether or not the pieces
were still present, so running it twice is harmless. Registration and teardown
are both per user. A packaged build runs its own copy of the helper from that
folder, so tear an installed app down by running the same switch against that
file: it removes the copy it is running from too. Quit Doremon first: a running
app rewrites that copy on its next notification, so cleaning up a running app
can leave the file behind. Toasts already in the Notification Center stop
activating once the protocol is gone.

## Using it

| Action | Result |
| --- | --- |
| Click a column header | Sort by that column (click again to reverse) |
| Type in the filter box | Filter the current table by name, PID, port, address or state |
| Click a group header | Expand or collapse every process with that name |
| `Alert over` in Processes | Set the instance limit for a group alert; `0` turns it off |
| Alerts tab | Read stored alerts; opening it in a visible window marks them read and clears the tray dot |
| Click a group alert | Show or hide its count graph; hover a point for its count and time |
| Click a process row | Show only that process's ports |
| Click a port row | Filter to the owning PID (click again to clear) |
| `☆` / `★` in the Ports table | Pin or unpin a port for open/close alerts |
| `Pinned` toggle | Show only pinned ports, including ones that are currently down |
| `Unknown` toggle | Show only process groups with no publisher, description or built-in explanation |
| `Suspend` / `Resume` | Freeze all threads of a process, or continue them |
| `Kill` | Terminate the process (confirmed first, then `SIGKILL`/`Stop-Process -Force`) |
| `All sockets` | Include established TCP connections, not just listeners |
| `Pause` | Stop the scanner (no polling while paused) |
| Close the window | Hides the window; monitoring continues in the tray |
| Tray → Start with Windows | Launch Doremon at sign-in, hidden to the tray |
| Tray → Quit | Stop the scanner and exit |

Refresh interval, tab, the "All sockets" toggle, the group alert limit, the
`Unknown` filter, the pinned ports and the alert history — including each group
row's count, peak, memory range and source paths — are persisted through
`Neutralino.storage`.

## How monitoring works

Neutralino has no process or port enumeration API, so Doremon runs **one**
long-lived helper process that streams snapshots, instead of spawning a tool on
every refresh (a PowerShell start-up alone costs ~1 second):

```
resources/native/scanner.ps1   # Windows: native process + socket passes, cmdlet fallbacks
resources/native/scanner.sh    # macOS/Linux: ps + lsof (ss fallback)
```

At launch the script is fetched from the app's resource server, written to the
temp directory (resources may live inside a bundle rather than on disk) and
started through `Neutralino.os.spawnProcess`. Its stdout is read incrementally
via the `spawnedProcess` event. If the helper dies, the app restarts it with
backoff and shows the error in the UI.

### Windows enumeration

The Windows scanner enumerates with two C# classes it compiles once at start-up
through `Add-Type`, instead of running cmdlets on every snapshot:

- **Processes** — `Process.GetProcesses()` gives every PID, name, working set and
  thread count. CPU time and image path come from `OpenProcess` with
  `PROCESS_QUERY_LIMITED_INFORMATION`, then `GetProcessTimes` and
  `QueryFullProcessImageName`; a process that denies even that access reports no
  path and zero CPU instead of failing the snapshot. Window titles come from one
  `EnumWindows` pass — the first visible, unowned top-level window per PID — and
  each executable's version resource is read once per scanner run and cached by
  path.
- **Sockets** — `GetExtendedTcpTable` and `GetExtendedUdpTable` from
  `iphlpapi.dll` return every socket with its owning PID, one call per table and
  address family, IPv4 and IPv6. The `NetTCPIP` cmdlets behind
  `Get-NetTCPConnection` spend roughly 500 ms of wall time and 65 ms of CPU per
  snapshot inside CIM; the extended tables answer the same question in a few
  milliseconds. A table that grows between its sizing call and the read is
  retried, and a table that still cannot be read in full fails the pass instead
  of returning a short list, because a missing socket would read as a closed
  port.

Both passes have a cmdlet fallback: for a host where the type cannot be
compiled, and for a cycle whose pass fails.

- `Emit-PsProcesses` walks `Get-Process`, paying a handle open and a window
  enumeration per row.
- `Emit-CimSockets` walks `Get-NetTCPConnection` and `Get-NetUDPEndpoint`.

Fallback rows use the same stream protocol, so nothing downstream needs a
special case; only the slower cycle hints that one ran.

A port's identity is `proto|port|pid`, and multiple bind addresses for the same
socket (for example `127.0.0.1` and `0.0.0.0`) are merged into one row. A process
restart therefore shows up as one close event and one open event.

### Scanner stream protocol

The helper emits tab-separated lines, one snapshot at a time:

```
BEGIN <tsMs> <cores>
P <pid> <name> <cpuSeconds> <memBytes> <threads> <windowTitle> [<description> <company> <path>]
L <proto> <address> <port> <state> <pid>
M <processSource> <socketSource>
END <tsMs>
```

`state` is `Listen`, `Bound` (UDP) or a TCP state such as `Established`.
`cpuSeconds` is cumulative CPU time, which the UI converts to a percentage.
The Windows scanner appends the executable's file description, company name and
path; the POSIX scanner leaves those fields empty, and the UI falls back to its
name-based descriptions.

`M` names the passes behind the snapshot: `native` or `fallback` per pass on
Windows, `ps` plus the socket tool on POSIX. The status bar pairs it with the
age of the last snapshot and marks that amber once two intervals pass without a
new one, or red when no snapshot has arrived.

You can run the scanner directly to see what the app sees:

```bash
# Windows
powershell -NoProfile -ExecutionPolicy Bypass -File resources/native/scanner.ps1 -Interval 2000

# macOS / Linux
sh resources/native/scanner.sh 2000
```

### Hidden window and the bridge watchdog

Closing the window hides it, but the page keeps running. It probes the native
bridge every 30 seconds and reloads itself when the probe times out, because
Neutralino's webview client does not reconnect after its socket drops.

Windows can freeze a hidden WebView2 page after sleep. That stops those timers
and leaves the tray menu dead until the window is shown. The `webviewArgs`
setting under `modes.window` in `neutralino.config.json` therefore starts
WebView2 with `--disable-background-timer-throttling`,
`--disable-renderer-backgrounding` and
`--disable-features=IntensiveWakeUpThrottling`.
Keep these flags: without them the watchdog cannot run while the window is
hidden, and a wake from sleep can leave the tray unresponsive.

## Project layout

```
neutralino.config.json     # app id, window/tray-friendly window settings, permissions
resources/index.html       # UI shell
resources/styles.css       # Doremon palette: blue body, red collar, bell yellow
resources/js/app.js        # snapshot diffing, tables, tray menu, preferences, actions UI
resources/js/scanner.js    # spawns the helper process and parses its output
resources/js/actions.js    # runs kill/suspend/resume through the action helper
resources/native/          # per-platform scanner + action scripts
resources/icons/           # app + tray icons
```

Native API access is limited in `neutralino.config.json` to
`app.*`, `os.*`, `window.*`, `storage.*`, `filesystem.*` and `debug.log`.

## Limitations

- Processes owned by another user, and protected system processes, need Doremon
  to run elevated. The failure is reported in the UI rather than hidden.
- Suspended state is only known for processes this app touched, for the current
  session: a process suspended elsewhere is not flagged, and badges reset on
  restart.
- A pin matches protocol + port and alerts on net state changes, so a service
  restarting under a new PID stays quiet while a real stop or start alerts. Pins
  and the alert history are stored.
- The event log lives in memory, so it starts empty on every launch. The count
  graph on a group alert is also kept in memory and starts again after a
  restart; the row's peak, memory range and source paths are stored.
- Linux tray icons depend on an app-indicator library being present.
- The POSIX scanners are syntactically checked and follow documented `ps`,
  `lsof` and `ss` output formats, but have not been run on macOS/Linux.
- Process publishers and descriptions come from the executable's version
  resource and path, not a verified digital signature. A name or version
  resource can be spoofed, so treat the line as context and check the path.

## Ideas for later

- Persisted port history, so the Activity log survives restarts and the
  watchdog's reload.
- An opt-in alert when a new publisher-less executable starts listening.
- A `Restart as administrator` action so protected processes and services can
  be inspected and controlled.
- A per-process socket detail view.
- A memory profile for a process or app: sample private bytes, handle count,
  GDI/USER objects and threads over time, and call out sustained growth without
  claiming a heap-level leak. Pointing the same profile at Doremon's own
  process tree, including its WebView2 helpers, would let the monitor check
  itself.
- A tray submenu listing pinned ports with their state, and a tray shortcut to
  suspend the current top CPU consumer.
- A look at why the WebView2 bridge occasionally drops, so the watchdog's
  reload is rare rather than only survivable.
- Pinning `@neutralinojs/neu` and the Neutralino binaries to fixed versions, so
  a build does not move under the project.
