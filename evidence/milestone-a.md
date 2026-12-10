# Milestone A · 10 December 2026

| Check | Result |
| --- | --- |
| Booking Testcontainers suite against PostgreSQL 17.7 | Four tests passed. |
| Non-root Booking image served HTTP against Compose PostgreSQL | Built and ran with Java 21. |
| Simultaneous real HTTP commands using 100 distinct signed identities | One winner and 99 `SEAT_HELD` conflicts. |
| Confirmation response discarded and retried | Same receipt as an independent confirmation with a fresh key. |
| Database verification | One booking for `RACE-R01-C01`. |
| Wrong-owner receipt lookup | HTTP 404. |
| Confirm vs expiry and reclaim | Expired confirmation rejected, new owner confirmed successfully. |

Reproduce with `./mvnw -B -ntp -pl services/booking -am verify` and `node scripts/race.mjs` on an unsold demo seat. The race is a correctness test with a synchronized arrival.
