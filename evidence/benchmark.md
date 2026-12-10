# Benchmark evidence · 10 December 2026

Tests ran on a 14-core Intel Core i7-13650HX laptop running Windows 11 through the `kind` gateway at `127.0.0.1:8080`. The Docker engine reported 20 logical CPUs and 12.39 GB of memory. The host reported 25.46 GB RAM and used the Balanced power plan. The load generator ran on the host outside `kind`. One physical host and one node ran single-instance PostgreSQL 17.7 and RabbitMQ 4.2.9 containers. See the [protocol](../docs/benchmark-protocol.md) and [runbook](../docs/runbook.md).

## Calibration and generator cross-check

| Driver | Configured VUs | Measured period | Authenticated progress | HTTP requests/s | Confirms/s | Peak generator RSS | Result |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| k6 1.5.0 | 100 | 60 s | 88 | 28.467 | 0.967 | 123 MB | Short calibration. Runtime gates passed and 71 bookings reconciled to 71 tickets ([sample](samples/cal100.json)). |
| k6 1.5.0 | 500 | 60 s | 420 | 142.8 | 4.217 | 378 MB | Short calibration. Runtime gates passed; 60 s window too short for all 500 identities ([sample](samples/cal500-retry.json)). |
| Go driver | 100 | 60 s | 85 | 28.333 | 0.967 | 49 MB | Cross-check matched k6 within 0.14 req/s ([sample](samples/go100.json)). |
| Go driver | 500 | 60 s | 440 | 142.65 | 4.183 | 58.5 MB | Cross-check matched k6 within 0.15 req/s using 58.5 MB vs 378.3 MB RSS ([sample](samples/go500.json), [summary](samples/generator-crosscheck.json)). |
| k6 1.5.0 | 1,000 | 300 s | 1,000 | 285.223 | 8.0 | — | Passed all runtime and reconciliation gates: 2,548 bookings/tickets, 0 violations ([sample](samples/plateau1000.json)). |

The k6 100- and 500-VU RSS samples implied ~639 KB per added VU and ~6.45 GB projected at 10,000 VUs, while host available RAM dropped to 2.96 GB at 500 VUs. Switching closed-model concurrency stages to the compact Go HTTP driver kept generator peak RSS below 240 MB through 10,000 VUs while keeping k6 for fixed-rate sweeps.

## Evidence-based improvements

1. **Pipelined outbox publisher confirms:** On a 12,000-event precommitted history burst with one Booking replica, pipelining each 16-row claim on one RabbitMQ channel before waiting for confirms raised first-minute throughput from 1,161 to 3,616 events (19.35 to 60.27 events/s) and reconciled 12,000 bookings to 12,000 tickets with zero discrepancies ([before](samples/relay-before.json), [after](samples/relay-after.json), [drain](samples/relay-after-drain.json)).
2. **NGINX caching for public Catalog metadata:** At 7,500 Go VUs (`go-ramp-7500`), Catalog hit its 1000m CPU limit and `/api/events` p95 reached 1,600.6 ms (`/api/events/{id}` p95 1,612.3 ms). Adding short `Cache-Control` freshness on public Catalog responses and `proxy_cache` (`proxy_cache_lock on`, bypassed when `Authorization` is present, with live `/availability` still uncached on Booking) reduced `/api/events` p95 from **1,600.6 ms to 1.695 ms** and `/api/events/{id}` p95 from **1,612.3 ms to 1.731 ms** in the matched 7,500-VU probe ([before](samples/go-ramp-7500.json), [after](samples/cache7500.json)).
3. **Scaling Booking from 1 to 2 replicas:** With Catalog cached, the 10,000-VU probe on 1 Booking replica (`cache10000`) saturated Booking CPU (`1.000` core), queued up to 82 HikariCP connections, pushed `availability` p95 to 1,019.1 ms and `confirm` p95 to 1,073.8 ms, and aborted at 64.0 s (`477.3` req/s, `12.7` confirms/s; [sample](samples/cache10000.json)). Scaling Booking to 2 replicas behind `booking-peers` (`scale2-10000-probe`) reduced peak Booking CPU to `0.545`/`0.531` per pod with `0` pending HikariCP waits, cut `availability` p95 to **3.655 ms** and `confirm` p95 to **11.227 ms**, and raised sustained throughput to **2,854.2 HTTP req/s** and **79.9 confirms/s** ([sample](samples/scale2-10000-probe.json)).

## Closed-model concurrency progression (Go driver on kind)

