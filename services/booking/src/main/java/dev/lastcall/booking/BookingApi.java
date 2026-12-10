package dev.lastcall.booking;

import java.time.DateTimeException;
import java.util.Map;
import java.util.UUID;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import dev.lastcall.platform.ApiErrors;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api")
@Import(ApiErrors.class)
class BookingApi {
    private final Allocation allocation;
    private final BookingQueries queries;

    BookingApi(Allocation allocation, BookingQueries queries) {
        this.allocation = allocation;
        this.queries = queries;
    }

    @GetMapping("/events/{id}/sections/{section}/availability")
    Page<SeatState> availability(@PathVariable UUID id, @PathVariable @Size(max = 80) String section,
                                @RequestParam(defaultValue = "") @Size(max = 80) String after,
                                @RequestParam(defaultValue = "96") @Min(1) @Max(250) int limit) {
        return queries.availability(id, section, after, limit);
    }

    @PostMapping("/holds")
    ResponseEntity<String> hold(@AuthenticationPrincipal Jwt jwt,
            @RequestHeader("Idempotency-Key") @Pattern(regexp = "[A-Za-z0-9._:-]{1,128}") String key,
            @Valid @RequestBody HoldRequest request) {
        return response(allocation.hold(jwt.getSubject(), key, request));
    }

    @PostMapping("/holds/{id}/confirm")
    ResponseEntity<String> confirm(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
            @RequestHeader("Idempotency-Key") @Pattern(regexp = "[A-Za-z0-9._:-]{1,128}") String key) {
        return response(allocation.confirm(jwt.getSubject(), key, id));
    }

    @GetMapping("/holds/{id}")
    ResponseEntity<?> holdStatus(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return queries.hold(jwt.getSubject(), id).<ResponseEntity<?>>map(ResponseEntity::ok)
            .orElseGet(() -> ResponseEntity.status(404).body(Map.of("code", "HOLD_NOT_FOUND")));
    }

    @GetMapping("/bookings/{id}")
    ResponseEntity<?> booking(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return queries.booking(jwt.getSubject(), id).<ResponseEntity<?>>map(ResponseEntity::ok)
            .orElseGet(() -> ResponseEntity.status(404).body(Map.of("code", "BOOKING_NOT_FOUND")));
    }

    @GetMapping("/me/bookings")
    ResponseEntity<?> bookings(@AuthenticationPrincipal Jwt jwt,
            @RequestParam(defaultValue = "") @Size(max = 100) String after,
            @RequestParam(defaultValue = "20") @Min(1) @Max(100) int limit) {
        try {
            return ResponseEntity.ok(queries.bookings(jwt.getSubject(), BookingQueries.Cursor.parse(after), limit));
        } catch (IllegalArgumentException | DateTimeException error) {
            return ResponseEntity.badRequest().body(Map.of("code", "INVALID_CURSOR"));
        }
    }

    private ResponseEntity<String> response(CommandReplay.StoredResponse result) {
        return ResponseEntity.status(result.status()).contentType(MediaType.APPLICATION_JSON).body(result.body());
    }
}
