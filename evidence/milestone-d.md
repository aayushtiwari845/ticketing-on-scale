# Milestone D · 10 December 2026

- The local Java 21 Maven verification passed five tests using PostgreSQL and RabbitMQ Testcontainers. The React production build, all five image builds and both browser checks passed.
- In kind, Prometheus reported Catalog, Booking, Ticket and RabbitMQ scrape targets healthy. Grafana returned a healthy database check on the separate loopback endpoint.
- The GitHub Actions workflow builds and tests on pull requests and deploys the exact SHA-tagged images into ephemeral kind on main. The verification workflow has a 28-minute timeout and uploads failure diagnostics for seven days. Hosted CI remains unverified because the repository has no remote.
- The public smoke check compares the original and replayed booking receipts, and requires exactly one owner-matched ticket for that booking.
