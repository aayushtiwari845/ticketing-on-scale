package dev.lastcall.booking;

import java.time.OffsetDateTime;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
class BookingQueries {
    private final JdbcClient db;

    BookingQueries(JdbcClient db) {
        this.db = db;
    }

    Page<SeatState> availability(UUID event, String section, String after, int limit) {
        var states = db.sql("""
            SELECT seat_id, CASE WHEN sold_booking_id IS NOT NULL THEN 'BOOKED'
                WHEN hold_until>statement_timestamp() THEN 'HELD' ELSE 'AVAILABLE' END AS state
            FROM inventory WHERE event_id=? AND section=? AND seat_id>? ORDER BY seat_id LIMIT ?
            """).params(event, section, after, limit + 1).query(SeatState.class).list();
        return Page.of(states, limit, SeatState::seatId);
    }

    Optional<HoldStatus> hold(String owner, UUID id) {
        return db.sql("""
            SELECT h.id,h.event_id,h.seat_id,h.expires_at,statement_timestamp() AS server_time,
                CASE WHEN b.id IS NOT NULL THEN 'CONFIRMED'
                     WHEN i.active_hold_id=h.id AND i.hold_until>statement_timestamp() THEN 'HELD'
                     ELSE 'EXPIRED' END AS state,
                b.id AS booking_id
            FROM holds h JOIN inventory i USING (event_id,seat_id)
            LEFT JOIN bookings b ON b.hold_id=h.id WHERE h.owner=? AND h.id=?
            """).params(owner, id).query(HoldStatus.class).optional();
    }

    Optional<BookingReceipt> booking(String owner, UUID id) {
        return db.sql("""
            SELECT id,hold_id,event_id,seat_id,confirmed_at FROM bookings WHERE owner=? AND id=?
            """).params(owner, id).query(BookingReceipt.class).optional();
    }

    Page<BookingReceipt> bookings(String owner, Cursor after, int limit) {
        var rows = db.sql("""
            SELECT id,hold_id,event_id,seat_id,confirmed_at FROM bookings
            WHERE owner=? AND (confirmed_at,id)<(?,?) ORDER BY confirmed_at DESC,id DESC LIMIT ?
            """).params(owner, after.time(), after.id(), limit + 1).query(BookingReceipt.class).list();
        return Page.of(rows, limit, row -> row.confirmedAt() + "/" + row.id());
    }

    record Cursor(OffsetDateTime time, UUID id) {
        static Cursor parse(String value) {
            if (value.isEmpty()) return new Cursor(OffsetDateTime.parse("9999-01-01T00:00:00Z"), new UUID(0, 0));
            int slash = value.indexOf('/');
            if (slash < 0) throw new IllegalArgumentException();
            return new Cursor(OffsetDateTime.parse(value.substring(0, slash)), UUID.fromString(value.substring(slash + 1)));
        }
    }
}
