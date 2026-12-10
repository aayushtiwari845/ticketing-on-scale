# Benchmark evidence

The workload is a 70/20/10 mix by journey starts. Tests run through the loopback gateway from the Windows host, outside the single-node kind cluster. The benchmark targets 10,000 concurrent authenticated customers. The [runbook](../docs/runbook.md) includes the exact entry points for calibration, steady plateaus and independent arrival-rate testing.

| Experiment | Status |
| --- | --- |
| 100 authenticated contenders on one seat | 1 winner, 99 intentional conflicts, 1 durable booking. [Evidence](milestone-a.md) |
| Two browsers and ticket worker outage | Verified in Compose and in kind. |
| 10,000-customer target | Pending measurement. |

Raw runs live under `evidence/runs/<commit>/<run-id>/`, including warm-up and measured request data, local identity progress counts, environment and reconciliation. The runner refuses to overwrite an existing run folder.