| Run ID | Booking replicas | Target / min active VUs | Duration | Auth progress | HTTP req/s | Confirms/s | Peak in-flight | Availability p95 | Confirm p95 | Issuance p95 | Unexpected errors | Reconciled (drain) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| [go-ramp-2500](samples/go-ramp-2500.json) | 1 | 2,500 / 2,500 | 60 s | 2,119 | 713.25 | 20.033 | 43 | 4.91 ms | 85.53 ms | 346.0 ms | 0.0% | 1,721 / 1,721 (1.06 s) |
| [go-ramp-5000-full](samples/go-ramp-5000-full.json) | 1 | 5,000 / 5,000 | 300 s | 5,000 | 1,414.82 | 39.507 | 2,244 | 25.65 ms | 96.12 ms | 539.0 ms | 0.0163% | 12,881 / 12,881 (1.60 s) |
| [go-ramp-7500](samples/go-ramp-7500.json) | 1 | 7,500 / 7,500 | 60 s | 6,167 | 1,994.43 | 56.133 | 1,828 | 213.87 ms | 294.23 ms | 1,799.0 ms | 0.0% | 5,345 / 5,345 (1.44 s) |
| [cache7500](samples/cache7500.json) | 1 | 7,500 / 7,500 | 60 s | 6,343 | 2,139.08 | 59.783 | 252 | 35.90 ms | 91.72 ms | 482.0 ms | 0.0% | 5,579 / 5,579 (1.49 s) |
| [cache10000](samples/cache10000.json) | 1 | 10,000 / 10,000 | 64 s (abort) | 8,493 | 477.33 | 12.700 | 1,319 | 1,019.05 ms | 1,073.84 ms | 13,519.0 ms | 0.0029% | 6,640 / 6,640 (14.49 s) |
| [scale2-10000-probe](samples/scale2-10000-probe.json) | 2 | 10,000 / 10,000 | 60 s | 8,488 | 2,854.22 | 79.900 | 47 | 3.66 ms | 11.23 ms | 112.0 ms | 0.0% | 7,434 / 7,434 (1.29 s) |
| **[scale2-10000-full](samples/scale2-10000-full.json)** | **2** | **10,000 / 10,000** | **300 s** | **10,000** | **2,855.11** | **79.883** | **165** | **3.43 ms** | **16.87 ms** | **128.0 ms** | **0.0%** | **26,605 / 26,605 (1.86 s)** |
| [scale2-10000-repeat-1](samples/scale2-10000-repeat-1.json) | 2 | 10,000 / 10,000 | 113 s (abort) | 9,642 | 1,054.90 | 27.703 | 5,681 | 3.78 ms | 12.95 ms | 113.0 ms | 2.680% | 10,470 / 10,470 (1.48 s) |
| [scale2-10000-repeat-2](samples/scale2-10000-repeat-2.json) | 2 | 10,000 / 10,000 | 300 s | 9,999 | 2,855.22 | 79.897 | 75 | 3.25 ms | 15.80 ms | 124.0 ms | 0.0% | 26,605 / 26,605 (1.75 s) |

### 10,000-VU five-minute plateau detail (`scale2-10000-full`)

- **Throughput & concurrency:** All 10,000 workers stayed active (`min=10,000`, `max=10,000`), peak in-flight HTTP was 165, and all 10,000 distinct identities completed authenticated work across 856,534 measured requests (2,855.113 HTTP req/s; 978.467 completed journeys/s; 23,965 measured confirmations; 5,990 expected contested-seat 409 conflicts; 0 unexpected errors; 196.4 MB generator peak RSS).
- **Percentiles (p95 / p99):** `events` 1.59 / 3.74 ms, `detail` 1.60 / 3.80 ms, `availability` 3.43 / 6.23 ms, `bookings` 3.70 / 6.47 ms, `booking` 3.62 / 6.16 ms, `tickets` 3.46 / 5.79 ms, `hold` 15.62 / 36.37 ms, `confirm` 16.87 / 39.39 ms, `issuance` 128.0 / 194.0 ms.
- **Reconciliation & repeats:** Zero violations across all 26,605 total bookings and 26,605 tickets (`drainSeconds: 1.862`). In `scale2-10000-repeat-1`, a transient PostgreSQL checkpoint/pool saturation filled all 12 HikariCP connections (`78` waiting) on both Booking pods, timing out their `2s` DB-backed readiness probes simultaneously and draining `booking-peers` (`7,349` HTTP 502s, `1,119` 5s timeouts), though all 10,470 bookings still reconciled cleanly. `scale2-10000-repeat-2` sustained the full 300 s at 2,855.22 req/s with 0 errors and 26,605/26,605 reconciled, with 9,999/10,000 identities drawing an authenticated route in the 5-minute window.

## Independent k6 fixed-rate sweep, replica comparison, and Ticket outage

| Run ID | Booking replicas | Offered rate | Achieved journeys/s | Dropped iterations | HTTP req/s | Confirm p95 | Issuance p95 | Errors | Reconciled (drain) | Outcome |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| [fixed-80-one](samples/fixed-80-one.json) | 1 | 80/s | 78.50/s | 0 | 229.12 | 29.32 ms | 140.0 ms | 0.0% | 530 / 530 (1.06 s) | Passed all 10 gates. |
| [rate-150-one](samples/rate-150-one.json) | 1 | 150/s | 147.45/s | 0 | 429.58 | 18.69 ms | 130.0 ms | 0.0% | 978 / 978 (1.10 s) | Highest cleanly passing fixed rate on 1 replica. |
| [rate-150-two](samples/rate-150-two.json) | 2 | 150/s | 147.45/s | 0 | 429.60 | 22.03 ms | 115.0 ms | 0.0% | 978 / 978 (1.10 s) | Paired replica check: issuance p95 115 ms vs 130 ms. |
| [rate-220-one](samples/rate-220-one.json) | 1 | 220/s | 215.93/s | 0 | 629.67 | 22.89 ms | 139.0 ms | 0.0% | 1,426 / 1,426 (75.57 s) | Runtime/latency gates passed; failed 60 s `reconcile.py` drain wall-clock gate due to `kubectl exec` stall. |
| [fixed-ticket-outage](samples/fixed-ticket-outage.json) | 1 | 35/s (20 s Ticket outage) | 21.07/s | 0 | 69.24 | 230.09 ms | 2,358.0 ms (outage) | 4.06% (`tickets` 502/504) | 226 / 226 (75.80 s) | Separate outage test: Booking confirmed 182 measured / 226 total bookings while Ticket was scaled to 0; all 226 tickets reconciled after restart. |

## Verified résumé wording

> Sustained 10,000 concurrent simulated users at 2,855.1 HTTP requests/s for 5 minutes on a 14-core Intel Core i7-13650HX laptop (single-node kind, 2 Booking replicas, 1 PostgreSQL/RabbitMQ), with 0 duplicate bookings across 26,605 confirmations (23,965 in the 5-minute plateau) and 26,605 matching tickets.
