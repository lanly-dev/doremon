# 0002 One alert row per process name

- Date: 2026-12-10 (records behavior added earlier)
- Status: accepted

## Context

The first group alert added a row at every crossing of the limit and toasted
each time. A process name that settled at 100 instances produced a wall of rows,
the table jumped on every count change, and a short bounce above the limit
notified again. The alert list was hard to scan and the saved preferences were
rewritten on every snapshot.

## Decision

All of this lives in `resources/js/app.js`; the tuning constants sit at the top.

- **One row per lowercase process name.** A rise over the limit opens an
  episode; later changes update that row in place. Dropping to the limit or
  below marks the row resolved; the next rise reopens it.
- **Quiet toasts.** A toast fires only when the count moves more than
  `GROUP_TOAST_STEP` (5) instances away from `toastedCount`. The first row of an
  episode toasts at once.
- **Episode vs lifetime.** `base` restarts at each rise. Peak, memory range and
  source paths cover the row's whole life and survive restarts. The count graph
  covers this session only.
- **Memory-only samples.** One sample per count change plus one every
  `GROUP_SAMPLE_HEARTBEAT_MS` (60 s) while the count holds, capped at
  `GROUP_SAMPLE_LIMIT` (120) points. The graph starts again after a restart.
- **Stable order.** Count changes do not move a row or change its timestamp;
  only a new episode sets `row.ts` and moves it to the top.
- **Coalesced saves.** Count-only changes defer the preference write by
  `PREFS_SAVE_DELAY_MS` (10 s); hide, quit and unload flush what is pending.
- **One unit for memory.** The range shows GB when its high end is at least
  1 GiB, otherwise MB, so both ends share a unit.
- **Source line.** The full path when every instance shares one; otherwise
  "source N paths in <shared folder>". Up to `GROUP_SOURCE_LIMIT` (12) paths are
  stored, while `sourceCount` keeps the true count.

## Consequences

- The table stays still during count churn and the alert list stays one row per
  name.
- A burst of count changes costs one write instead of one per snapshot.
- A restart loses the graph; the row's stored peak, memory range and source
  paths remain.
- Changing a threshold is a constant edit plus an update here, not a scattered
  search.
- The multi-path source line is covered by a unit test for the shared folder;
  the UI path for several folders is not exercised by a live group yet.
