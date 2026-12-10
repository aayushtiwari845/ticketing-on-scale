package dev.lastcall.ticket;

import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.UUID;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

@Service
class TicketStore {
    private final JdbcClient db;
    private final MeterRegistry metrics;

    TicketStore(JdbcClient db, MeterRegistry metrics) {
        this.db = db;
        this.metrics = metrics;
    }

    @Transactional
    void issue(Confirmed event) {
        int newEvent = db.sql("""
            INSERT INTO inbox (event_id,booking_id,run_id) VALUES (?,?,?) ON CONFLICT DO NOTHING
            """).params(event.eventId(), event.bookingId(), event.runId()).update();
        if (newEvent == 0) return;
        var issued = db.sql("""
            INSERT INTO tickets (id,booking_id,event_id,show_id,seat_id,owner,issued_at,confirmed_at,run_id)
            VALUES (?,?,?,?,?,?,clock_timestamp(),?,?) ON CONFLICT (booking_id) DO NOTHING RETURNING issued_at
            """).params(UUID.randomUUID(), event.bookingId(), event.eventId(), event.showId(),
                event.seatId(), event.owner(), event.confirmedAt(), event.runId()).query(OffsetDateTime.class).optional();
        if (issued.isPresent()) {
            var latency = Duration.between(event.confirmedAt(), issued.get());
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    metrics.timer("ticket.issuance").record(latency.isNegative() ? Duration.ZERO : latency);
                }
            });
        }
    }

    record Confirmed(String type, UUID eventId, UUID bookingId, UUID showId, String seatId, String owner,
                     OffsetDateTime confirmedAt, String runId) {
        boolean valid() {
            return "BookingConfirmed.v1".equals(type) && eventId != null && bookingId != null
                && showId != null && confirmedAt != null && seatId != null && seatId.matches("[A-Z0-9-]{1,80}")
                && owner != null && !owner.isBlank() && owner.length() <= 120
                && runId != null && runId.matches("[a-z][a-z0-9-]{0,63}");
        }
    }
}
