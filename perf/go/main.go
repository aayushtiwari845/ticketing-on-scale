package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

type identity struct {
	Subject string `json:"subject"`
	Token   string `json:"token"`
}

type section struct {
	ID      string `json:"id"`
	Rows    int    `json:"rows"`
	Columns int    `json:"columns"`
}

type show struct {
	ID       string    `json:"id"`
	Sections []section `json:"sections"`
}

type latencyGate struct {
	limit float64
	total atomic.Uint64
	late  atomic.Uint64
}

func (gate *latencyGate) record(value float64) {
	gate.total.Add(1)
	if value > gate.limit {
		gate.late.Add(1)
	}
}

func latencyGates() map[string]*latencyGate {
	return map[string]*latencyGate{
		"events": {limit: 300}, "detail": {limit: 300}, "availability": {limit: 300},
		"bookings": {limit: 300}, "booking": {limit: 300}, "tickets": {limit: 300},
		"hold": {limit: 750}, "confirm": {limit: 750}, "issuance": {limit: 5000},
	}
}

type driver struct {
	start, plateau, end time.Time
	run, base           string
	seed                uint64
	shows               []show
	client              *http.Client
	metrics             *metrics
	started             atomic.Uint64
	active              atomic.Int64
	inflight            atomic.Int64
	measuredPeak        atomic.Int64
	measuredTotal       atomic.Uint64
	measuredErrors      atomic.Uint64
	latencyGates        map[string]*latencyGate
}

func main() {
	if len(os.Args) == 2 && os.Args[1] == "-version" {
		fmt.Printf("lastcall-load v1.0.0 %s %s/%s\n", runtime.Version(), runtime.GOOS, runtime.GOARCH)
		return
	}
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run() error {
	runID, output := os.Getenv("RUN_ID"), os.Getenv("OUT_DIR")
	count, warm, measure := number("VUS"), number("WARMUP_S"), number("MEASURE_S")
	if count < 1 || count > 12000 || warm < 1 || measure < 60 || runID == "" || output == "" || number("RATE") != 0 {
		return errors.New("Expected a seeded, closed-model workload with RUN_ID, OUT_DIR, VUS, WARMUP_S and MEASURE_S")
	}
	var users []identity
	var shows []show
	if err := loadJSON(".local/credentials.json", &users); err != nil {
		return err
	}
	if err := loadJSON(filepath.Join(".local", runID+"-shows.json"), &shows); err != nil {
		return err
	}
	if len(users) < count || len(shows) == 0 {
		return errors.New("Insufficient identities or event inventory")
	}
	for _, show := range shows {
		if len(show.Sections) < 2 {
			return errors.New("A benchmark event needs fresh and contested sections")
		}
	}
	metrics, err := newMetrics(output)
	if err != nil {
		return err
	}
	base := os.Getenv("BASE_URL")
	if base == "" {
		base = "http://127.0.0.1:8080"
	}
	transport := &http.Transport{
		DialContext:         (&net.Dialer{Timeout: 3 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		TLSHandshakeTimeout: 3 * time.Second,
		MaxIdleConns:        count + 64, MaxIdleConnsPerHost: count + 64,
		IdleConnTimeout: 45 * time.Second,
	}
	defer transport.CloseIdleConnections()
	start := time.Now()
	plateau := start.Add(time.Duration(warm) * time.Second)
	end := plateau.Add(time.Duration(measure) * time.Second)
	d := &driver{latencyGates: latencyGates(), start: start, plateau: plateau, end: end, run: runID, base: base, shows: shows, metrics: metrics,
		seed: uint64(number("WORKLOAD_SEED")), client: &http.Client{Transport: transport, Timeout: 5 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	metrics.log(fmt.Sprintf("scenario_start %d", start.UnixMilli()))
	ctx, cancel := context.WithDeadline(context.Background(), end.Add(20*time.Second))
	defer cancel()
	sampled := make(chan struct{})
	go func() {
		defer close(sampled)
		d.sample(ctx, cancel)
	}()
	var workers sync.WaitGroup
	for index, user := range users[:count] {
		workers.Go(func() {
			delay := time.Duration(index) * (time.Duration(warm)*time.Second - time.Second) / time.Duration(count)
			if wait(ctx, time.Until(start.Add(delay))) {
				d.customer(ctx, user, uint64(index))
			}
		})
	}
	workers.Wait()
	cancel()
	<-sampled
	metrics.emit(point{Metric: "inflight_peak", Value: float64(d.measuredPeak.Load()), Phase: "measured"})
	if err := metrics.close(); err != nil {
		return err
	}
	if d.measuredTotal.Load() == 0 || float64(d.measuredErrors.Load())/float64(d.measuredTotal.Load()) >= 0.01 {
		return errors.New("Measured error threshold was not met")
	}
	return nil
}

func (d *driver) sample(ctx context.Context, cancel context.CancelFunc) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	badSamples := 0
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			d.metrics.emit(point{Metric: "vus", Value: float64(d.active.Load())})
			if now.Before(d.plateau.Add(time.Minute)) || now.After(d.end) {
				continue
			}
			reason := ""
			total := d.measuredTotal.Load()
			if total > 0 && float64(d.measuredErrors.Load())/float64(total) >= 0.01 {
				reason = "sustained unexpected errors exceeded 1%"
			}
			for route, gate := range d.latencyGates {
				if samples := gate.total.Load(); samples >= 100 && gate.late.Load()*20 > samples {
					reason = "sustained p95 threshold breach for " + route
					break
				}
			}
			if reason == "" {
				badSamples = 0
			} else {
				badSamples++
				if badSamples == 5 {
					d.metrics.log("aborted: " + reason)
					cancel()
				}
			}
		}
	}
}

func number(name string) int {
	value, _ := strconv.Atoi(os.Getenv(name))
	return value
}

func loadJSON(path string, target any) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	return json.NewDecoder(file).Decode(target)
}

func wait(ctx context.Context, delay time.Duration) bool {
	if delay <= 0 {
		return ctx.Err() == nil
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func (d *driver) phase(now time.Time) string {
	if now.Before(d.plateau) {
		return "warmup"
	}
	if now.Before(d.end) {
		return "measured"
	}
	return "drain"
}
