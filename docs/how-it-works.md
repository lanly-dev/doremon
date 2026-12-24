# How Doremon works

This page keeps the technical detail that does not belong in the README: how
the scanners run, what they emit, how a launch stays single, and what the build
and storage do at the edges.

## One long-lived scanner

Neutralino has no process or port enumeration API, so Doremon spawns **one**
helper process that streams snapshots, instead of running a tool on every
refresh (a PowerShell start-up alone costs about one second):

```
resources/native/scanner.ps1   # Windows: native process + socket passes, cmdlet fallbacks
resources/native/scanner.sh    # macOS/Linux: ps + lsof (ss fallback)
```

At launch the script is fetched from the app's resource server, written to the
temp directory (resources may live inside a bundle rather than on disk) and
started through `Neutralino.os.spawnProcess`. Its stdout is read incrementally
via the `spawnedProcess` event. If the helper dies, the app restarts it with
backoff and shows the error in the UI.

## Windows enumeration

The Windows scanner enumerates with two C# classes it compiles once at start-up
through `Add-Type`, instead of running cmdlets on every snapshot:

- **Processes** — `Process.GetProcesses()` gives every PID, name, working set
  and thread count. CPU time and image path come from `OpenProcess` with
  `PROCESS_QUERY_LIMITED_INFORMATION`, then `GetProcessTimes` and
  `QueryFullProcessImageName`; a process that denies even that access reports no
  path and zero CPU instead of failing the snapshot. On the same handle,
  `GetProcessMemoryInfo` (`PROCESS_MEMORY_COUNTERS_EX.PrivateUsage`) gives
  private bytes, `GetProcessHandleCount` gives the handle count and
  `GetGuiResources(handle, 0/1)` gives GDI and USER object counts. A process
  that denies the handle reports zero for those four metrics. Window titles come
  from one `EnumWindows` pass — the first visible, unowned top-level window per
  PID — and each executable's version resource is read once per scanner run and
  cached by path. The rule is the window owner, not the app package: a Store app's window
  can belong to `ApplicationFrameHost.exe`, so its Apps row carries that
  program's name and icon. The row name then carries a `· Store app` label,
  built in `app.js` from the `STORE_HOSTS` set; the small line keeps the window
  title. The Processes tab's Show menu reuses the same fields: a title makes a
  row an app; without one, a path under a root-level Windows folder, or no
  readable path, makes it a Windows process; the rest are background.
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
  enumeration per row. It reads `PrivateMemorySize64` and `HandleCount`, and
  reports zero for GDI and USER objects because `Get-Process` has no equivalent
  property.
- `Emit-CimSockets` walks `Get-NetTCPConnection` and `Get-NetUDPEndpoint`.

Fallback rows use the same stream protocol, so nothing downstream needs a
special case; only the slower cycle hints that one ran.

A port's identity is `proto|port|pid`, and multiple bind addresses for the same
socket (for example `127.0.0.1` and `0.0.0.0`) are merged into one row. A
process restart therefore shows up as one close event and one open event.

## Scanner stream protocol

The helper emits tab-separated lines, one snapshot at a time:

```
BEGIN <tsMs> <cores>
P <pid> <name> <cpuSeconds> <memBytes> <threads> <windowTitle> [<description> <company> <path> [<privateBytes> <handles> <gdi> <user>]]
I <path> <base64Png>
L <proto> <address> <port> <state> <pid>
M <processSource> <socketSource>
A <0|1>
END <tsMs>
```

`state` is `Listen`, `Bound` (UDP) or a TCP state such as `Established`.
`cpuSeconds` is cumulative CPU time, which the UI converts to a percentage.
The Windows scanner appends the executable's file description, company name and
path; the POSIX scanner leaves those fields empty, and the UI falls back to its
name-based descriptions. Windows P rows also append `privateBytes`,
`handles`, `gdi` and `user` after the path; `scanner.js` turns missing fields
into zero so POSIX rows and older streams still parse.

`I` carries the file icon of a windowed process's executable as a base64 PNG.
The Windows scanner sends one per path, once per run, using
`ExtractAssociatedIcon` from System.Drawing; the app keeps the image in memory
for the session. The POSIX scanner sends no `I` lines.

`M` names the passes behind the snapshot: `native` or `fallback` per pass on
Windows, `ps` plus the socket tool on POSIX. The status bar pairs it with the
age of the last snapshot and marks that amber once two intervals pass without a
new one, or red when no snapshot has arrived.

`A` is Windows only. It says whether the current user's `Doremon` Run entry
exists and is not turned off in Task Manager or Settings. A missing entry, or
an odd first byte in
`HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run\Doremon`,
reads as `0`; otherwise it is `1`. The app sets the tray tick from this line, so
the tick follows a change made in Task Manager while Doremon runs. POSIX
helpers send no `A` line. `native/autostart.ps1` writes the approval value when
the tray item is turned back on.

