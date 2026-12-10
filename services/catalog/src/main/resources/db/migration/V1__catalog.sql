CREATE TABLE events (
    id uuid PRIMARY KEY,
    title text NOT NULL,
    subtitle text NOT NULL,
    venue text NOT NULL,
    city text NOT NULL,
    starts_at timestamptz NOT NULL,
    run_id text NOT NULL
);
CREATE INDEX events_run ON events (run_id, id);
CREATE TABLE sections (
    event_id uuid NOT NULL REFERENCES events(id),
    id text NOT NULL,
    name text NOT NULL,
    rows integer NOT NULL CHECK (rows > 0),
    columns integer NOT NULL CHECK (columns > 0),
    PRIMARY KEY (event_id,id)
);
CREATE TABLE layout (
    event_id uuid NOT NULL,
    seat_id text NOT NULL,
    section text NOT NULL,
    row_number integer NOT NULL CHECK (row_number > 0),
    column_number integer NOT NULL CHECK (column_number > 0),
    PRIMARY KEY (event_id, seat_id),
    UNIQUE (event_id, section, row_number, column_number),
    FOREIGN KEY (event_id, section) REFERENCES sections(event_id,id)
);
CREATE INDEX layout_section ON layout (event_id, section, seat_id);
