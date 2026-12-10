package dev.lastcall.booking;

import java.time.OffsetDateTime;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;

@Service
class Allocation {
    private final JdbcClient db;
    private final CommandReplay replay;
    private final JsonMapper json;

    Allocation(JdbcClient db, CommandReplay replay, JsonMapper json) {
        this.db = db;
        this.replay = replay;
        this.json = json;
    }

    @Transactional
    CommandReplay.StoredResponse hold(String owner, String key, HoldRequest request) {
        return replay.run(owner, "hold", key, request.eventId() + "/" + request.seatId(),
            () -> allocate(owner, request));
    }

    @Transactional
    CommandReplay.StoredResponse confirm(String owner, String key, UUID holdId) {
        return replay.run(owner, "confirm", key, holdId.toString(), () -> book(owner, holdId));
    }

    private CommandResponse allocate(String owner, HoldRequest request) {
        var event = request.eventId();
        var seatId = request.seatId();
        var seat = lock(event, seatId);
        if (seat == null) return CommandResponse.error(404, "SEAT_NOT_FOUND");
        var now = now();
        if (seat.soldBookingId() != null) return CommandResponse.error(409, "SEAT_SOLD");
        if (seat.activeHoldId() != null) {
            if (seat.holdUntil().isAfter(now)) return CommandResponse.error(409, "SEAT_HELD");
            db.sql("""
                UPDATE inventory SET active_hold_id=NULL, hold_until=NULL
                WHERE event_id=? AND seat_id=? AND active_hold_id=? AND hold_until<=?
                """).params(event, seatId, seat.activeHoldId(), now).update();
        }
        var id = UUID.randomUUID();
        var expires = now.plusMinutes(2);
        db.sql("INSERT INTO holds (id,event_id,seat_id,owner,expires_at) VALUES (?,?,?,?,?)")
            .params(id, event, seatId, owner, expires).update();
        db.sql("UPDATE inventory SET active_hold_id=?,hold_until=? WHERE event_id=? AND seat_id=?")
            .params(id, expires, event, seatId).update();
        return new CommandResponse(201, new HoldReceipt(id, event, seatId, expires, now));
    }

    private CommandResponse book(String owner, UUID holdId) {
        var hold = findHold(holdId, owner);
        if (hold == null) return CommandResponse.error(404, "HOLD_NOT_FOUND");
        var seat = lock(hold.eventId(), hold.seatId());
        var now = now();
        // The hold is immutable. Re-read its ownership and the seat pointer under the seat lock.
        hold = findHold(holdId, owner);
        if (hold == null) return CommandResponse.error(404, "HOLD_NOT_FOUND");
        var existing = db.sql("""
            SELECT id,hold_id,event_id,seat_id,confirmed_at FROM bookings WHERE hold_id=?
            """).param(holdId).query(BookingReceipt.class).optional();
        if (existing.isPresent()) return new CommandResponse(200, existing.get());
        if (!holdId.equals(seat.activeHoldId()) || !seat.holdUntil().isAfter(now)) {
            return CommandResponse.error(409, "HOLD_EXPIRED");
        }
        var receipt = new BookingReceipt(UUID.randomUUID(), holdId, hold.eventId(), hold.seatId(), now);
        db.sql("""
            INSERT INTO bookings (id,hold_id,event_id,seat_id,owner,confirmed_at,run_id) VALUES (?,?,?,?,?,?,?)
            """).params(receipt.id(), holdId, hold.eventId(), hold.seatId(), owner, now, seat.runId()).update();
        db.sql("""
            UPDATE inventory SET sold_booking_id=?,active_hold_id=NULL,hold_until=NULL
            WHERE event_id=? AND seat_id=? AND active_hold_id=?
            """).params(receipt.id(), hold.eventId(), hold.seatId(), holdId).update();
        var event = new BookingConfirmed("BookingConfirmed.v1", UUID.randomUUID(), receipt.id(),
            hold.eventId(), hold.seatId(), owner, now, seat.runId());
        db.sql("INSERT INTO outbox (id,booking_id,payload,created_at) VALUES (?,?,?,?)")
            .params(event.eventId(), receipt.id(), json.writeValueAsString(event), now).update();
        return new CommandResponse(201, receipt);
    }

    private Hold findHold(UUID id, String owner) {
        return db.sql("SELECT event_id, seat_id, owner FROM holds WHERE id=? AND owner=?")
            .params(id, owner).query(Hold.class).optional().orElse(null);
    }

    private Seat lock(UUID event, String seatId) {
        return db.sql("""
            SELECT active_hold_id,hold_until,sold_booking_id,run_id FROM inventory
            WHERE event_id=? AND seat_id=? FOR UPDATE
            """).params(event, seatId).query(Seat.class).optional().orElse(null);
    }

    private OffsetDateTime now() {
        return db.sql("SELECT clock_timestamp()").query(OffsetDateTime.class).single();
    }

    private record BookingConfirmed(String type, UUID eventId, UUID bookingId, UUID showId, String seatId,
                                    String owner, OffsetDateTime confirmedAt, String runId) {}
}
