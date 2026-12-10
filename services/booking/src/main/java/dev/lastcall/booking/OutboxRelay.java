package dev.lastcall.booking;

import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageDeliveryMode;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.rabbit.connection.CorrelationData;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
@ConditionalOnProperty(name = "app.outbox.enabled", havingValue = "true")
class OutboxRelay {
    private static final Logger log = LoggerFactory.getLogger(OutboxRelay.class);
    private final JdbcClient db;
    private final RabbitTemplate rabbit;
    private final MeterRegistry metrics;
    private volatile double oldestPendingSeconds;
    private volatile long pending;

    OutboxRelay(JdbcClient db, RabbitTemplate rabbit, MeterRegistry metrics) {
        this.db = db;
        this.rabbit = rabbit;
        this.metrics = metrics;
        metrics.gauge("booking.outbox.oldest.seconds", this, relay -> relay.oldestPendingSeconds);
        metrics.gauge("booking.outbox.pending", this, relay -> relay.pending);
    }

    @Scheduled(fixedDelay = 100)
    void publish() {
        var claim = UUID.randomUUID();
        var rows = db.sql("""
            WITH batch AS (
                SELECT id FROM outbox WHERE published_at IS NULL AND next_attempt_at<=clock_timestamp()
                ORDER BY next_attempt_at,id LIMIT 16 FOR UPDATE SKIP LOCKED
            )
            UPDATE outbox o SET claim_id=?,attempts=attempts+1,next_attempt_at=clock_timestamp()+interval '60 seconds'
            FROM batch WHERE o.id=batch.id RETURNING o.id,o.payload,o.attempts
            """).param(claim).query(Pending.class).list();
        for (var row : rows) {
            try {
                send(row);
                db.sql("UPDATE outbox SET published_at=clock_timestamp(),claim_id=NULL WHERE id=? AND claim_id=?")
                    .params(row.id(), claim).update();
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                return;
            } catch (Exception error) {
                metrics.counter("booking.outbox.publish.failures").increment();
                log.warn("Outbox publish failed eventId={} reason={}", row.id(), error.getClass().getSimpleName());
                db.sql("""
                    UPDATE outbox SET next_attempt_at=clock_timestamp()+?*interval '1 second',claim_id=NULL
                    WHERE id=? AND claim_id=?
                    """).params(Math.min(30, 1 << Math.min(row.attempts(), 5)), row.id(), claim).update();
            }
        }
    }

    @Scheduled(fixedDelay = 5000)
    void sampleBacklog() {
        var backlog = db.sql("""
            SELECT count(*) AS pending, coalesce(extract(epoch FROM clock_timestamp()-min(created_at)),0)
            AS oldest FROM outbox WHERE published_at IS NULL
            """).query(Backlog.class).single();
        pending = backlog.pending();
        oldestPendingSeconds = backlog.oldest();
    }

    private void send(Pending row) throws Exception {
        var properties = new MessageProperties();
        properties.setContentType(MessageProperties.CONTENT_TYPE_JSON);
        properties.setDeliveryMode(MessageDeliveryMode.PERSISTENT);
        properties.setMessageId(row.id().toString());
        var correlation = new CorrelationData(row.id().toString());
        rabbit.send("lastcall.confirmed", "booking.confirmed.v1",
            new Message(row.payload().getBytes(StandardCharsets.UTF_8), properties), correlation);
        var confirm = correlation.getFuture().get(2, TimeUnit.SECONDS);
        if (!confirm.isAck() || correlation.getReturned() != null) {
            throw new IllegalStateException("Outbox event was not routed and confirmed");
        }
    }

    private record Pending(UUID id, String payload, int attempts) {}
    private record Backlog(long pending, double oldest) {}
}
