package session

import (
	"context"
	"sync"
	"sync/atomic"
	"time"

	"github.com/zmuxio/zmux-go"
)

// A relay encrypts and serializes a nested session on one byte stream. Bound
// bulk read-ahead before encryption so that short streams and datagrams do
// not have to wait for megabytes of reliable data to cross a slow PIPE.
type relayBacklog struct {
	mu       sync.Mutex
	producer *relayProducer
	outer    *zmux.Conn
	streams  map[*zmux.Stream]uint64
	cap      uint64 // zero means the normal stream buffer
	limited  atomic.Bool
	direct   bool
}

func (b *relayBacklog) attach(outer *zmux.Conn, st *zmux.Stream, p relayProducer, release func()) func() {
	if p[0] == nil {
		return release
	}
	b.mu.Lock()
	b.producer, b.outer = &p, outer
	b.update()
	b.add(st)
	b.mu.Unlock()
	return func() {
		b.mu.Lock()
		delete(b.streams, st)
		if b.producer == &p {
			b.producer, b.outer = nil, nil
			b.update()
		}
		b.mu.Unlock()
		release()
	}
}

func (b *relayBacklog) track(st *zmux.Stream) func() {
	b.mu.Lock()
	b.update()
	b.add(st)
	b.mu.Unlock()
	return func() {
		b.mu.Lock()
		delete(b.streams, st)
		b.mu.Unlock()
	}
}

func (b *relayBacklog) add(st *zmux.Stream) {
	if b.streams == nil {
		b.streams = make(map[*zmux.Stream]uint64)
	}
	original := uint64(st.SendBuffer())
	b.streams[st] = original
	if b.cap != 0 {
		st.SetSendBuffer(min(b.cap, original))
	}
}

func (b *relayBacklog) run(ctx context.Context, zc *zmux.Conn) {
	tick := time.NewTicker(200 * time.Millisecond)
	defer tick.Stop()
	for {
		b.mu.Lock()
		if b.cap != 0 || b.rate() != 0 {
			b.direct = directActive(zc.PipeStats())
		}
		b.update()
		b.mu.Unlock()
		select {
		case <-ctx.Done():
			return
		case <-zc.Context().Done():
			return
		case <-tick.C:
		}
	}
}

func (b *relayBacklog) rate() (limit int64) {
	if b.producer != nil {
		for _, p := range *b.producer {
			if p != nil {
				if n := p.Limit(); n > 0 && (limit == 0 || n < limit) {
					limit = n
				}
			}
		}
	}
	return limit
}

// update uses the live producer limits as a queue-sizing hint. The PIPE
// limiter still meters all encrypted bytes and owns the actual allowance.
// Use the outer path's minimum RTT so nested queueing can't grow the cap.
// b.mu is held by the caller.
func (b *relayBacklog) update() {
	if b.producer == nil && !b.direct {
		// A suspended session still holds its streams. Keep its last cap
		// until a new relay attaches or a direct path can drain them.
		return
	}
	var capacity uint64
	if limit := b.rate(); limit > 0 && !b.direct {
		// Allow for two legs of the relay and one 20 ms send quantum.
		// Round in 4 KiB pages to avoid retuning on small RTT changes.
		rtt := min(b.outer.ConnectionStats().MinRTT, time.Second)
		millis := 2*int64(rtt/time.Millisecond) + 20
		bytes := min(limit, 50*sendBuffer) * millis / 1000
		capacity = uint64(max(16<<10, min(sendBuffer, (bytes+4095)&^4095)))
	}
	if capacity == b.cap {
		return
	}
	b.cap = capacity
	b.limited.Store(capacity != 0)
	for st, original := range b.streams {
		if capacity == 0 {
			st.SetSendBuffer(original)
		} else {
			st.SetSendBuffer(min(capacity, original))
		}
	}
}
