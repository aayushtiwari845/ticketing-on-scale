package dev.lastcall.ticket;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;

@RestController
class TicketApi {
    private final JdbcClient db;

    TicketApi(JdbcClient db) {
        this.db = db;
    }

    @GetMapping("/api/me/tickets")
    Map<String, List<Ticket>> tickets(@AuthenticationPrincipal Jwt jwt, @RequestParam(required = false) UUID bookingId) {
        String fields = "SELECT id,booking_id,show_id,seat_id,issued_at FROM tickets WHERE owner=?";
        var query = bookingId == null
            ? db.sql(fields + " ORDER BY issued_at DESC,id DESC LIMIT 100").param(jwt.getSubject())
            : db.sql(fields + " AND booking_id=?").params(jwt.getSubject(), bookingId);
        return Map.of("items", query.query(Ticket.class).list());
    }

    record Ticket(UUID id, UUID bookingId, UUID showId, String seatId, OffsetDateTime issuedAt) {}
}
