# Benchmark protocol

## Setup and sample sizes

Use k6 1.5.0 on the host with 12,000 distinct signed synthetic subjects. Open [Prometheus](http://127.0.0.1:9090) to verify scraping before a run. The customer gateway uses the kind port mapping at `127.0.0.1:8080`. Stop any Compose instance beforehand. The generator tracks each identity's authenticated booking or account progress in a local file.

Run 100 and 500 VU calibrations, keeping warm-up and plateau separate. Use `python perf/review.py <100-run-folder> <500-run-folder>` to report sampled generator RSS and project the memory requirement for the next step. Then run independent fixtures at 1,000, 2,500, 5,000, 7,500 and 10,000 VUs. With the Go fallback, `python perf/ramp.py go-ramp --go-driver .local/lastcall-load.exe` runs the remaining stages, stops at the first failed runtime gate, and measures the highest remaining candidate for five minutes. For the strongest passing configuration, use at least 300 measured seconds and repeat on freshly seeded fixtures when resources permit. Progress counts are based on successful authenticated operations even though passive discovery requests are public. An active VU can be waiting through its 2–5 second think time. In-flight HTTP is a separate approximation from client request start/end samples.

Observe operating-system memory pressure, process use and transport errors as VUs increase. If the generator limits the experiment, preserve its last verified passing point. A compact Go generator and driver cross-check are warranted when the evidence identifies k6 as the limit. Keep all infrastructure and workload variables other than the tested change fixed for before/after comparisons.

## Independent fixed-rate runs

Use `--rate <journeys-per-second>` with a large enough worker reserve. Compare one and two Booking replicas with identical rate, fixture size, duration, workload seed and per-pod limits. Record dropped starts separately from HTTP failures. Stop on sustained threshold breaches, generator or host exhaustion, exhausted fresh inventory or any reconciliation failure. The planned thresholds are read p95 ≤ 300 ms, successful write p95 ≤ 750 ms, ticket issuance p95 ≤ 5 s, unexpected HTTP errors < 1%, no dropped starts for fixed rate, successful confirmations in every measured minute, and no discrepancies after a 60-second drain.

For a one-replica sample run `python perf/run.py rate150-one --kind --rate 150 --vus 1850 --warm 20 --measure 60`. Scale with `kubectl --context kind-lastcall -n lastcall scale deployment/booking --replicas=2`, wait for the rollout, and run the identical stage with run ID `rate150-two`. Scale back to one afterward.

The controlled Ticket outage uses `python perf/run.py ticket-outage --kind --rate 35 --vus 550 --warm 20 --measure 90 --ticket-outage-seconds 20`. The runner stops the worker after warm-up and restores it before reconciliation. The report keeps the normal-operation thresholds visible during this separate experiment.

During a separate moderate-load test, stop and restore the Ticket worker. Confirmations should continue, tickets may be delayed, and reconciliation must be clean after recovery. Label outage latency separately from the normal-operation thresholds.

## Evidence

A report is comparable when it names the images, replicas, machine, generator location, offered and achieved throughput, applied thresholds and failure classes. Keep raw results from failed stages alongside passing stages. Record a calibrated projection as a projection. The final concurrency claim uses the measured VU samples and distinct authenticated progress counts for the corresponding window.

[Grafana k6 large-test calibration](https://grafana.com/docs/k6/latest/testing-guides/running-large-tests/) · [Open and closed workload models](https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/open-vs-closed/)
