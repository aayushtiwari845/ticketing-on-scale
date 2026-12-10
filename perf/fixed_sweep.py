"""Measure a fixed offered-rate sweep and compare one and two Booking replicas."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import sys

import psutil

ROOT = Path(__file__).resolve().parents[1]
KUBE = ["kubectl", "--context", "kind-lastcall", "-n", "lastcall"]

def run(args, suffix, rate, workers, outage=0):
    name = args.prefix + "-" + suffix
    command = [sys.executable, "perf/run.py", name, "--kind", "--rate", str(rate), "--vus", str(workers),
               "--warm", "20", "--measure", "90" if outage else "60", "--sections", "80", "--k6", args.k6]
    if outage:
        command.extend(("--ticket-outage-seconds", str(outage)))
    subprocess.run(command, cwd=ROOT, check=False)
    reports = list((ROOT / "evidence/runs").glob(f"*/{name}/summary.json"))
    if len(reports) != 1:
        raise SystemExit(f"Expected exactly one report for {name}, got {len(reports)}")
    return json.loads(reports[0].read_text(encoding="utf-8"))

def scale(replicas):
    subprocess.run([*KUBE, "scale", "deployment/booking", f"--replicas={replicas}"], cwd=ROOT, check=True)
    subprocess.run([*KUBE, "rollout", "status", "deployment/booking", "--timeout=120s"], cwd=ROOT, check=True)

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("prefix")
    parser.add_argument("--k6", default="k6")
    parser.add_argument("--rates", nargs="+", type=int, default=[80, 150, 220, 300])
    parser.add_argument("--replica-rate", default=150, type=int)
    parser.add_argument("--outage", action="store_true")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,40}", args.prefix) or any(not 1 <= rate <= 900 for rate in args.rates):
        parser.error("Invalid prefix or fixed rate")
    if args.replica_rate not in args.rates:
        parser.error("Choose a replica comparison rate from the sweep")
    original = subprocess.check_output([*KUBE, "get", "deployment/booking", "-o",
                                        "jsonpath={.spec.replicas}"], cwd=ROOT, text=True).strip()
    outcomes = {}
    comparison = None
    try:
        scale(1)
        for rate in args.rates:
            workers = rate * 12
            projected_peak = 123_000_000 + max(0, workers - 100) * 640_000
            if psutil.virtual_memory().available < projected_peak + 768 * 1024 ** 2:
                print(f"Generator memory gate stopped the fixed sweep before {rate} starts/s.", flush=True)
                break
            result = run(args, f"{rate}-one", rate, workers)
            outcomes[rate] = result
            if not result["passed"]:
                break
        if outcomes:
            comparison = args.replica_rate if args.replica_rate in outcomes else next(iter(outcomes))
            scale(2)
            paired = run(args, f"{comparison}-two", comparison, comparison * 12)
            print(json.dumps({"oneReplica": outcomes[comparison]["passed"], "twoReplicas": paired["passed"],
                             "offeredJourneysPerSecond": comparison}), flush=True)
        if args.outage:
            scale(1)
            result = run(args, "ticket-outage", 35, 550, outage=20)
            print(json.dumps({"outageReconciled": result.get("reconciliation", {}).get("passed", False),
                             "confirmationsByMinute": result.get("confirmationsByMinute")}), flush=True)
    finally:
        scale(int(original))
    print(json.dumps({"fixedRateGates": {rate: result["passed"] for rate, result in outcomes.items()}}))
