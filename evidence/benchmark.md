# Benchmark evidence · 10 December 2026

Tests ran on Windows through the kind gateway at `127.0.0.1:8080`. The Docker engine reported 20 logical CPUs and 12.39 GB of memory. The host reported 25.46 GB RAM and used the Balanced power plan. The load generator ran on the host outside kind. See the [protocol](../docs/benchmark-protocol.md) and [runbook](../docs/runbook.md).

## Calibration

| Driver | Configured VUs | Measured period | Authenticated progress | HTTP requests/s | Confirms/s | Peak generator RSS | Result |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| k6 1.5.0 | 100 | 60 s | 88 | 28.467 | 0.967 | 123 MB | Short calibration. Runtime gates passed and 71 bookings reconciled to 71 tickets. |
| k6 1.5.0 | 500 | 60 s | 420 | 142.8 | 4.217 | 378 MB | Short calibration. Runtime gates passed and the all-identities gate fell short. |

The peak RSS delta implies roughly 639 KB per added VU and 6.45 GB projected at 10,000 VUs. The 500-VU sample had 2.96 GB of host RAM available at its lowest reading. This motivated the Go driver. The projection is based on two measurements and does not establish capacity.

## Outbox change

With one Booking replica and 12,000 precommitted fixture events, the original serial confirm loop published 1,161 events in its first full minute. Publishing each claim on one channel before waiting for individual confirms increased the first-minute count to 3,616, from 19.35 to 60.27 events/s. The improved burst eventually reconciled 12,000 bookings to 12,000 tickets with zero discrepancies. This experiment isolated the relay with precommitted rows.

| Run | First-minute sample |
| --- | --- |
| Serial publisher | [Five-second buckets](samples/relay-before.json) |
| Pipelined publisher | [Five-second buckets](samples/relay-after.json) |

## Headline result

The 10,000-customer target remains pending measurement. Raw artifacts are generated under `evidence/runs/<commit>/<run-id>/`. Every executed stage uses its own fixture IDs, metrics, local progress log, reconciliation output and environment record. The runner refuses to overwrite a run folder.