While monitoring is paused the scanner is stopped, so the app reads the same
Run and approval values with `reg query` every 2s and updates the tick from
that. A tray toggle also reads the state first, so a change made in Task
Manager cannot make the toggle go the wrong way.

The scanner can run on its own to see what the app sees:

```bash
# Windows
powershell -NoProfile -ExecutionPolicy Bypass -File resources/native/scanner.ps1 -Interval 2000

# macOS / Linux
sh resources/native/scanner.sh 2000
```

## Memory profile

The Profiling tab (Windows only) records four series for one target: private
bytes, handles, GDI objects and USER objects. Targets are an individual process
chosen with right-click → `Profile <name> memory` in Processes, or a process
group chosen with right-click → `Profile <name> group`. A group target sums
every current process with the same name as the group row, so the header reads
`<name> group · N processes` and new or exited instances join or leave the
totals on the next sample. Only one profile exists at a time; a new target stops
the current run and clears its samples.

Capture is wall-clock based. Duration is 1–1440 minutes (default 10); `1 day`
sets 1440 and disables the field until unchecked. Runs of up to 60 minutes take
one sample per snapshot; longer runs take one point per minute so a 24-hour run
holds at most 1440 points per metric. While monitoring is paused the scanner is
stopped, so no samples arrive, but time still passes; the resulting gap breaks
the graph line. Resuming continues capture if time remains. Hiding the window
does not stop capture because the page keeps running.

Stop freezes the graph, Clear removes the samples and returns to Ready, and
Start begins a new run with empty samples. When the duration ends the status
reads `Complete`; if the target process disappears, or no instance of a group
target remains, it reads `Process ended` and the graph stays visible. Samples
and target live only in memory, so a restart clears them. Protected processes
that deny the limited query handle report zero values. GDI/USER counts are zero
on the PowerShell fallback path. The four cards use the alert chart's line
helpers and styling with a taller 68px plot; dates are added to the time labels
and tooltips for long runs or those that cross midnight. The
`PROFILE_METRICS` table, `sampleProfile`, `renderProfile` and `wireProfileUi`
in `app.js` carry the rules. Context-menu support is in `procsBody` handlers;
process and group rows are focusable so the `ContextMenu` key and Shift+F10 can
open the same menu. Group rows carry `data-name`, individual rows carry
`data-pid`. The Profiling tab is hidden on POSIX, and a saved `profile` tab falls
back to Ports at start-up.

## Launch port

`neutralino.config.json` sets `port` to `0`, so Windows chooses a free port at
each launch. WebView2 rejects Chromium's restricted ports with
`ERR_UNSAFE_PORT`. If the app lands on one, the page never loads, so no tray
icon appears and the single-instance guard does not run. The `webviewArgs`
setting therefore adds `--explicitly-allowed-ports=` with every restricted
port from 1024 to 65535. Keep that list in step with Chromium's
`kRestrictedPorts`. Doremon loads only its own local pages with a one-time
token, not arbitrary sites.

## Tray icon recovery

Neutralino 6.10.0 handles the shell's `TaskbarCreated` message with its own
tray state in `lib/webview/webview.h`, separate from the state used by
`os.setTray` in `api/os/os.cpp`. That record is empty, so the handler cannot add
Doremon's icon again after Explorer restarts. `os.setTray` also only sends
`NIM_MODIFY`, which fails when the shell has lost the icon. Windows can drop the
icon on wake from sleep too.

`native/tray.ps1` finds the `Neutralinojs_webview` window owned by Doremon's
pid. It asks the shell with `Shell_NotifyIconGetRect` whether icon ID 1000 is
still present. When it is missing, the helper adds it with
`Shell_NotifyIcon(NIM_ADD)` using the current tray PNG and callback message
`WM_USER + 2`, the callback Neutralino's window procedure uses for the tray
menu. `tray.js` fetches the icon from the resource server and runs the helper
through `ScriptRunner`.

`ensureTrayIcon()` in `app.js` runs the helper on the first snapshot until one
run succeeds, when the Explorer pid changes, after a tick gap longer than
5 seconds (sleep or a frozen page), and on window show/focus/restore. Focus
checks are throttled to once per 10 seconds. The scanner reports Windows
process names without `.exe` (`explorer`), so the pid check matches both
`explorer` and `explorer.exe`. The helper does not write Windows registry
values. If Windows has put the icon in the hidden-icons overflow, the helper
leaves it there: only the user's taskbar setting can promote it.

## Hidden window and the bridge watchdog

