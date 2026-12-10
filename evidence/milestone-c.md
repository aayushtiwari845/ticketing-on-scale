# Milestone C · 10 December 2026

- Created a fresh kind v0.31.0 cluster using Kubernetes v1.35.0, with the gateway mapped to `127.0.0.1:8080`.
- Built and loaded five application images tagged `cacc596f1ba7`. The seed pass verified 171 seats. Public smoke issued an owner-matched ticket.
- Both Playwright tests passed again through the kind gateway. The four demo bookings reconciled to four tickets with zero discrepancies.
- With two Booking replicas, the first controlled image rollout and rollback served 2,064 of 2,069 continuous availability requests ([before sample](samples/rollout-before.json)). Five requests returned HTTP 502, failing the zero-error rollout gate. Forward rollout took 23.7 seconds and rollback took 25.8 seconds. The PostgreSQL pod was replaced in 4.4 seconds. A previously issued ticket and its booking receipt were readable afterward.
- After adding a `preStop` shutdown delay (`sleep 5`) on Booking and ready-peer routing (`booking-peers`) at the NGINX gateway, rerunning the controlled rollout and rollback from `lastcall/booking:006a0efe75a3` to `lastcall/booking:bd49cfe2e7ee` and back served **1,815 of 1,815** continuous availability requests with **0 errors** ([after sample](samples/rollout-after.json)). Forward rollout took 22.4 seconds, rollback took 22.5 seconds, and the PostgreSQL pod restarted in 6.6 seconds with the persisted booking receipt and ticket readable afterward.

Reproduce with `node scripts/kind.mjs up`, Playwright with `TICKET_CONTROL=kind`, `python scripts/reconcile.py demo --kind`, and `node scripts/rollout.mjs <compatible-booking-image-sha>`.
