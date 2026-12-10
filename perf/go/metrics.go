package main

import (
	"bufio"
	"compress/gzip"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync/atomic"
	"time"
)

type point struct {
	Metric  string
	Value   float64
	Phase   string
	Route   string
	Journey string
	Outcome string
	Failure string
	Time    time.Time
	Log     string
}

type metrics struct {
	queue   chan point
	done    chan error
	dropped atomic.Uint64
}

type tags struct {
	Phase   string `json:"phase,omitempty"`
	Route   string `json:"route,omitempty"`
	Journey string `json:"journey,omitempty"`
	Outcome string `json:"outcome,omitempty"`
	Failure string `json:"failure,omitempty"`
}

type measurement struct {
	Time  time.Time `json:"time"`
	Value float64   `json:"value"`
	Tags  tags      `json:"tags"`
}

type row struct {
	Type   string      `json:"type"`
	Metric string      `json:"metric"`
	Data   measurement `json:"data"`
}

func newMetrics(dir string) (*metrics, error) {
	raw, err := os.Create(filepath.Join(dir, "metrics.json.gz"))
	if err != nil {
		return nil, err
	}
	progress, err := os.Create(filepath.Join(dir, "progress.log"))
	if err != nil {
		return nil, errors.Join(err, raw.Close())
	}
	m := &metrics{queue: make(chan point, 65536), done: make(chan error, 1)}
	go func() {
		compressed, err := gzip.NewWriterLevel(raw, gzip.BestSpeed)
		if err != nil {
			m.done <- errors.Join(err, raw.Close(), progress.Close())
			return
		}
		log := bufio.NewWriterSize(progress, 128*1024)
		encoder := json.NewEncoder(compressed)
		for p := range m.queue {
			if err != nil {
				continue
			}
			if p.Log != "" {
				_, err = fmt.Fprintln(log, p.Log)
				continue
			}
			err = encoder.Encode(row{"Point", p.Metric, measurement{
				p.Time.UTC(), p.Value, tags{p.Phase, p.Route, p.Journey, p.Outcome, p.Failure},
			}})
		}
		m.done <- errors.Join(err, log.Flush(), compressed.Close(), raw.Close(), progress.Close())
	}()
	return m, nil
}

func (m *metrics) emit(p point) {
	if p.Time.IsZero() {
		p.Time = time.Now()
	}
	select {
	case m.queue <- p:
	default:
		m.dropped.Add(1)
	}
}

func (m *metrics) log(line string) {
	m.emit(point{Log: line})
}

func (m *metrics) close() error {
	close(m.queue)
	err := <-m.done
	if count := m.dropped.Load(); count > 0 {
		return errors.Join(err, fmt.Errorf("generator output dropped %d samples", count))
	}
	return err
}
