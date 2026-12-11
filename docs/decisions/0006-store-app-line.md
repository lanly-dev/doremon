# 0006 A frame host row labels its Store app name

- Date: 2026-12-11
- Status: superseded by 0007

## Context

Windows can give a Store app its window through `ApplicationFrameHost.exe`.
The Apps row must name the program that owns the window, so the row reads
"ApplicationFrameHost". Its small line held only the window title, which looks
like a page title next to the host's name. A second line would give the table
two kinds of app row.

## Decision

The small line carries the Store app name with a label: `<window title> · Store
app`. `STORE_HOSTS` in `app.js` lists the host processes this applies to; today
that is `applicationframehost`. No other row changes. A host without a title
shows just `Store app`.

## Consequences

- The row keeps the owner's name and icon, so the table stays on one rule.
- The label is a fixed string, not a package lookup. It tells the reader that
  the title is an app name, not a document name.
- A host process with several Store windows still shows the longest title, so
  the label covers one of them.
