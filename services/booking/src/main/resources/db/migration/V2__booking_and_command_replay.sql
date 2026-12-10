CREATE TABLE bookings (
    id uuid PRIMARY KEY,
    hold_id uuid NOT NULL UNIQUE REFERENCES holds (id),
    event_id uuid NOT NULL,
    seat_id text NOT NULL,
    owner text NOT NULL,
    confirmed_at timestamptz NOT NULL,
    run_id text NOT NULL,
    UNIQUE (event_id, seat_id),
    FOREIGN KEY (event_id, seat_id) REFERENCES inventory (event_id, seat_id)
);
CREATE INDEX bookings_owner ON bookings (owner, confirmed_at DESC, id DESC);
CREATE INDEX bookings_run ON bookings (run_id);
CREATE TABLE command_results (
    owner text NOT NULL,
    operation text NOT NULL,
    command_key text NOT NULL,
    fingerprint text NOT NULL,
    response_status integer,
    response_body text,
    PRIMARY KEY (owner, operation, command_key),
    CHECK ((response_status IS NULL) = (response_body IS NULL))
);
