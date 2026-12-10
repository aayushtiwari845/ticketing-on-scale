"""Report confirmed publish rates for the first full minute of an offline fixture burst."""
import argparse
import json
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from fixtures import psql

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run")
    parser.add_argument("--kind", action="store_true")
    args = parser.parse_args()
    if not re.fullmatch(r"history[a-z0-9-]{0,50}", args.run):
        parser.error("Expected a history fixture ID")
    sql = f"""
    WITH events AS (
        SELECT o.created_at,o.published_at FROM outbox o
        JOIN bookings b ON b.id=o.booking_id WHERE b.run_id='{args.run}'
    ), times AS (
        SELECT min(published_at) AS first, max(published_at) AS last FROM events
    ), buckets AS (
        SELECT floor(extract(epoch FROM published_at-first)/5)::int*5 AS elapsed, count(*) AS count
        FROM events CROSS JOIN times WHERE published_at IS NOT NULL
          AND published_at<first+interval '60 seconds'
        GROUP BY elapsed ORDER BY elapsed
    )
    SELECT json_build_object('run','{args.run}','events',(SELECT count(*) FROM events),
        'firstPublish',first,'latestPublishAtCapture',last,'firstMinuteEvents',(SELECT sum(count) FROM buckets),
        'firstMinuteEventsPerSecond',(SELECT round(sum(count)/60,3) FROM buckets),
        'secondsSinceFirstPublish',extract(epoch FROM clock_timestamp()-first),
        'fiveSecondBuckets',(SELECT json_agg(buckets) FROM buckets)) FROM times;
    """
    result = json.loads(psql("booking", sql, args.kind))
    print(json.dumps(result, indent=2))
    if result["secondsSinceFirstPublish"] is None or result["secondsSinceFirstPublish"] < 60 or result["events"] != 12000:
        raise SystemExit(1)
