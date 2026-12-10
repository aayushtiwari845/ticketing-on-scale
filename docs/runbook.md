# Local runbook

Use Node 24, Python 3.12 or newer, Java 21, Git and Docker Desktop with Linux containers. Use the same shell (native PowerShell or WSL) for Docker, kubectl and kind. The commands below use `python` and `node`; use `python3` where that is your installed command.

| Task | Command |
| --- | --- |
| Bootstrap | `node scripts/keys.mjs` |
| Verify backend | `./mvnw -B -ntp verify` (PowerShell `.\mvnw.cmd -B -ntp verify`) |
| Start and seed Compose | `node scripts/local.mjs up` |
| Start kind | `node scripts/kind.mjs up` with kind v0.31.0 and kubectl available |
| Seed the demo | `python scripts/fixtures.py all` (add `--kind` for kind) |
| Run a public smoke test | `node scripts/smoke.mjs` |
| Race the last seat | `node scripts/credentials.mjs 100 && node scripts/race.mjs` |
| Reconcile after drain | `python scripts/reconcile.py demo` (add `--kind` for kind) |
| Start monitoring for Compose | `node scripts/local.mjs metrics` |
| Install load-driver helpers | `python -m pip install -r perf/requirements.txt` |
| Seed 12,000 load identities and booking histories | `node scripts/credentials.mjs && python perf/history.py --kind && python scripts/reconcile.py history --kind --drain 360 --min-bookings 12000` |
| Run a benchmark stage | `python perf/run.py baseline-100 --kind --vus 100 --warm 30 --measure 300` |
| Stop Compose | `node scripts/local.mjs down` |
| Delete the project kind cluster | `node scripts/kind.mjs down` |

Use a distinct benchmark run ID for each stage. Equivalent run IDs seed geometrically identical inventories with isolated IDs. Set `--sections` using measured journey starts/second × total stage seconds × 0.08, multiplied by a safety factor of at least 1.5, then divide by 288 fresh seats per section across the three shows. Warm-up spends seats too. Use `--k6 /path/to/k6` if k6 v1.5.0 is outside PATH. Open-loop stages also take `--rate` and use `--vus` for the generator’s available workers. Stop Compose before running kind.

Reconciliation reports missing, extra and duplicate records and returns nonzero for any violation. The morning after an incident, keep the raw evidence directory for the affected run. For replay, fix the delivery failure first. On kind use `kubectl --context kind-lastcall -n lastcall port-forward service/rabbit 5673:5672` in a separate terminal, then `python scripts/replay_ticket.py --limit 10`. On Compose the broker’s operator port is already bound to loopback. A poison message can dead-letter again after replay. The replay command waits for publisher confirmation before acknowledging the dead-letter delivery.

For the compact concurrency driver, install Go 1.26.12. Run this command from the repository root in PowerShell.

```powershell
go -C perf/go build -trimpath -o ../../.local/lastcall-load.exe .
```

On WSL, use this command.

```bash
go -C perf/go build -trimpath -o ../../.local/lastcall-load .
```

Select the binary with `--go-driver .local/lastcall-load.exe` (or `.local/lastcall-load` on WSL) when calling `perf/run.py`. The k6 driver remains the fixed-rate runner.

Both deployments target a single physical laptop and run one PostgreSQL and one RabbitMQ instance. The kind cluster has one node. No external publishing or paid service is required. The local demo issuer provides scripted Alex and Sam identities; deploy it only inside the local demo boundary.
