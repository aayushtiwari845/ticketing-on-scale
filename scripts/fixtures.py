"""Generate the same show and seat IDs for the independent catalog and inventory importers."""
import argparse
import csv
import io
import json
import re
import subprocess
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = json.loads((ROOT / "contracts/fixtures.json").read_text())
LOCAL = ROOT / ".local"

def psql(database, sql, kind=False):
    args = ["exec", "-i", "deployment/postgres", "--"] if kind else [
        "exec", "-T", "postgres"]
    program = ["kubectl", "--context", "kind-lastcall", "-n", "lastcall"] if kind else [
        "docker", "compose", "-f", "deploy/compose/compose.yaml"]
    if not kind and database == "booking" and __import__("os").environ.get("LASTCALL_A"):
        program = ["docker", "compose", "-p", "lastcall-a", "-f", "deploy/compose/database.yaml"]
    return subprocess.run(program + args + ["psql", "-XqAt", "-v", "ON_ERROR_STOP=1",
        "-U", "postgres", "-d", database], input=sql, text=True, encoding="utf-8",
        stdout=subprocess.PIPE, check=True, cwd=ROOT).stdout.strip()

def copy(table, fields, rows):
    buffer = io.StringIO()
    csv.writer(buffer, lineterminator="\n").writerows(rows)
    return f"COPY {table} ({fields}) FROM STDIN WITH (FORMAT CSV);\n{buffer.getvalue()}\\.\n"

def shows(run, sections):
    if run == "demo":
        return MANIFEST["demo"]
    plan = MANIFEST["benchmark"]
    namespace = uuid.UUID(MANIFEST["namespace"])
    return [{
        "id": str(uuid.uuid5(namespace, f"{run}:{index}")),
        "title": f"Benchmark {run} · Show {index + 1}",
        "subtitle": "Benchmark",
        "venue": "Synthetic Hall", "city": "Local", "startsAt": "2027-04-01T14:00:00Z",
        "sections": [{"id": f"S{number:05d}", "name": f"Section {number + 1}",
                      "rows": plan["rows"], "columns": plan["columns"]} for number in range(sections)]
                    + [{"id": "HOT", "name": "Contested", "rows": 1, "columns": plan["columns"]}]
    } for index in range(plan["shows"])]

def geometry(events):
    for event in events:
        for section in event["sections"]:
            for row in range(1, section["rows"] + 1):
                for column in range(1, section["columns"] + 1):
                    yield (event["id"], f'{section["id"]}-R{row:02d}-C{column:02d}', section["id"], row, column)

def utf8_hex(text):
    return text.encode("utf-8").hex()

def seed_catalog(events, run, kind):
    statements = [
        "BEGIN; CREATE TEMP TABLE event_stage (LIKE events); CREATE TEMP TABLE section_stage (LIKE sections);",
        "CREATE TEMP TABLE layout_stage (LIKE layout);",
        copy("event_stage", "id,title,subtitle,venue,city,starts_at,run_id", (
            (e["id"], *(utf8_hex(e[field]) for field in ("title", "subtitle", "venue", "city")), e["startsAt"], run) for e in events)),
        copy("section_stage", "event_id,id,name,rows,columns", (
            (e["id"], s["id"], utf8_hex(s["name"]), s["rows"], s["columns"]) for e in events for s in e["sections"])),
        copy("layout_stage", "event_id,seat_id,section,row_number,column_number", geometry(events)),
        """INSERT INTO events
            SELECT id,convert_from(decode(title,'hex'),'UTF8'),convert_from(decode(subtitle,'hex'),'UTF8'),
                convert_from(decode(venue,'hex'),'UTF8'),convert_from(decode(city,'hex'),'UTF8'),starts_at,run_id
            FROM event_stage ON CONFLICT (id) DO UPDATE SET title=excluded.title,subtitle=excluded.subtitle,
                venue=excluded.venue,city=excluded.city,starts_at=excluded.starts_at
            WHERE events.run_id=excluded.run_id;""",
        """INSERT INTO sections
            SELECT event_id,id,convert_from(decode(name,'hex'),'UTF8'),rows,columns
            FROM section_stage ON CONFLICT (event_id,id) DO UPDATE SET name=excluded.name;""",
        "INSERT INTO layout SELECT * FROM layout_stage ON CONFLICT DO NOTHING; COMMIT;",
    ]
    psql("catalog", "\n".join(statements), kind)

def seed_booking(events, run, kind):
    sql = ["BEGIN; CREATE TEMP TABLE inventory_stage (LIKE inventory);",
           copy("inventory_stage", "event_id,seat_id,section,run_id",
                ((event, seat, section, run) for event, seat, section, _, _ in geometry(events))),
           "INSERT INTO inventory SELECT * FROM inventory_stage ON CONFLICT DO NOTHING; COMMIT;"]
    psql("booking", "\n".join(sql), kind)

def verify(events, run, kind):
    expected = {f"{event}/{seat}/{section}" for event, seat, section, _, _ in geometry(events)}
    for db, table, where in [
        ("catalog", "layout", f"event_id IN (SELECT id FROM events WHERE run_id='{run}')"),
        ("booking", "inventory", f"run_id='{run}'"),
    ]:
        result = psql(db, f"SELECT event_id||'/'||seat_id||'/'||section FROM {table} WHERE {where};", kind)
        actual = set(result.splitlines())
        if actual != expected:
            raise SystemExit(f"{db}: missing={len(expected-actual)}, extra={len(actual-expected)}")

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["catalog", "booking", "verify", "all"])
    parser.add_argument("--run", default="demo")
    parser.add_argument("--sections", type=int, default=100)
    parser.add_argument("--kind", action="store_true")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,63}", args.run) or not 1 <= args.sections <= 30000:
        parser.error("Invalid run ID or section count")
    events = shows(args.run, args.sections)
    if args.action in ("booking", "all"):
        seed_booking(events, args.run, args.kind)
    if args.action in ("catalog", "all"):
        seed_catalog(events, args.run, args.kind)
    if args.action in ("verify", "all"):
        verify(events, args.run, args.kind)
        LOCAL.mkdir(exist_ok=True)
        (LOCAL / f"{args.run}-shows.json").write_text(json.dumps(events), encoding="utf-8")
        print(f"{args.run}: verified {sum(1 for _ in geometry(events))} matching seats")

if __name__ == "__main__":
    main()
