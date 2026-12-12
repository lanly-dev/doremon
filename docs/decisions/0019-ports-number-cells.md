# 0019 Ports numbers stay whole in narrow windows

- Date: 2026-12-12
- Status: accepted

## Context

At the minimum window width, the Ports table cut port numbers, PIDs and the
protocol: `1001` showed as `10...`, `4956` as `49...` and `udp` as `u...`.
The base 6% Proto column also cut `PROTO` and `udp`/`tcp` up to 860 px.

## Decision

At 860 px and narrower, `styles.css` gives `#panel-ports` table cells 6 px
side padding and a 9 px heading font with 4 px side padding. Port and PID
take 10% of the row each, Proto 9% and Address 18%.

## Consequences

- Port numbers up to 65535, five-digit PIDs and `udp`/`tcp` show in full from
  860 px down.
- The other Ports columns also get 8 px more room per cell.
- Address loses 5% of the row at these widths and truncates sooner; the other
  columns keep their widths.
