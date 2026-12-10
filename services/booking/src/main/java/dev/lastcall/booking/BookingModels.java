package dev.lastcall.booking;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;

record HoldRequest(@NotNull UUID eventId, @NotNull @Pattern(regexp = "[A-Z0-9-]{1,80}") String seatId) {}
record HoldReceipt(UUID id, UUID eventId, String seatId, OffsetDateTime expiresAt, OffsetDateTime serverTime) {}
record HoldStatus(UUID id, UUID eventId, String seatId, OffsetDateTime expiresAt, OffsetDateTime serverTime,
                  String state, UUID bookingId) {}
record BookingReceipt(UUID id, UUID holdId, UUID eventId, String seatId, OffsetDateTime confirmedAt) {}
record SeatState(String seatId, String state) {}
record Seat(UUID activeHoldId, OffsetDateTime holdUntil, UUID soldBookingId, String runId) {}
record Hold(UUID eventId, String seatId, String owner) {}
record Page<T>(List<T> items, String nextCursor) {
    static <T> Page<T> of(List<T> rows, int limit, java.util.function.Function<T, String> cursor) {
        var items = rows.subList(0, Math.min(limit, rows.size()));
        return new Page<>(items, rows.size() > limit ? cursor.apply(items.getLast()) : null);
    }
}
record CommandResponse(int status, Object body) {
    static CommandResponse error(int status, String code) {
        return new CommandResponse(status, Map.of("code", code));
    }
}
