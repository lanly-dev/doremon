# 0007 A frame host label sits on the row name

- Date: 2026-12-11
- Status: accepted

## Context

Record 0006 put the Store app label on the small line under the row name:
`<window title> · Store app`. The name itself said only "ApplicationFrameHost".
The label looked like part of the window title, and the name still gave no hint
that the process is a Store app host.

## Decision

The label follows the row name: `ApplicationFrameHost · Store app`. The small
line keeps the window title, or the usual executable details when the window
has no title. `STORE_HOSTS` in `app.js` lists the host processes this applies
to; today that is `applicationframehost`. `appRowHtml` builds the name with
`rowName`. No other row changes.

## Consequences

- The name tells the reader why the row is a frame host, and the small line
  still names the app window.
- The label is a fixed string, not a package lookup.
- A long host name uses more of the name column; the name still ends in an
  ellipsis when the column is narrow.
- Record 0006 is superseded.
