# 0013 Stat values shrink instead of wrapping

- Date: 2026-12-12
- Status: accepted

## Context

The stats row has six equal cards. At a narrow window width, the Memory value
`33.74 GB` no longer fit and the unit wrapped to a second line. The other
cards can overflow the same way.

## Decision

`fitStatValues` in `app.js` measures each `.stat-value` with
`white-space: nowrap` and lowers its font size one pixel at a time until the
value fits, with a floor of `STAT_FONT_FLOOR` (9 px). `renderStats` and the
window `resize` handler call it. The size is an inline style, so a wider
window restores the CSS size.

## Consequences

- A stat value stays on one line while the card is wide enough for 9 px text.
- Below the floor the value may wrap again; the floor keeps it readable.
- Only stat values change; labels keep their size and still ellipsize.
