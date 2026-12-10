CREATE TABLE inbox (
    event_id uuid PRIMARY KEY,
    booking_id uuid NOT NULL,
    run_id text NOT NULL,
    processed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX inbox_run ON inbox (run_id);
CREATE TABLE tickets (
    id uuid PRIMARY KEY,
    booking_id uuid NOT NULL UNIQUE,
    event_id uuid NOT NULL REFERENCES inbox(event_id),
    show_id uuid NOT NULL,
    seat_id text NOT NULL,
    owner text NOT NULL,
    issued_at timestamptz NOT NULL,
    confirmed_at timestamptz NOT NULL,
    run_id text NOT NULL
);
CREATE INDEX tickets_owner ON tickets (owner, issued_at DESC, id DESC);
CREATE INDEX tickets_run ON tickets (run_id);
