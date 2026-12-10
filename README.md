# Last Call Tickets

Pick a seat for a live show, hold it for two minutes, confirm simulated checkout, and retrieve your ticket. Open a second browser as a different customer to compete for the same seat.

## Run the demo

With Docker Desktop using Linux containers, Node 24 and Python installed, run `node scripts/local.mjs up`. Open [Last Call](http://127.0.0.1:8080) and choose **Alex** or **Sam**. Run `node scripts/local.mjs down` to stop the stack.

See the [five-minute demo](docs/demo.md), [local commands](docs/runbook.md), and [measured benchmark evidence](evidence/benchmark.md).

<img src="docs/events.png" width="680" alt="Last Call event discovery running against the live stack">

## Architecture

```mermaid
flowchart LR
  Browser["React / TypeScript"] --> Gateway["NGINX gateway"]
  Driver["k6 / Go driver on host"] --> Gateway
  Gateway --> Catalog
  Gateway --> Booking
  Gateway --> Ticket
  Gateway --> Issuer["Local demo issuer"]
  Catalog --> CatalogDB[("Catalog DB")]
  Booking --> BookingDB[("Booking DB and outbox")]
  BookingDB --> Relay["Booking relay"]
  Relay --> Rabbit["RabbitMQ"]
  Rabbit --> Ticket
  Ticket --> TicketDB[("Ticket DB and inbox")]
```

Each Java 21 / Spring Boot service is independently deployable, owns its PostgreSQL database, and has its own migrations. [Architecture decisions](docs/decisions.md) · [OpenAPI contract](contracts/openapi.v1.json) · [Confirmation event](contracts/booking-confirmed.v1.schema.json)

## Verification

[Last-seat tests](evidence/milestone-a.md) · [Customer journey and delivery recovery](evidence/milestone-b.md) · [Kubernetes](evidence/milestone-c.md) · [Delivery and instrumentation](evidence/milestone-d.md) · [Benchmark report](evidence/benchmark.md) · [Milestones and remaining work](docs/backlog.md)

Verified headline run ([`scale2-10000-full`](evidence/samples/scale2-10000-full.json)): sustained 10,000 concurrent simulated users at 2,855.1 HTTP requests/s for 5 minutes on a 14-core i7-13650HX laptop (`kind`, 2 Booking replicas), with 0 duplicate bookings across 26,605 confirmations and 26,605 reconciled tickets.
