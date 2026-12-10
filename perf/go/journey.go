package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"sync/atomic"
	"time"
)

type item struct {
	ID        string `json:"id"`
	State     string `json:"state"`
	SeatID    string `json:"seatId"`
	Owner     string `json:"owner"`
	BookingID string `json:"bookingId"`
	ShowID    string `json:"showId"`
	IssuedAt  string `json:"issuedAt"`
}

type reply struct {
	ID          string `json:"id"`
	EventID     string `json:"eventId"`
	SeatID      string `json:"seatId"`
	HoldID      string `json:"holdId"`
	Code        string `json:"code"`
	ServerTime  string `json:"serverTime"`
	ExpiresAt   string `json:"expiresAt"`
	ConfirmedAt string `json:"confirmedAt"`
	Event       *item  `json:"event"`
	Sections    *struct {
		Items []item `json:"items"`
	} `json:"sections"`
	Items []item `json:"items"`
}

type call struct {
	route, path string
	auth, key   string
	hold        *holdRequest
	hot         bool
	valid       func(reply) bool
}

type holdRequest struct {
	EventID string `json:"eventId"`
	SeatID  string `json:"seatId"`
}

type destination struct {
	show    show
	section section
	seat    string
}

type session struct {
	driver *driver
	ctx    context.Context
	user   identity
	random uint32
	minute int
}

func (s *session) think() bool {
	return wait(s.ctx, 2*time.Second+time.Duration(s.next()*float64(3*time.Second)))
}

func (s *session) next() float64 {
	s.random = s.random*1664525 + 1013904223
	return float64(s.random) / 4294967296
}

func (s *session) progress() {
	now := time.Now()
	if s.driver.phase(now) != "measured" {
		return
	}
	minute := int(now.Sub(s.driver.plateau) / time.Minute)
	if minute != s.minute {
		s.driver.metrics.log(fmt.Sprintf("progress %d %s", minute, s.user.Subject))
		s.minute = minute
	}
}

func (d *driver) customer(ctx context.Context, user identity, index uint64) {
	authUser := identity{Subject: user.Subject, Token: "Bearer " + user.Token}
	s := &session{driver: d, ctx: ctx, user: authUser, random: uint32(index+1)*2654435761 + uint32(d.seed), minute: -1}
	if !wait(ctx, time.Duration(s.next()*float64(750*time.Millisecond))) {
		return
	}
	d.active.Add(1)
	defer d.active.Add(-1)
	d.metrics.log("started " + user.Subject)
	plateau := false
	for time.Now().Before(d.end) && ctx.Err() == nil {
		number := d.started.Add(1) - 1
		s.random = uint32(number+1)*2654435761 + uint32(d.seed)
		phase := d.phase(time.Now())
		if !plateau && phase == "measured" {
			d.metrics.log("plateau " + user.Subject)
			plateau = true
		}
		bucket := (number*37 + d.seed) % 100
		kind := "discover"
		if bucket >= 90 {
			kind = "book"
		} else if bucket >= 70 {
			kind = "account"
		}
		d.metrics.emit(point{Metric: "journey_starts", Value: 1, Phase: phase, Journey: kind})
		var completed bool
		switch kind {
		case "discover":
			completed = s.discover()
		case "account":
			completed = s.account(bucket)
		case "book":
			completed = s.book(number, bucket)
		}
		if completed {
			d.metrics.emit(point{Metric: "journey_completed", Value: 1, Phase: d.phase(time.Now()), Journey: kind})
		}
		if !s.think() {
			return
		}
	}
}

func (s *session) discover() bool {
	show := s.driver.shows[int(s.next()*float64(len(s.driver.shows)))]
	section := show.Sections[int(s.next()*float64(len(show.Sections)))]
	_, ok := s.api(call{route: "events", path: "/events?run=" + s.driver.run, valid: func(response reply) bool {
		for _, event := range response.Items {
			if event.ID == show.ID {
				return true
			}
		}
		return false
	}})
	if !ok || !s.think() {
		return false
	}
	_, ok = s.api(call{route: "detail", path: "/events/" + show.ID, valid: func(response reply) bool {
		return response.Event != nil && response.Event.ID == show.ID && response.Sections != nil && response.Sections.Items != nil
	}})
	if !ok || !s.think() {
		return false
	}
	_, ok = s.api(call{route: "availability", path: availability(show, section), valid: func(response reply) bool {
		for _, seat := range response.Items {
			if seat.Owner != "" || seat.SeatID == "" ||
				(seat.State != "AVAILABLE" && seat.State != "HELD" && seat.State != "BOOKED") {
				return false
			}
		}
		return len(response.Items) > 0
	}})
	return ok
}

