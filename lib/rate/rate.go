// Package rate limits the bytes a client's connections transfer, on top of
// github.com/djylb/byterate.
package rate

import (
	"encoding/json"
	"sync"
	"sync/atomic"

	"github.com/djylb/byterate"
)

// Rate is a byte rate limiter shared by all connections of a client: their
// reads and writes are charged to the same bucket. A limit <= 0 means
// unlimited. The zero value is an unlimited, running Rate.
//
// Its JSON form is {"NowRate":...,"Limit":...}, the measured throughput and
// the limit in bytes per second. Decoding ignores both: they are runtime
// state, and the limit comes from the client's configuration.
type Rate struct {
	group     byterate.Group
	traffic   byterate.Counter
	l         byterate.Rate
	groupOnce sync.Once
	limitMu   sync.Mutex
	peer      atomic.Pointer[byterate.Counter]
	relay     *byterate.Switch // rate-only view, under limitMu
	packets   packetGate
}

type rateJSON struct {
	NowRate int64 `json:"NowRate"` // bytes/s
	Limit   int64 `json:"Limit"`   // bytes/s, 0 => unlimited
}

// NewRate returns a running Rate limited to limitBps bytes per second.
func NewRate(limitBps int64) *Rate {
	r := new(Rate)
	r.l.SetFair(true)
	r.l.SetLimit(limitBps)
	r.packets.reset(limitBps)
	return r
}

// Start undoes Stop, starting over with a full burst.
func (r *Rate) Start() {
	if r != nil {
		r.limitMu.Lock()
		r.l.Enable()
		if r.packets.current.Load() == nil {
			r.packets.reset(r.l.Limit())
		}
		r.limitMu.Unlock()
	}
}

// Stop lets all traffic pass unlimited and unmetered until Start, and wakes
// waiting connections.
func (r *Rate) Stop() {
	if r != nil {
		r.limitMu.Lock()
		r.l.Disable()
		r.packets.reset(0)
		r.limitMu.Unlock()
	}
}

// ResetLimit sets the limit, wakes waiting connections and starts over with a
// full burst.
func (r *Rate) ResetLimit(limitBps int64) {
	if r != nil {
		g := r.Group()
		r.limitMu.Lock()
		wasLimited := r.l.Limit() > 0
		r.l.Reset(limitBps)
		r.packets.reset(limitBps)
		if wasLimited != (limitBps > 0) {
			l := activeLimiter(&r.l)
			g.SetLimiters(l, l)
			if r.relay != nil {
				r.relay.Set(l)
			}
		}
		r.limitMu.Unlock()
	}
}

// Limit returns the limit in bytes per second, or 0 if unlimited.
func (r *Rate) Limit() int64 {
	if r == nil {
		return 0
	}
	return r.l.Limit()
}

// Now returns the measured throughput in bytes per second.
func (r *Rate) Now() int64 {
	if r == nil {
		return 0
	}
	read, written := r.traffic.Throughput()
	if peer := r.peer.Load(); peer != nil {
		otherRead, otherWritten := peer.Throughput()
		read, written = read+otherRead, written+otherWritten
	}
	return read + written
}

func (r *Rate) MarshalJSON() ([]byte, error) {
	if r == nil {
		return []byte("null"), nil
	}
	return json.Marshal(rateJSON{NowRate: r.Now(), Limit: r.Limit()})
}

// CurrentRates reports visitor uploads and downloads, without changing the
// legacy combined limiter or its JSON representation.
func (r *Rate) CurrentRates() (int64, int64) {
	if r == nil {
		return 0, 0
	}
	download, upload := r.Group().Traffic().Throughput()
	if peer := r.peer.Load(); peer != nil {
		otherUpload, otherDownload := peer.Throughput()
		upload, download = upload+otherUpload, download+otherDownload
	}
	return upload, download
}

// Group is the client level, with a single combined rate and a global parent.
func (r *Rate) Group() *byterate.Group {
	if r == nil {
		return RootGroup()
	}
	r.groupOnce.Do(func() {
		r.l.SetFair(true)
		_ = r.group.SetParent(RootGroup())
		l := activeLimiter(&r.l)
		r.group.SetLimiters(l, l)
		_ = r.group.SetTraffic(&r.traffic) // r's own Counter: no overlap
		r.traffic.SampleEverySecond()
	})
	return &r.group
}

// peerCounter accounts for the target side of client-to-client relay streams.
// Their reads are uploads from this client, the reverse of its usual relays.
func (r *Rate) peerCounter() *byterate.Counter {
	if c := r.peer.Load(); c != nil {
		return c
	}
	c := new(byterate.Counter)
	c.SampleEverySecond()
	if r.peer.CompareAndSwap(nil, c) {
		return c
	}
	return r.peer.Load()
}

// relayLimits publishes the same bucket without its normal accounting or
// global parent. Both legs of a peer relay already share one global charge.
func (r *Rate) relayLimits() byterate.Limiter {
	r.limitMu.Lock()
	defer r.limitMu.Unlock()
	if r.relay == nil {
		r.relay = byterate.NewSwitch(activeLimiter(&r.l))
	}
	return r.relay
}

// An inactive level has no rate work; its Group still counts bytes and can
// publish the same bucket to established connections when activated.
func activeLimiter(r *byterate.Rate) byterate.Limiter {
	if r.Limit() > 0 {
		return r
	}
	return nil
}
