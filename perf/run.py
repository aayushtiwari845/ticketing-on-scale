"""Create immutable evidence for one outside-kind k6 stage."""
import argparse
from base64 import urlsafe_b64decode
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import threading
import time
from urllib.request import urlopen

import psutil
from report import summarize

ROOT = Path(__file__).resolve().parents[1]

def command(args, **kwargs):
    return subprocess.run(args, cwd=ROOT, check=True, text=True, encoding="utf-8", **kwargs)

def output(args):
    return command(args, capture_output=True).stdout.strip()

def safe_output(args):
    try:
        return output(args)
    except (OSError, subprocess.SubprocessError):
        return None

def sample(proc, file, stop):
    while not stop.is_set():
        try:
            usage, memory = psutil.cpu_percent(percpu=False), psutil.virtual_memory()
            record = {"time": time.time(), "hostCpuPercent": usage, "hostRamAvailableBytes": memory.available,
                "swapUsedBytes": psutil.swap_memory().used}
            if proc and proc.is_running():
                record.update(generatorRssBytes=proc.memory_info().rss,
                              generatorCpuPercent=proc.cpu_percent(), generatorThreads=proc.num_threads())
            file.write(json.dumps(record) + "\n")
            file.flush()
        except (psutil.Error, ProcessLookupError):
            break
        stop.wait(2)

