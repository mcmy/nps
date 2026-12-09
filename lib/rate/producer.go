package rate

import (
	"errors"
	"io"
	"net"
	"time"

	"github.com/djylb/byterate"
)

// ProducerBudget is a live, unmetered ingress budget at an NPC. A session
// shares it across every forwarding stream using that configuration scope.
// The session serializes SetLimit.
type ProducerBudget struct {
	rate    byterate.Rate
	active  byterate.Switch
	packets packetGate
}

// Limit returns the live producer ceiling in bytes per second.
func (b *ProducerBudget) Limit() int64 { return b.rate.Limit() }

func (b *ProducerBudget) SetLimit(bps int64) {
	if old := b.rate.Limit(); old != bps {
		b.rate.SetFair(true)
		b.rate.SetBurst(20 * time.Millisecond)
		b.rate.Reset(bps)
		b.packets.reset(bps)
		if (old > 0) != (bps > 0) {
			b.active.Set(activeLimiter(&b.rate))
		}
	}
}

// ProducerPackets is used before sending whole datagrams onto a relay.
func ProducerPackets(budgets ...*ProducerBudget) PacketAdmission {
	var a PacketAdmission
	for i, b := range budgets {
		if b != nil {
			a.gates[i] = &b.packets
		}
	}
	return a
}

// ProducerStream paces the bytes produced by a relay exit or local service.
// The limiter is separate from server accounting, which runs at the relay.
func ProducerStream(c net.Conn, write bool, budgets ...*ProducerBudget) net.Conn {
	limit := producerLimit(budgets)
	if write {
		return byterate.NewConn(c, byterate.WithLimiters(nil, limit))
	}
	return byterate.NewConn(c, byterate.WithLimiters(limit, nil))
}

// ProducerReader limits read-ahead on a dedicated TCP producer before the
// corresponding bytes are paced onto the relay. An already blocked read
// can still complete from before an edit, so the relay writer owns pacing.
func ProducerReader(c net.Conn, budgets ...*ProducerBudget) net.Conn {
	var p producerReader
	p.Conn = c
	copy(p.budgets[:], budgets)
	p.Conn = tcpIngress(c, p.limit)
	return &p
}

type producerReader struct {
	net.Conn
	budgets [3]*ProducerBudget
}

func (r *producerReader) limit() int64 {
	var limit int64
	for _, b := range r.budgets {
		if b != nil {
			if n := b.rate.Limit(); n > 0 && (limit == 0 || n < limit) {
				limit = n
			}
		}
	}
	return limit
}

func (r *producerReader) Read(p []byte) (int, error) {
	if n := r.limit(); n > 0 {
		// About 8 ms of traffic, keeping a single read within 32 KiB.
		p = p[:min(len(p), int(max(1, min(32<<10, n/125))))]
	}
	return r.Conn.Read(p)
}

func (r *producerReader) CloseWrite() error {
	if half, ok := r.Conn.(interface{ CloseWrite() error }); ok {
		return half.CloseWrite()
	}
	return errors.ErrUnsupported
}

// ProducerWriter paces the outgoing records of one relay PIPE.
func ProducerWriter(w io.WriteCloser, budgets ...*ProducerBudget) io.WriteCloser {
	var limits [3]byterate.Limiter
	for i, b := range budgets {
		if b != nil {
			limits[i] = &b.rate
		}
	}
	return byterate.NewWriter(w, byterate.WithLimiter(byterate.NewHierarchy(limits[:]...)))
}

func producerLimit(budgets []*ProducerBudget) byterate.Limiter {
	var limiters [3]byterate.Limiter
	for i, b := range budgets {
		if b != nil {
			limiters[i] = &b.active
		}
	}
	return byterate.NewHierarchy(limiters[:]...)
}
