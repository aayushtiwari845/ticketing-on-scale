"""Summarize generator memory and identify capacity gates from preserved run artifacts."""
import argparse
import json
from pathlib import Path

def measurement(folder):
    env = json.loads((folder / "environment.json").read_text(encoding="utf-8"))
    summary = json.loads((folder / "summary.json").read_text(encoding="utf-8"))
    samples = [json.loads(line) for line in (folder / "resources.jsonl").read_text(encoding="utf-8").splitlines()]
    rss = [sample["generatorRssBytes"] for sample in samples if "generatorRssBytes" in sample]
    return {
        "run": env["run"], "users": env["targetVUs"], "offered": env["rate"],
        "initialRssBytes": rss[0] if rss else None,
        "peakRssBytes": max(rss, default=None),
        "minimumHostAvailableBytes": min((sample["hostRamAvailableBytes"] for sample in samples), default=None),
        "peakHostCpuPercent": max((sample["hostCpuPercent"] for sample in samples), default=None),
        "confirmedPerSecond": summary["successfulConfirmationsPerSecond"],
        "httpPerSecond": summary["measuredHTTPRequestsPerSecond"],
        "gates": summary["checks"], "passed": summary["passed"],
    }

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runs", type=Path, nargs="+")
    parser.add_argument("--project", default=10000, type=int)
    args = parser.parse_args()
    rows = [measurement(folder) for folder in args.runs]
    calibration = sorted((row for row in rows if not row["offered"] and row["peakRssBytes"]), key=lambda row: row["users"])
    estimate = None
    if len(calibration) >= 2 and calibration[-1]["users"] > calibration[0]["users"]:
        low, high = calibration[0], calibration[-1]
        slope = max(0, (high["peakRssBytes"] - low["peakRssBytes"]) / (high["users"] - low["users"]))
        projected = round(high["peakRssBytes"] + max(0, args.project - high["users"]) * slope)
        remaining = high["minimumHostAvailableBytes"]
        estimate = {"incrementalBytesPerUser": round(slope), "projectedGeneratorRssBytes": projected,
            "projectedUsers": args.project, "hostAvailableAtHighSampleBytes": remaining,
            "projectionFitsWith1GiBHeadroom": bool(remaining and
                projected - high["peakRssBytes"] + 1024**3 < remaining)}
    print(json.dumps({"runs": rows, "generatorProjection": estimate}, indent=2))
