package dev.lastcall.catalog;

import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/events")
class CatalogApi {
    private final JdbcClient db;
    private static final CacheControl PUBLIC_METADATA = CacheControl.maxAge(Duration.ofSeconds(2)).cachePublic();
    private static final UUID BEFORE_FIXTURES = new UUID(0, 0);
    private static final String EVENT_FIELDS = "id,title,subtitle,venue,city,starts_at";

    CatalogApi(JdbcClient db) {
        this.db = db;
    }

    @GetMapping
    ResponseEntity<?> events(@RequestParam(defaultValue = "demo") String run,
            @RequestParam(required = false) UUID after, @RequestParam(defaultValue = "20") int limit) {
        if (!run.matches("[a-z][a-z0-9-]{0,63}") || limit < 1 || limit > 100) return invalid();
        var result = db.sql("SELECT " + EVENT_FIELDS + " FROM events WHERE run_id=? AND id>? ORDER BY id LIMIT ?")
            .params(run, after == null ? BEFORE_FIXTURES : after, limit + 1).query(Event.class).list();
        return ResponseEntity.ok().cacheControl(PUBLIC_METADATA).body(Page.of(result, limit, event -> event.id().toString()));
    }

    @GetMapping("/{id}")
    ResponseEntity<?> event(@PathVariable UUID id, @RequestParam(defaultValue = "") String after,
                           @RequestParam(defaultValue = "30") int limit) {
        if (limit < 1 || limit > 100 || after.length() > 80) return invalid();
        var event = db.sql("SELECT " + EVENT_FIELDS + " FROM events WHERE id=?").param(id).query(Event.class).optional();
        if (event.isEmpty()) return missing();
        var sections = db.sql("""
            SELECT id,name,rows,columns FROM sections WHERE event_id=? AND id>? ORDER BY id LIMIT ?
            """).params(id, after, limit + 1).query(Section.class).list();
        return ResponseEntity.ok().cacheControl(PUBLIC_METADATA).body(new Detail(event.get(), Page.of(sections, limit, Section::id)));
    }

    @GetMapping("/{id}/sections/{section}/layout")
    ResponseEntity<?> layout(@PathVariable UUID id, @PathVariable String section,
            @RequestParam(defaultValue = "") String after, @RequestParam(defaultValue = "96") int limit) {
        if (limit < 1 || limit > 250 || after.length() > 80 || !section.matches("[A-Z0-9-]{1,80}")) return invalid();
        var result = db.sql("""
            SELECT seat_id,row_number,column_number FROM layout WHERE event_id=? AND section=? AND seat_id>?
            ORDER BY seat_id LIMIT ?
            """).params(id, section, after, limit + 1).query(LayoutSeat.class).list();
        return ResponseEntity.ok().cacheControl(PUBLIC_METADATA).body(Page.of(result, limit, LayoutSeat::seatId));
    }

    private ResponseEntity<Map<String, String>> invalid() {
        return ResponseEntity.badRequest().body(Map.of("code", "INVALID_REQUEST"));
    }

    private ResponseEntity<Map<String, String>> missing() {
        return ResponseEntity.status(404).body(Map.of("code", "EVENT_NOT_FOUND"));
    }

    record Event(UUID id, String title, String subtitle, String venue, String city, OffsetDateTime startsAt) {}
    record Section(String id, String name, int rows, int columns) {}
    record Detail(Event event, Page<Section> sections) {}
    record LayoutSeat(String seatId, int rowNumber, int columnNumber) {}
    record Page<T>(List<T> items, String nextCursor) {
        static <T> Page<T> of(List<T> results, int limit, Function<T, String> cursor) {
            var items = results.subList(0, Math.min(limit, results.size()));
            return new Page<>(items, results.size() > limit ? cursor.apply(items.getLast()) : null);
        }
    }
}
