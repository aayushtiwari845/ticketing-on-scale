package dev.lastcall.booking;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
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
            FROM batch WHERE o.id=batch.id RETURNING o.id,o.payload
            """).param(claim).query(Pending.class).list();
        if (rows.isEmpty()) return;

        List<UUID> confirmed = new ArrayList<>(rows.size());
        try {
            // A single channel sends the claim before waiting. Each correlation still checks its own return and ack.
            rabbit.invoke(operations -> {
                var sent = new ArrayList<CorrelationData>(rows.size());
                for (var row : rows) {
                    var correlation = new CorrelationData(row.id().toString());
                    operations.send("lastcall.confirmed", "booking.confirmed.v1", message(row), correlation);
                    sent.add(correlation);
                }
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(2);
                for (var correlation : sent) {
                    try {
                        var ack = correlation.getFuture().get(Math.max(0, deadline - System.nanoTime()), TimeUnit.NANOSECONDS);
                        if (ack.ack() && correlation.getReturned() == null) {
                            confirmed.add(UUID.fromString(correlation.getId()));
                        }
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        break;
                    } catch (java.util.concurrent.ExecutionException | TimeoutException failure) {
                        log.debug("Outbox confirm unresolved eventId={} reason={}", correlation.getId(), failure.getClass().getSimpleName());
                    }
                }
                return null;
            });
        } catch (RuntimeException error) {
            log.warn("Outbox batch send failed count={} reason={}", rows.size(), error.getClass().getSimpleName());
        }
        if (!confirmed.isEmpty()) {
            db.sql("""
                UPDATE outbox SET published_at=clock_timestamp(),claim_id=NULL
                WHERE claim_id=:claim AND id IN (:ids)
                """).param("claim", claim).param("ids", confirmed).update();
        }
        if (confirmed.size() < rows.size()) {
            int notConfirmed = rows.size() - confirmed.size();
            log.warn("Outbox batch will retry count={}", notConfirmed);
            metrics.counter("booking.outbox.publish.failures").increment(notConfirmed);
            db.sql("""
                UPDATE outbox SET next_attempt_at=clock_timestamp()+least(30, 1<<least(attempts,5))*interval '1 second',
                    claim_id=NULL WHERE claim_id=? AND published_at IS NULL
                """).param(claim).update();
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

    private Message message(Pending row) {
        var properties = new MessageProperties();
        properties.setContentType(MessageProperties.CONTENT_TYPE_JSON);
        properties.setDeliveryMode(MessageDeliveryMode.PERSISTENT);
        properties.setMessageId(row.id().toString());
        return new Message(row.payload().getBytes(StandardCharsets.UTF_8), properties);
    }

    private record Pending(UUID id, String payload) {}
    private record Backlog(long pending, double oldest) {}
}
