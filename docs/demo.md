# Five-minute walkthrough

1. Start the stack and open [Last Call](http://127.0.0.1:8080) in two browser contexts. Use Alex and Sam. Open **Afterglow**, select **Last seat demo**, and click **Hold seat** at roughly the same time. One browser gets a two-minute countdown and the other gets a conflict. Refresh the winning browser to show its hold survives.
2. Confirm and open the booking receipt. Show the ticket ID once the receipt says **Ticket ready**. Demonstrate an identical confirmation replay against a fresh available seat with `node scripts/smoke.mjs`; the command asserts receipt equality.
3. Open another available seat. Stop the Ticket service with `docker compose -f deploy/compose/compose.yaml stop ticket` or `kubectl --context kind-lastcall -n lastcall scale deployment/ticket --replicas=0`. Confirm, show **Preparing ticket**, then restore the service. Run `python scripts/reconcile.py demo` (add `--kind` on Kubernetes).
4. Open [Grafana](http://127.0.0.1:3000/d/lastcall) and show successful confirmations, conflicts, queue growth, outbox age and recovery. For Compose, start monitoring first with `node scripts/local.mjs metrics`. Sign in with the local demo credentials `admin` and `lastcall-local`.
5. Open the [benchmark evidence](../evidence/benchmark.md). Explain the configured VUs, distinct identities that made authenticated progress, measured HTTP throughput and reconciliation result. The traffic driver runs outside the cluster on the same host through the loopback gateway port.

Browser and CLI races consume seats. Use another available seat or start with a new local database for repeat demonstrations.
