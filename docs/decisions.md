# Architecture decisions

## Allocate and confirm within Booking

Booking owns the event-seat record, its hold, the booking and the outbox. When commands contend for a seat, a PostgreSQL row lock determines which command can proceed. The transaction reads the server clock after taking the lock and writes the idempotency result with the business change. PostgreSQL uniqueness on event/seat and hold protects the invariant even during retries.

## Deliver tickets asynchronously

Confirmation commits a receipt and outbox row before any broker operation. The relay uses a short database claim and publisher confirms. A relay can resend an event if it dies after RabbitMQ accepts the message and before the database records publication. Ticket stores the event and issued ticket in one transaction and acknowledges after commit. The inbox and unique booking ID cover both repeated transport deliveries and duplicate events about one booking.

## Migrations and connection budget

Flyway serializes each database's migrations independently. For rolling deployments, use additive, backward-compatible migrations and keep the previous and current binary compatible with the migrated schema. Break schema changes into expand, migrate and contract releases. Perform large data changes as separate operations. Startup waits for Flyway and readiness checks database access. Liveness checks process health independently of PostgreSQL and RabbitMQ.

With one replica per application the configured pools permit at most 26 connections. Two Booking replicas allow 38 and a Booking rollout with one extra replica can momentarily allow 50. PostgreSQL is capped at 100 in kind. Keep spare connections for operations and recalculate the aggregate before changing replica counts.

## Tested revision

The first NGINX setup used its upstream name as the default Host header. Tomcat returned 400 to the public `/api/events` smoke request because that name contained an underscore. Passing the original HTTP host fixed the public path and allowed the same smoke journey to pass. The Playwright outage check also caught a heading that was exposed as a status node. Moving the live region to the enclosing element preserved the heading and the announcement.
