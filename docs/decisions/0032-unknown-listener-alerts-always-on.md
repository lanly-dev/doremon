# 0032 Unknown listener alerts always on

- Date: 2026-12-23
- Status: accepted

## Context

Decision 0030 made unknown-listener alerts opt-in with an `Unknown listeners`
toggle in the Alerts header. The watch should run without a setting. The toggle
added a control, a preference and a rule for listeners already open when it
was turned on. The first snapshot already sets the baseline, so ports open at
launch stay quiet.

## Decision

Supersede 0030: remove the `Unknown listeners` toggle and the `alertUnknown`
preference. `checkUnknownListeners(opened, groups)` in
`resources/js/app.js` checks listener opens from each snapshot after the
first. The alert kind, body, per-PID grouping and baseline stay as defined in
0030.

## Consequences

- Existing installations get unknown-listener alerts after upgrade without a
  setting. A saved `alertUnknown` value is ignored; the next preferences save
  drops it.
- The Alerts header has only Clear. `README.md` and the in-app help describe
  the always-on alert; `docs/how-it-works.md` covers the check.
- 0030 stays as the record of the opt-in design and is marked superseded by
  0032.
