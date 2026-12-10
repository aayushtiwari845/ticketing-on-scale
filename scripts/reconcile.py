"""Reconcile a run across Booking and Ticket without cross-database application queries."""
import argparse
from collections import Counter
import json
import re
import time
from fixtures import psql

def read(database, sql, kind):
    return [json.loads(row) for row in psql(database, sql, kind).splitlines()]

def reconcile(run, kind):
    bookings, sold, holds, outbox = [read("booking", sql, kind) for sql in (
        f"""SELECT json_build_array(b.id,b.event_id,b.seat_id,b.owner,b.hold_id,
               h.owner,h.event_id,h.seat_id,h.expires_at>b.confirmed_at,i.run_id)
            FROM bookings b JOIN holds h ON h.id=b.hold_id JOIN inventory i
            ON i.event_id=b.event_id AND i.seat_id=b.seat_id WHERE b.run_id='{run}';""",
        f"""SELECT json_build_array(event_id,seat_id,sold_booking_id)
            FROM inventory WHERE run_id='{run}' AND sold_booking_id IS NOT NULL;""",
        f"""SELECT json_build_array(h.event_id,h.seat_id,h.id,i.active_hold_id,i.sold_booking_id)
            FROM holds h JOIN inventory i USING (event_id,seat_id)
            WHERE i.run_id='{run}' AND h.expires_at>statement_timestamp()
              AND NOT EXISTS(SELECT 1 FROM bookings b WHERE b.hold_id=h.id);""",
        f"""SELECT json_build_array(b.id,o.published_at IS NOT NULL)
            FROM bookings b LEFT JOIN outbox o ON o.booking_id=b.id WHERE b.run_id='{run}';""",
    )]
    tickets = read("ticket", f"""SELECT json_build_array(id,booking_id,show_id,seat_id,owner,
        extract(epoch FROM issued_at-confirmed_at)*1000) FROM tickets WHERE run_id='{run}';""", kind)
    book_seats = Counter(tuple(b[1:3]) for b in bookings)
    live = Counter(tuple(h[:2]) for h in holds)
    ticket_books = Counter(t[1] for t in tickets)
    bookings_by_id = {b[0]: tuple(b[1:4]) for b in bookings}
    sold_by_seat = {(s[0], s[1]): s[2] for s in sold}
    violations = {
        "duplicate_confirmed_seats": sum(count - 1 for count in book_seats.values() if count > 1),
        "duplicate_live_holds": sum(count - 1 for count in live.values() if count > 1),
        "live_hold_pointer_mismatches": sum(h[2] != h[3] or h[4] is not None for h in holds),
        "sold_seats_without_matching_booking": sum(bookings_by_id.get(s[2], ())[:2] != tuple(s[:2]) for s in sold),
        "bookings_without_matching_sold_seat": sum(sold_by_seat.get(tuple(b[1:3])) != b[0] for b in bookings),
        "booking_hold_mismatches": sum((b[3], b[1], b[2]) != tuple(b[5:8]) or not b[8] or b[9] != run for b in bookings),
        "missing_tickets": len(bookings_by_id.keys() - ticket_books.keys()),
        "extra_tickets": sum(count for book, count in ticket_books.items() if book not in bookings_by_id),
        "duplicate_tickets": sum(count - 1 for count in ticket_books.values() if count > 1),
        "ticket_owner_or_seat_mismatches": sum(tuple(t[2:5]) != bookings_by_id[t[1]] for t in tickets if t[1] in bookings_by_id),
        "unpublished_or_missing_outbox": sum(not row[1] for row in outbox),
    }
    lags = sorted(float(t[5]) for t in tickets)
    p95 = lags[((len(lags) - 1) * 95 + 99) // 100] if lags else None
    return {"run": run, "bookings": len(bookings), "tickets": len(tickets), "ticketLagP95Ms": p95,
            "activeHolds": len(holds), "violations": violations}

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run")
    parser.add_argument("--kind", action="store_true")
    parser.add_argument("--drain", type=int, default=60)
    parser.add_argument("--min-bookings", type=int, default=1)
    args = parser.parse_args()
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,63}", args.run) or args.drain < 0:
        parser.error("Invalid run or drain timeout")
    start = time.monotonic()
    while True:
        result = reconcile(args.run, args.kind)
        elapsed = time.monotonic() - start
        passed = result["bookings"] >= args.min_bookings and not any(result["violations"].values())
        if passed or elapsed >= args.drain:
            print(json.dumps(dict(result, drainSeconds=round(elapsed, 3), passed=passed), indent=2))
            raise SystemExit(0 if passed else 1)
        time.sleep(min(1, args.drain - elapsed))
