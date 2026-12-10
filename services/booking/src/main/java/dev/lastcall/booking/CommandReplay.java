package dev.lastcall.booking;

import java.util.function.Supplier;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import tools.jackson.databind.json.JsonMapper;

@Component
class CommandReplay {
    private final JdbcClient db;
    private final JsonMapper json;
    private final MeterRegistry metrics;

    CommandReplay(JdbcClient db, JsonMapper json, MeterRegistry metrics) {
        this.db = db;
        this.json = json;
        this.metrics = metrics;
    }

    record StoredResponse(int status, String body) {}
    private record Entry(String fingerprint, int status, String body) {}

    // The unique insert waits for a concurrent transaction using the same subject, operation and key.
    // Any failure before the response update rolls back the claim and all business changes.
    StoredResponse run(String owner, String operation, String key, String fingerprint, Supplier<CommandResponse> work) {
        int claimed = db.sql("""
            INSERT INTO command_results (owner, operation, command_key, fingerprint)
            VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING
            """).params(owner, operation, key, fingerprint).update();
        if (claimed == 0) {
            var entry = db.sql("""
                SELECT fingerprint, response_status AS status, response_body AS body
                FROM command_results WHERE owner=? AND operation=? AND command_key=?
                """).params(owner, operation, key).query(Entry.class).single();
            if (entry.fingerprint().equals(fingerprint)) {
                return new StoredResponse(entry.status(), entry.body());
            }
            return new StoredResponse(409, json.writeValueAsString(CommandResponse.error(409, "KEY_REUSED").body()));
        }
        var result = work.get();
        String body = json.writeValueAsString(result.body());
        db.sql("""
            UPDATE command_results SET response_status=?, response_body=?
            WHERE owner=? AND operation=? AND command_key=?
            """).params(result.status(), body, owner, operation, key).update();
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                metrics.counter("booking.commands", "operation", operation, "status", String.valueOf(result.status())).increment();
            }
        });
        return new StoredResponse(result.status(), body);
    }
}
