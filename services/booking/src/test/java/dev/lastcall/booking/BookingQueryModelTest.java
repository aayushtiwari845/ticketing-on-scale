package dev.lastcall.booking;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class BookingQueryModelTest {
    @Test
    void receiptCursorPreservesMicrosecondsAndTheTieBreakingId() {
        var id = UUID.fromString("63f6136f-64db-4870-a50b-61fa9b5d4298");
        var timestamp = OffsetDateTime.parse("2026-12-01T14:10:01.123456+05:30");

        var cursor = BookingQueries.Cursor.parse(timestamp + "/" + id);

        assertThat(cursor.time()).isEqualTo(timestamp);
        assertThat(cursor.id()).isEqualTo(id);
        assertThatThrownBy(() -> BookingQueries.Cursor.parse(timestamp.toString()))
            .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void pageUsesTheLastVisibleItemAndExcludesTheLookaheadRow() {
        var page = Page.of(List.of("A", "B", "C"), 2, seatId -> seatId);
        assertThat(page.items()).containsExactly("A", "B");
        assertThat(page.nextCursor()).isEqualTo("B");

        var last = Page.of(List.of("A", "B"), 2, seatId -> seatId);
        assertThat(last.nextCursor()).isNull();
    }
}
