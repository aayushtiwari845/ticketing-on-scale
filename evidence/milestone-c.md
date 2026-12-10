# Milestone C · 10 December 2026

- Created a fresh kind v0.31.0 cluster using Kubernetes v1.35.0, with the gateway mapped to `127.0.0.1:8080`.
- Built and loaded five application images tagged `cacc596f1ba7`. The seed pass verified 171 seats. Public smoke issued an owner-matched ticket.
- Both Playwright tests passed again through the kind gateway. The four demo bookings reconciled to four tickets with zero discrepancies.
- With two Booking replicas, the first controlled image rollout and rollback served 2,064 of 2,069 continuous availability requests. Five requests returned HTTP 502, failing the zero-error rollout gate. Forward rollout took 23.7 seconds and rollback took 25.8 seconds. The PostgreSQL pod was replaced in 4.4 seconds. A previously issued ticket and its booking receipt were readable afterward.
- The repository adds a Booking shutdown delay and ready-peer routing at the gateway in response to the transient 502s.

Reproduce with `node scripts/kind.mjs up`, Playwright with `TICKET_CONTROL=kind`, `python scripts/reconcile.py demo --kind`, and `node scripts/rollout.mjs <compatible-booking-image-sha>`.
