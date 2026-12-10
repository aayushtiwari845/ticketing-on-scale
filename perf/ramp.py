"""Run ascending closed-model stages and stop when the deployment or host reaches a gate."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import sys

import psutil

ROOT = Path(__file__).resolve().parents[1]
STAGES = (2500, 5000, 7500, 10000)

def run_stage(name, users, duration, args):
    warm = 40 if users < 7500 else 55
    # The observed journey pace was about 0.1 starts/s per worker. Seed with 2x the implied fresh bookings.
    sections = max(80, int(2 * users * 0.10 * (duration + warm) * .08 / 288) + 1)
    subprocess.run([sys.executable, "perf/run.py", name, "--kind", "--vus", str(users),
                    "--warm", str(warm), "--measure", str(duration), "--sections", str(sections),
                    "--go-driver", args.go_driver], cwd=ROOT, check=False)
    reports = list((ROOT / "evidence" / "runs").glob(f"*/{name}/summary.json"))
    if len(reports) != 1:
        raise SystemExit(f"Expected exactly one report for {name}, got {len(reports)}")
    return json.loads(reports[0].read_text(encoding="utf-8"))

def runtime_passed(summary):
    required = ("driverExitZero", "fullMeasurement", "activePlateau", "confirmationsEachMinute", "unexpectedErrorsUnderOnePercent",
                "freshInventoryAvailable", "routeAndTicketP95", "zeroDroppedIterations", "reconciliationAndDrain")
    return all(summary["checks"].get(check, False) for check in required)

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("prefix", help="A fresh prefix for the set of measured stages")
    parser.add_argument("--go-driver", required=True)
    parser.add_argument("--max-vus", type=int, default=10000, choices=STAGES)
    parser.add_argument("--repeat", type=int, default=0, choices=(0, 1, 2), help="Repeat the best passing full plateau")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,40}", args.prefix):
        parser.error("Invalid run prefix")

    highest = None
    passing_full = None
    for users in (stage for stage in STAGES if stage <= args.max_vus):
        if psutil.virtual_memory().available < 1024 ** 3:
            print("Ramp stopped before the next stage because host available memory was below 1 GiB.", flush=True)
            break
        duration = 300 if users == args.max_vus else 60
        report = run_stage(f"{args.prefix}-{users}", users, duration, args)
        if not runtime_passed(report):
            print(f"Ramp stopped after a failed runtime gate at {users} users.", flush=True)
            break
        highest = users
        if report["passed"] and duration >= 300:
            passing_full = users
    if highest is not None and passing_full is None:
        result = run_stage(f"{args.prefix}-{highest}-full", highest, 300, args)
        passing_full = highest if result["passed"] else None
    if passing_full is None:
        raise SystemExit("No passing full-duration plateau in this ramp")
    for repeat in range(1, args.repeat + 1):
        result = run_stage(f"{args.prefix}-{passing_full}-repeat-{repeat}", passing_full, 300, args)
        if not result["passed"]:
            raise SystemExit("A repeated plateau failed")
    print(f"Highest passing full-duration plateau in this ramp: {passing_full} users")