func (s *session) account(bucket uint64) bool {
	bookings, ok := s.api(call{route: "bookings", path: "/me/bookings?limit=1", auth: s.user.Token,
		valid: func(response reply) bool { return len(response.Items) > 0 && response.Items[0].ID != "" }})
	if !ok || !s.think() {
		return false
	}
	id := bookings.Items[0].ID
	if bucket%2 == 1 {
		_, ok = s.api(call{route: "booking", path: "/bookings/" + id, auth: s.user.Token,
			valid: func(response reply) bool { return response.ID == id }})
	} else {
		_, ok = s.api(call{route: "tickets", path: "/me/tickets?bookingId=" + id, auth: s.user.Token,
			valid: func(response reply) bool { return response.Items != nil }})
	}
	if ok {
		s.progress()
	}
	return ok
}

func (s *session) book(number, bucket uint64) bool {
	d := s.driver
	hot := bucket >= 98
	ordinal := number/100*8 + bucket - 90
	target, ok := d.freshSeat(ordinal)
	if hot {
		show := d.shows[int(s.next()*float64(len(d.shows)))]
		lane := show.Sections[len(show.Sections)-1]
		target, ok = destination{show, lane, seatID(lane, int(number%uint64(lane.Columns)))}, true
	}
	if !ok {
		d.metrics.emit(point{Metric: "fresh_inventory_exhausted", Value: 1, Phase: d.phase(time.Now())})
		return false
	}
	_, ok = s.api(call{route: "availability", path: availability(target.show, target.section),
		valid: func(response reply) bool {
			for _, seat := range response.Items {
				if seat.SeatID == target.seat {
					return true
				}
			}
			return false
		}})
	if !ok || !s.think() {
		return false
	}
	key := d.run + "-" + strconv.FormatUint(number, 10)
	hold, ok := s.api(call{route: "hold", path: "/holds", auth: s.user.Token, key: key, hot: hot,
		hold: &holdRequest{target.show.ID, target.seat}, valid: func(response reply) bool {
			server, e1 := time.Parse(time.RFC3339Nano, response.ServerTime)
			expiry, e2 := time.Parse(time.RFC3339Nano, response.ExpiresAt)
			return response.ID != "" && response.EventID == target.show.ID && response.SeatID == target.seat &&
				e1 == nil && e2 == nil && expiry.After(server)
		}})
	if !ok || !s.think() {
		return false
	}
	receipt, ok := s.api(call{route: "confirm", path: "/holds/" + hold.ID + "/confirm", auth: s.user.Token, key: key,
		valid: func(response reply) bool {
			return response.ID != "" && response.HoldID == hold.ID &&
				response.EventID == target.show.ID && response.SeatID == target.seat
		}})
	if !ok {
		return false
	}
	d.metrics.emit(point{Metric: "confirm_success", Value: 1, Phase: d.phase(time.Now())})
	s.progress()
	for i := 0; i < 4; i++ {
		if !s.think() {
			return false
		}
		tickets, ok := s.api(call{route: "tickets", path: "/me/tickets?bookingId=" + receipt.ID, auth: s.user.Token,
			valid: func(response reply) bool {
				if response.Items == nil || len(response.Items) > 1 {
					return false
				}
				return len(response.Items) == 0 || (response.Items[0].BookingID == receipt.ID &&
					response.Items[0].ShowID == target.show.ID && response.Items[0].SeatID == target.seat)
			}})
		if !ok {
			break
		}
		if len(tickets.Items) > 0 {
			issued, e1 := time.Parse(time.RFC3339Nano, tickets.Items[0].IssuedAt)
			confirmed, e2 := time.Parse(time.RFC3339Nano, receipt.ConfirmedAt)
			if e1 == nil && e2 == nil {
				latency := float64(issued.Sub(confirmed).Milliseconds())
				phase := d.phase(time.Now())
				d.metrics.emit(point{Metric: "ticket_issuance_ms", Value: latency, Phase: phase})
				if phase == "measured" {
					d.latencyGates["issuance"].record(latency)
				}
				return true
			}
		}
	}
	return false
}