Closing the window hides it, but the page keeps running. It probes the native
bridge every 30 seconds and reloads itself when the probe times out, because
Neutralino's webview client does not reconnect after its socket drops.

Windows can freeze a hidden WebView2 page after sleep. That stops those timers
and leaves the tray menu dead until the window is shown. The `webviewArgs`
setting under `modes.window` in `neutralino.config.json` therefore starts
WebView2 with `--disable-background-timer-throttling`,
`--disable-renderer-backgrounding` and
`--disable-features=IntensiveWakeUpThrottling`. Keep these flags: without them
the watchdog cannot run while the window is hidden, and a wake from sleep can
leave the tray unresponsive.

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

## Activity persistence

`state.events` holds the Activity log newest first and caps it at
`EVENT_LIMIT` (500). The first snapshot sets the listener baseline; listeners
already open at launch do not become open events. Later snapshots diff against
the previous listener map; `recordEvents` adds visible opens and closes, and
`buildSnapshot` saves once when either diff adds events.

`prefsPayload` stores the newest `EVENT_LIMIT` entries under `events`, each
with `ts`, `kind`, `proto`, `port`, `pid`, `name` and `addr`. `id` is a session
sequence and is not stored. `loadPrefs` skips malformed entries, keeps the
first `EVENT_LIMIT` valid items, assigns new ids and sets `eventCount` to the
loaded count before the first render. `Clear` empties the list, resets the
count and the hidden-UDP tally, and saves the empty list so the stored events
are removed too. Turning on `Hide UDP churn` also saves the filtered list. The
hidden-UDP tally is session-only.

## Unknown listener alerts

The Alerts header has an opt-in `Unknown listeners` toggle, saved as
`alertUnknown` in preferences and off by default. When it is on,
`checkUnknownListeners(opened, groups)` in `app.js` checks listener opens (TCP
listen or UDP bound) from each snapshot after the first. A listener qualifies
when its process group has no description, no company and no built-in
`GROUP_HINTS` entry — the same test as the `Unknown` filter (`isUnknownGroup`).
The first snapshot only sets the baseline, so ports already open at launch stay
quiet, like pinned ports.

New ports for one PID in the same snapshot become one alert with kind
`unknown`. Its body lists the protocols and ports, the PID and that process's
path, or `path unavailable`. It also raises a desktop notification. The alert
row persists like other alerts and is unread when the Alerts tab is not on
screen, so it raises the tab badge and tray dot. The check does not repeat
while the port stays open; a close and reopen counts as a new open. Turning
the toggle on does not alert for listeners that are already open.

## Preferences storage

Preferences, alert history and the newest Activity events live in a `.storage`
folder beside the executable, so a copy in a new folder starts with the default
settings. That folder must be writable. If the file cannot be opened or a save
fails, Doremon says so in the status bar and logs a warning in
`neutralinojs.log`. An existing file that cannot be opened is left untouched,
and saving pauses for that session so defaults cannot replace it; restart
Doremon after fixing the file. Unusable JSON only gets a log entry; the next
save replaces it with the defaults.

## Build

`npm run build` fetches the Neutralino binaries with `neu update` when they are
missing, runs `neu build --release --embed-resources`, then lists what actually
landed in `dist/`. The resources are packed inside the executable, so the build
produces a single file with no `resources.neu` to keep beside it: copy
`dist/doremon/doremon-win_x64.exe` anywhere and run it. Quit any running Doremon
first, because the build overwrites `dist/` while the app holds those files.
Flags: `--clean` wipes `dist/` first, `--no-update` never touches `bin/`.

`neu` copies every platform binary and also bundles all of them into a ZIP. The
build deletes the other platforms and that ZIP, so on Windows `dist/` ends up
with just `doremon-win_x64.exe`.

## Release check

`npm run release-check` (`scripts/release-check.mjs`, Windows only) checks a
release build end to end. It stops when `git status --porcelain` is not empty,
so the footer stamp matches a commit. It runs `scripts/build.mjs --clean`, keeps
`dist/doremon/.storage` across the build, and checks `resources/js/build-info.json`
for the current commit with `dirty: false`.

It copies the exe to a temp folder so the saved preferences stay untouched,
starts it visible, and reads the footer label through Windows UI Automation.
The label must equal `v<version> · <short commit>`; then it hides the window.
Next it deletes icon ID 1000 with `Shell_NotifyIcon(NIM_DELETE)`, runs
`resources/native/tray.ps1` with the tray PNG, and expects
`Shell_NotifyIconGetRect` to find the icon again. A tray mod or shell cache can
still answer for the deleted icon; in that case the check runs the helper on a
fresh `Neutralinojs_webview` window with no icon and reports that fallback.
Quit a copy running from `dist/` first, because the build replaces it.
