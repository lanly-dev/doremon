# 0030 Unknown listener alerts

- Date: 2026-12-23
- Status: superseded by 0032

## Context

Doremon already marks publisher-less process groups as Unknown and lets the
user filter for them. A new listener from such a process is the interesting
event: it can expose a port without an executable description or publisher to
vouch for it. Group alerts fire on process count, and pinned ports require
choosing each port in advance, so neither covers a new unknown listener.

The options were an always-on alert, a per-listener opt-in like pins, or one
toggle for all unknown listeners. Always-on alerts would surprise users and
create noise from existing listeners at launch.

## Decision

Add an opt-in `Unknown listeners` toggle in the Alerts tab header, stored as
`alertUnknown` in preferences (off by default). `checkUnknownListeners` in
`resources/js/app.js` runs on listener opens after the first snapshot and uses
the existing `isUnknownGroup` test, so the alert matches the `Unknown` filter
and includes no publisher, description or built-in `GROUP_HINTS` entry.

New ports (TCP listen or UDP bound) for one PID in the same snapshot become
one alert with kind `unknown`, listing protocols, ports, PID and the listening
process's path (or `path unavailable`). It uses the common `Notifier.show`,
`recordAlert` and `flashStatus` path, so it persists with the other alert
history and is unread when the Alerts tab is not on screen. The first snapshot
only sets the baseline, and turning the toggle on does not alert for listeners
already open.

## Consequences

- Users who want this watch must turn on `Unknown listeners`; existing
  installations keep their current behavior after upgrade.
- The alert uses version-resource metadata and built-in hints, not a signature
  check. Unknown names still need a path check, and a known name without
  readable metadata stays quiet.
- `ALERT_KINDS` lists the accepted alert kinds so `loadPrefs` keeps `unknown`
  instead of storing it back as `group`. A future kind must be added there.
- `README.md`, `resources/index.html` help text and `docs/how-it-works.md`
  describe the toggle and the baseline rule. A future change to the Unknown
  definition updates `isUnknownGroup` for both the filter and this alert.