def prometheus(folder, start, finish):
    from urllib.parse import urlencode
    expressions = {
        "booking_cpu": 'process_cpu_usage{job="booking"}',
        "catalog_cpu": 'process_cpu_usage{job="catalog"}',
        "ticket_cpu": 'process_cpu_usage{job="ticket"}',
        "booking_pool_pending": 'hikaricp_connections_pending{job="booking"}',
        "booking_pool_wait_seconds": 'rate(hikaricp_connections_acquire_seconds_sum{job="booking"}[30s])/rate(hikaricp_connections_acquire_seconds_count{job="booking"}[30s])',
        "jvm_memory": "jvm_memory_used_bytes",
        "outbox_age": "booking_outbox_oldest_seconds",
        "outbox_pending": "booking_outbox_pending",
        "queue_backlog": '{__name__=~"rabbitmq_queue_messages_(ready|unacked)",queue="lastcall.tickets"}',
        "ticket_lag": "histogram_quantile(0.95,sum by(le)(rate(ticket_issuance_seconds_bucket[30s])))",
    }
    collected = {}
    for name, expression in expressions.items():
        parameters = urlencode({"query": expression, "start": start, "end": finish, "step": 5})
        try:
            with urlopen("http://127.0.0.1:9090/api/v1/query_range?" + parameters, timeout=3) as response:
                collected[name] = json.load(response)
        except OSError as failure:
            collected[name] = {"error": str(failure)}
    (folder / "application-metrics.json").write_text(json.dumps(collected), encoding="utf-8")

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", help="Unique fixture and evidence ID")
    parser.add_argument("--vus", type=int, default=100)
    parser.add_argument("--rate", type=int, default=0, help="Fixed journey starts per second. Zero selects concurrency.")
    parser.add_argument("--warm", type=int, default=45)
    parser.add_argument("--measure", type=int, default=300)
    parser.add_argument("--sections", type=int, default=100)
    parser.add_argument("--seed", type=int, default=271)
    parser.add_argument("--k6", default=os.environ.get("K6", "k6"))
    parser.add_argument("--go-driver", help="Path to the compiled Go closed-model driver")
    parser.add_argument("--kind", action="store_true")
    parser.add_argument("--ticket-outage-seconds", type=int, default=0)
    args = parser.parse_args()
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,63}", args.run) or not 1 <= args.vus <= 12000 or args.warm < 1 or args.measure < 60:
        parser.error("Invalid run ID, users or duration")
    if args.ticket_outage_seconds and (not args.kind or not args.rate or not 5 <= args.ticket_outage_seconds <= args.measure - 45):
        parser.error("Outage requires an independent fixed-rate kind run and at least 45 unaffected seconds")

    if args.go_driver and args.rate:
        parser.error("Use k6 for fixed-rate experiments")
    credentials = ROOT / ".local" / "credentials.json"
    if not credentials.exists():
        parser.error("Generate the synthetic credentials with node scripts/credentials.mjs")
    identities = json.loads(credentials.read_text(encoding="utf-8"))
    if len(identities) < args.vus or len({row["subject"] for row in identities}) != len(identities):
        parser.error("Credentials must contain enough distinct subjects")
    needed_until = time.time() + args.warm + args.measure + 90
    claims = (json.loads(urlsafe_b64decode(item["token"].split(".")[1] + "===")) for item in identities)
    if any(claim["exp"] <= needed_until for claim in claims):
        parser.error("Synthetic credentials expire before the planned workload ends")

    sha = output(["git", "rev-parse", "HEAD"])
    runs = ROOT / "evidence" / "runs"
    if any(runs.glob(f"*/{args.run}")):
        parser.error("Choose a fresh run ID to keep the fixture and artifacts isolated")
    folder = runs / sha / args.run
    folder.mkdir(parents=True, exist_ok=False)
    version = output([args.go_driver, "-version"] if args.go_driver else [args.k6, "version"])
    for file in ("perf/journeys.js", "contracts/fixtures.json"):
        shutil.copy(ROOT / file, folder)
    if args.go_driver:
        shutil.copytree(ROOT / "perf/go", folder / "go-driver")
    kind = ["--kind"] if args.kind else []
    kubectl = ["kubectl", "--context", "kind-lastcall", "-n", "lastcall"]
    deploy = kubectl + ["get", "deploy", "-o", "json"]
    deploy_json = json.loads(output(deploy)) if args.kind else {}
    # Store selected Pod fields, avoiding config, credentials and Secret data.
    spec = {item["metadata"]["name"]: {"replicas": item["spec"]["replicas"], "containers": [
        {key: c[key] for key in ("name", "image", "resources") if key in c}
        for c in item["spec"]["template"]["spec"]["containers"]]} for item in deploy_json.get("items", [])}
    pods = json.loads(output(kubectl + ["get", "pods", "-o", "json"])) if args.kind else {}
    images = {pod["metadata"]["name"]: [{"image": c.get("image"), "imageID": c.get("imageID")}
        for c in pod.get("status", {}).get("containerStatuses", [])] for pod in pods.get("items", [])}
    before = {"cpuPercent": psutil.cpu_percent(interval=1), "memory": psutil.virtual_memory()._asdict()}
    windows = os.name == "nt"
    host = {"platform": platform.platform(), "cpu": platform.processor(), "logicalCpus": psutil.cpu_count(),
        "physicalCpus": psutil.cpu_count(logical=False), "powerScheme": safe_output(["powercfg", "/getactivescheme"]) if windows else None,
        "wslLimits": (Path.home() / ".wslconfig").read_text(encoding="utf-8", errors="replace")
          if windows and (Path.home() / ".wslconfig").is_file() else None,
        "dockerEngineLimits": safe_output(["docker", "info", "--format", "{{.NCPU}} CPUs, {{.MemTotal}} bytes, {{.OSType}}"]),
        "idle": before, "diskFreeBytes": psutil.disk_usage(str(ROOT)).free}
    command([sys.executable, "scripts/fixtures.py", "all", "--run", args.run,
             "--sections", str(args.sections), *kind])
    shutil.copy(ROOT / ".local" / f"{args.run}-shows.json", folder / "shows.json")
    runner = [args.k6, "run", "--quiet", "--out", "json=" + str(folder / "metrics.json.gz"),
              "--console-output", str(folder / "progress.log"), "perf/journeys.js"]
    plan = {"RUN_ID": args.run, "VUS": str(args.vus), "RATE": str(args.rate),
            "WARMUP_S": str(args.warm), "MEASURE_S": str(args.measure), "WORKLOAD_SEED": str(args.seed)}
    if args.ticket_outage_seconds:
        plan["TICKET_OUTAGE"] = "1"
    if args.go_driver:
        runner = [args.go_driver]
        plan["OUT_DIR"] = str(folder)
    else:
        runner[-1:-1] = [option for name, value in plan.items() for option in ("-e", f"{name}={value}")]
    env = dict(os.environ, **plan)
    data = {"commit": sha, "workingTreeStatus": output(["git", "status", "--porcelain"]), "run": args.run, "generatorVersion": version, "driver": "go" if args.go_driver else "k6", "generatorLocation": "host, outside kind",
        "targetVUs": args.vus, "rate": args.rate, "warmupSeconds": args.warm, "measureSeconds": args.measure,
        "kind": args.kind, "sectionsPerShow": args.sections, "imageIDs": images, "deployments": spec, "host": host,
        "command": runner, "parameters": plan, "ticketOutageSeconds": args.ticket_outage_seconds, "baseUrl": env.get("BASE_URL", "http://127.0.0.1:8080")}
    (folder / "environment.json").write_text(json.dumps(data, indent=2), encoding="utf-8")
    print(f"Measuring {args.run} · {folder}", flush=True)
    start = time.time()
    stop = threading.Event()
    def ticket_outage():
        if stop.wait(args.warm + 15):
            return
        with (folder / "ticket-outage.log").open("w", encoding="utf-8") as control:
            try:
                command(kubectl + ["scale", "deployment/ticket", "--replicas=0"], stdout=control, stderr=control)
                command(kubectl + ["wait", "--for=delete", "pod", "-l", "app=ticket", "--timeout=30s"],
                        stdout=control, stderr=control)
                control.write(f"worker stopped {time.time()}\n")
                control.flush()
                stop.wait(args.ticket_outage_seconds)
            finally:
                command(kubectl + ["scale", "deployment/ticket", "--replicas=1"], stdout=control, stderr=control)
                control.write(f"worker restart requested {time.time()}\n")
                control.flush()

    with (folder / "resources.jsonl").open("w", encoding="utf-8") as resources, (folder / "k6.log").open("w", encoding="utf-8") as log:
        proc = subprocess.Popen(runner, cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT)
        monitor = threading.Thread(target=sample, args=(psutil.Process(proc.pid), resources, stop), daemon=True)
        monitor.start()
        outage = threading.Thread(target=ticket_outage) if args.ticket_outage_seconds else None
        if outage:
            outage.start()
        try:
            status = proc.wait()
        except KeyboardInterrupt:
            proc.terminate()
            status = proc.wait(timeout=20)
        finally:
            stop.set()
            monitor.join(timeout=3)
            if outage:
                outage.join()
    ended = time.time()
    (folder / "k6-exit.txt").write_text(str(status), encoding="utf-8")
    (folder / "timing.json").write_text(json.dumps({"started": datetime.fromtimestamp(start, timezone.utc).isoformat(),
        "ended": datetime.fromtimestamp(ended, timezone.utc).isoformat(), "runtimeS": ended - start}), encoding="utf-8")
    with (folder / "reconcile.json").open("w", encoding="utf-8") as result:
        subprocess.run([sys.executable, "scripts/reconcile.py", args.run, "--drain", "60", *kind],
                       cwd=ROOT, stdout=result, check=False)
    prometheus(folder, start, time.time())
    result = summarize(folder)
    (folder / "summary.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps({key: result[key] for key in ("passed", "checks", "measuredHTTPRequestsPerSecond",
        "distinctAuthenticatedProgress", "successfulConfirmationsPerSecond")}, indent=2))
    return 0 if result["passed"] else 1

if __name__ == "__main__":
    raise SystemExit(main())