func (d *driver) freshSeat(ordinal uint64) (destination, bool) {
	show := d.shows[ordinal%uint64(len(d.shows))]
	withinShow := ordinal / uint64(len(d.shows))
	count := uint64(len(show.Sections) - 1)
	section := show.Sections[withinShow%count]
	position := int(withinShow / count)
	if position >= section.Rows*section.Columns {
		return destination{}, false
	}
	return destination{show, section, seatID(section, position)}, true
}

func seatID(section section, position int) string {
	return fmt.Sprintf("%s-R%02d-C%02d", section.ID, position/section.Columns+1, position%section.Columns+1)
}

func availability(show show, section section) string {
	return "/events/" + show.ID + "/sections/" + section.ID + "/availability"
}

func (s *session) api(c call) (reply, bool) {
	d := s.driver
	method, expectedStatus := http.MethodGet, http.StatusOK
	var body io.Reader
	if c.key != "" {
		method, expectedStatus = http.MethodPost, http.StatusCreated
	}
	if c.hold != nil {
		bytesJSON, _ := json.Marshal(c.hold)
		body = bytes.NewReader(bytesJSON)
	}
	request, err := http.NewRequestWithContext(s.ctx, method, d.base+"/api"+c.path, body)
	if err != nil {
		return reply{}, false
	}
	if c.auth != "" {
		request.Header.Set("Authorization", c.auth)
	}
	if c.key != "" {
		request.Header.Set("Idempotency-Key", c.key)
	}
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	start := time.Now()
	phase := d.phase(start)
	current := d.inflight.Add(1)
	if phase == "measured" {
		updatePeak(&d.measuredPeak, current)
	}
	d.metrics.emit(point{Metric: "request_started", Value: 1, Time: start, Phase: phase, Route: c.route})
	result, err := d.client.Do(request)
	payload, status, failure := reply{}, 0, ""
	if err != nil {
		failure = "transport"
		if netError, ok := err.(net.Error); ok && netError.Timeout() {
			failure = "transport-timeout"
		}
	} else {
		status = result.StatusCode
		limited := &io.LimitedReader{R: result.Body, N: 2 << 20}
		decode := json.NewDecoder(limited).Decode(&payload)
		_, read := io.Copy(io.Discard, limited)
		result.Body.Close()
		switch {
		case c.hot && status == 409 && (payload.Code == "SEAT_HELD" || payload.Code == "SEAT_SOLD"):
			failure = "expected-conflict"
		case status == 409:
			failure = "unexpected-conflict"
		case status != expectedStatus:
			failure = "http-" + strconv.Itoa(status)
		case decode != nil || read != nil || limited.N == 0 || !c.valid(payload):
			failure = "body"
		}
	}
	elapsed := float64(time.Since(start).Microseconds()) / 1000
	d.inflight.Add(-1)
	d.metrics.emit(point{Metric: "request_finished", Value: 1, Phase: phase, Route: c.route})
	outcome, unexpected := "success", 0.0
	if failure == "expected-conflict" {
		outcome = "conflict"
		d.metrics.emit(point{Metric: "expected_conflict", Value: 1, Phase: phase, Route: c.route})
	} else if failure != "" {
		outcome, unexpected = "error", 1
	}
	if phase == "measured" {
		if outcome == "success" {
			d.latencyGates[c.route].record(elapsed)
		}
		d.measuredTotal.Add(1)
		if unexpected == 1 {
			d.measuredErrors.Add(1)
		}
	}
	if c.route == "hold" && !c.hot && status == 409 {
		d.metrics.emit(point{Metric: "fresh_inventory_exhausted", Value: 1, Phase: phase})
	}
	d.metrics.emit(point{Metric: "route_latency", Value: elapsed, Phase: phase, Route: c.route, Outcome: outcome})
	d.metrics.emit(point{Metric: "unexpected_error", Value: unexpected, Phase: phase, Route: c.route, Failure: failure})
	return payload, failure == ""
}

func updatePeak(peak *atomic.Int64, value int64) {
	for old := peak.Load(); value > old; old = peak.Load() {
		if peak.CompareAndSwap(old, value) {
			return
		}
	}
}
