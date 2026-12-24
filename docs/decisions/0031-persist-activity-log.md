# 0031 Persist the Activity log

- Date: 2026-12-23
- Status: accepted

## Context

The Activity log showed port opens and closes only for the current run. A
restart, update or crash erased the recent history, so changes around that
restart could not be checked. A full history would grow without limit; a
separate file would add another storage path and cleanup rule.

## Decision

Keep the newest `EVENT_LIMIT` (500) Activity events in the preferences file
under `events`, newest first. Each entry stores `ts`, `kind`, `proto`, `port`,
`pid`, `name` and `addr`. `recordEvents` in `resources/js/app.js` caps the
list, and `buildSnapshot` saves once when either the closed or opened diff adds
visible events.

The first snapshot only sets the listener baseline, so restored events are not
mixed with open events for ports already listening at launch. `loadPrefs`
validates each saved entry and keeps the first 500 valid items. `Clear` resets
the list and hidden-UDP tally, then saves the empty list. Turning on
`Hide UDP churn` saves the filtered list. The hidden-UDP tally stays
session-only. The list renders every saved event, and the Events stat, tab
count and header read `state.events.length`.

## Consequences

- Activity history survives restarts, up to 500 events. Older events drop off
  the end, and `Clear` removes the stored copy as well as the visible rows.
- Preferences now hold up to 500 event records, and snapshots with visible
  events write the file once. Event history writes at once, while group alert
  count changes keep the deferred save path.
- Malformed or old saved entries are ignored. `README.md`, the in-app help and
  `docs/how-it-works.md` describe the change. To catch a regression, check the
  saved `events` array after a start, a restart and `Clear`.
