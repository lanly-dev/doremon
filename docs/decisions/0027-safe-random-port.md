# 0027 Safe random app port

- Date: 2026-12-21
- Status: accepted

## Context

`neutralino.config.json` sets `port` to `0`, so Windows chooses the local port.
WebView2 rejects Chromium's restricted ports with `ERR_UNSAFE_PORT`. On
2026-12-21 a launch picked 6566. The page never loaded, so no tray icon
appeared, the single-instance guard did not run, and the process stayed open on
the error page. A fixed port risks collisions with other programs.

## Decision

Keep the random port. In `modes.window.webviewArgs`, add
`--explicitly-allowed-ports=` with every restricted Chromium port from 1024 to
65535. `neutralino.config.json` holds the list.

## Consequences

- A random port loads the app and starts the tray and single-instance code.
- WebView2 allows those ports for navigation. Doremon loads only its own local
  pages with a one-time token.
- `docs/how-it-works.md` describes this under "Launch port". Keep the list in
  step with Chromium's `kRestrictedPorts`.
- Check: start a build with `--port=6566`; the scanner must start.
