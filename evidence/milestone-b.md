# Milestone B · 10 December 2026

- Compose built the five application images and verified 171 matching fixture seats.
- Gateway smoke returned an owner-matched ticket for a durable booking. Sample issuance took 307 ms.
- Playwright passed a two-context seat race, hold refresh, confirmation and ticket retrieval. The stopped-worker test confirmed the booking during the outage, displayed **Preparing ticket**, then retrieved exactly one ticket after restart.
- A PostgreSQL/RabbitMQ Testcontainers test committed a ticket, closed the unacknowledged channel, observed broker redelivery, and published a duplicate. The database retained one ticket and one inbox row. Invalid JSON reached the dead-letter queue.
- After five demo bookings, reconciliation reported five tickets and zero discrepancies. This mixed sample includes a deliberate outage, with a maximum-quantile ticket lag of about 12.47 s.

Reproduce with `node scripts/local.mjs up`, `node scripts/smoke.mjs`, and `npm --prefix web test` with `TICKET_CONTROL=compose`. Run `python scripts/reconcile.py demo` afterward.
