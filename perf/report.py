"""Summarize k6 JSON and per-user progress without sending identity labels to Prometheus."""
import argparse
from array import array
from collections import Counter, defaultdict
from datetime import datetime
import gzip
import json
import math
from pathlib import Path
import re

def timestamp(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()

def percentile(values, fraction):
    if not values:
        return None
    return round(values[math.ceil(len(values) * fraction) - 1], 3)

def summarize(folder):
    metadata = json.loads((folder / "environment.json").read_text(encoding="utf-8"))
    planned = metadata["measureSeconds"]
    skip = metadata["warmupSeconds"]
    failure = Counter()
    counts = defaultdict(Counter)
    observations = defaultdict(lambda: array("f"))
    min_vus, max_vus = None, 0
    windows = Counter()
    inflight = peak = 0
    first_start = last_measure = None
    first_measured = None
    raw = folder / "metrics.json.gz"
    progress = defaultdict(set)
    workers = set()
    started = set()
    scenario_start = None
    log = folder / "progress.log"
    for line in log.read_text(encoding="utf-8", errors="replace").splitlines() if log.is_file() else []:
        clock = re.search(r"\bscenario_start (\d+)\b", line)
        if clock:
            scenario_start = int(clock[1]) / 1000
        match = re.search(r"\bprogress (\d+) (synthetic-\d+)\b", line)
        if match:
            progress[int(match[1])].add(match[2])
        plateau = re.search(r"\bplateau (synthetic-\d+)\b", line)
        if plateau:
            workers.add(plateau[1])
        registered = re.search(r"\bstarted (synthetic-\d+)\b", line)
        if registered:
            started.add(registered[1])
    if not raw.is_file():
        return {"passed": False, "checks": {"rawMetricsAvailable": False},
                "measuredHTTPRequestsPerSecond": 0, "distinctAuthenticatedProgress": 0,
                "successfulConfirmationsPerSecond": 0}
    with gzip.open(raw, "rt", encoding="utf-8") as stream:
        for line in stream:
            item = json.loads(line)
            if item["type"] != "Point":
                continue
            metric, data = item["metric"], item["data"]
            tags, value = data.get("tags") or {}, data["value"]
            phase = tags.get("phase")
            if metric == "vus" and (scenario_start is not None or first_start is not None):
                second = timestamp(data["time"]) - (scenario_start or first_start)
                if skip + 1 <= second < skip + planned:
                    min_vus = int(value) if min_vus is None else min(min_vus, int(value))
                    max_vus = max(max_vus, int(value))
            if metric == "dropped_iterations":
                counts["all"]["dropped"] += int(value)
            if metric == "journey_starts":
                point_time = timestamp(data["time"])
                if first_start is None or point_time < first_start:
                    first_start = point_time
                counts[phase]["started:" + tags["journey"]] += int(value)
            if metric == "journey_completed":
                counts[phase]["completed:" + tags["journey"]] += int(value)
            if metric == "inflight_peak":
                peak = int(value)
            if metric == "request_started":
                inflight += int(value)
                if phase == "measured":
                    peak = max(peak, inflight)
            if metric == "request_finished":
                inflight = max(0, inflight - int(value))
                counts[phase]["requests"] += int(value)
                if phase == "measured":
                    point_time = timestamp(data["time"])
                    first_measured = point_time if first_measured is None else min(first_measured, point_time)
                    last_measure = point_time if last_measure is None else max(last_measure, point_time)
            if metric == "expected_conflict":
                counts[phase]["conflicts"] += int(value)
            if metric == "fresh_inventory_exhausted":
                counts[phase]["inventoryExhausted"] += int(value)
            if metric == "confirm_success":
                counts[phase]["confirmations"] += int(value)
                if phase == "measured" and first_measured is not None:
                    minute_start = scenario_start + skip if scenario_start else first_measured
                    minute = max(0, math.floor((timestamp(data["time"]) - minute_start) / 60))
                    windows[minute] += int(value)
            if metric == "unexpected_error" and value:
                counts[phase]["errors"] += 1
                if phase == "measured":
                    failure[tags["failure"]] += 1
            if phase == "measured" and metric == "route_latency":
                observations[(tags["route"], tags["outcome"])].append(value)
            if phase == "measured" and metric == "ticket_issuance_ms":
                observations[("issuance", "success")].append(value)
    routes = {}
    for (route, outcome), samples in observations.items():
        samples = sorted(samples)
        routes[route + "/" + outcome] = {"samples": len(samples), "p95Ms": percentile(samples, .95),
                                         "p99Ms": percentile(samples, .99)}
    target = metadata["targetVUs"]
    actual = (last_measure - first_measured) if first_measured is not None and last_measure is not None else 0
    stats = counts["measured"]
    totals = stats["requests"]
    requests_per_second = round(totals / planned, 3)
    error_rate = stats["errors"] / totals if totals else 1
    passing_latency = bool(routes) and all(row["p95Ms"] <= (5000 if route == "issuance/success" else
        750 if route.split("/")[0] in ("hold", "confirm") else 300)
        for route, row in routes.items() if route.endswith("/success"))
    identity_count = len(set().union(*progress.values()))
    reconcile_path = folder / "reconcile.json"
    reconciliation = json.loads(reconcile_path.read_text()) if reconcile_path.exists() and reconcile_path.stat().st_size else {}
    minutes = math.ceil(planned / 60)
    checks = {
        "driverExitZero": (folder / "k6-exit.txt").read_text().strip() == "0",
        "fullMeasurement": actual >= planned - 3,
        "successfulAuthenticatedProgress": identity_count == target if not metadata["rate"] else identity_count > 0,
        "activePlateau": min_vus == target if not metadata["rate"] else True,
        "confirmationsEachMinute": all(windows[minute] > 0 for minute in range(minutes)),
        "unexpectedErrorsUnderOnePercent": error_rate < 0.01,
        "freshInventoryAvailable": not stats["inventoryExhausted"],
        "routeAndTicketP95": passing_latency and "issuance/success" in routes,
        "zeroDroppedIterations": not counts["all"]["dropped"],
        "reconciliationAndDrain": reconciliation.get("passed", False) and
            reconciliation.get("drainSeconds", float("inf")) <= 60,
    }
    return {
        "passed": all(checks.values()),
        "checks": checks, "configuredVUs": target, "minimumSampledActiveVUs": min_vus, "maximumSampledActiveVUs": max_vus,
        "distinctStarted": len(started), "distinctEnteringPlateau": len(workers), "distinctAuthenticatedProgress": identity_count,
        "identitiesProgressingByMinute": {minute: len(progress[minute]) for minute in range(minutes)},
        "offeredJourneysPerSecond": metadata["rate"], "measuredWindowRequestSpanSeconds": round(actual, 3),
        "measuredHTTPRequestsPerSecond": requests_per_second,
        "successfulConfirmationsPerSecond": round(stats["confirmations"] / planned, 3),
        "completedJourneysPerSecond": round(sum(v for k, v in stats.items() if k.startswith("completed:")) / planned, 3),
        "peakInFlightHttp": peak, "peakInFlightApproximate": metadata.get("driver") != "go", "confirmationsByMinute": {m: windows[m] for m in range(minutes)},
        "unexpectedErrorRate": round(error_rate, 6), "errorsByClass": dict(failure), "counts": counts,
        "routeLatencies": routes, "reconciliation": reconciliation,
    }

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    args = parser.parse_args()
    print(json.dumps(summarize(args.folder), indent=2, sort_keys=True))
