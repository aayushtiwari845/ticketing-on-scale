"""Install one owner-matched confirmed booking per synthetic identity through an offline fixture transaction."""
import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from fixtures import psql, seed_booking, shows

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--count", type=int, default=12000)
    parser.add_argument("--run", default="history")
    parser.add_argument("--kind", action="store_true")
    args = parser.parse_args()
    if not 100 <= args.count <= 12000:
        parser.error("Expected 100 to 12000 identities")
    run = args.run
    if not re.fullmatch(r"history[a-z0-9-]{0,50}", run):
        parser.error("History fixture ID must begin with history")
    sections = 42
    seed_booking(shows(run, sections), run, args.kind)
    count = args.count
    sql = f"""
    BEGIN;
    LOCK TABLE inventory IN SHARE ROW EXCLUSIVE MODE;
    CREATE TEMP TABLE history_stage ON COMMIT DROP AS
      SELECT event_id,seat_id,'synthetic-'||row_number() OVER (ORDER BY event_id,seat_id) AS owner,
        gen_random_uuid() AS hold,gen_random_uuid() AS booking,gen_random_uuid() AS event,
        date_trunc('milliseconds',clock_timestamp()) AS confirmed
      FROM inventory WHERE run_id='{run}' AND section<>'HOT' ORDER BY event_id,seat_id LIMIT {count};
    DELETE FROM history_stage s USING inventory i
      WHERE i.event_id=s.event_id AND i.seat_id=s.seat_id AND i.sold_booking_id IS NOT NULL;
    INSERT INTO holds (id,event_id,seat_id,owner,expires_at)
      SELECT hold,event_id,seat_id,owner,confirmed+interval '2 minutes' FROM history_stage;
    INSERT INTO bookings (id,hold_id,event_id,seat_id,owner,confirmed_at,run_id)
      SELECT booking,hold,event_id,seat_id,owner,confirmed,'{run}' FROM history_stage;
    UPDATE inventory i SET sold_booking_id=s.booking FROM history_stage s
      WHERE i.event_id=s.event_id AND i.seat_id=s.seat_id AND i.sold_booking_id IS NULL;
    INSERT INTO outbox (id,booking_id,payload,created_at)
      SELECT event,booking,json_build_object('type','BookingConfirmed.v1','eventId',event,
        'bookingId',booking,'showId',event_id,'seatId',seat_id,'owner',owner,
        'confirmedAt',confirmed,'runId','{run}')::text,confirmed FROM history_stage;
    COMMIT;
    SELECT count(*) FROM bookings WHERE run_id='{run}';
    """
    total = int(psql("booking", sql, args.kind))
    if total < count:
        raise SystemExit(f"History has {total} bookings, expected at least {count}")
    print(f"{total} history bookings available; reconcile history before measuring a stage.")
