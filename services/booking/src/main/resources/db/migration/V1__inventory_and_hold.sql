CREATE TABLE inventory (
    event_id uuid NOT NULL,
    seat_id text NOT NULL,
    section text NOT NULL,
    run_id text NOT NULL,
    active_hold_id uuid,
    hold_until timestamptz,
    sold_booking_id uuid,
    PRIMARY KEY (event_id, seat_id),
    CHECK ((active_hold_id IS NULL) = (hold_until IS NULL)),
    CHECK (sold_booking_id IS NULL OR active_hold_id IS NULL)
);
CREATE INDEX inventory_section ON inventory (event_id, section, seat_id);
CREATE INDEX inventory_expired ON inventory (hold_until) WHERE active_hold_id IS NOT NULL;
CREATE INDEX inventory_run ON inventory (run_id);
CREATE TABLE holds (
    id uuid PRIMARY KEY,
    event_id uuid NOT NULL,
    seat_id text NOT NULL,
    owner text NOT NULL,
    expires_at timestamptz NOT NULL,
    FOREIGN KEY (event_id, seat_id) REFERENCES inventory (event_id, seat_id)
);
