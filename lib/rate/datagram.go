package rate

import (
	"context"
	"net"
	"sync/atomic"
	"time"

	"github.com/djylb/byterate"
	"github.com/djylb/netx"
)

const packetBurst = int64(20 * time.Millisecond)

var packetClock = time.Now()

// A packetGate bounds bytes entering UDP queues. Its short burst is separate
// from the forwarding bucket, which still charges the accepted payload once.
// Whole packets may borrow from the next interval while there is no debt.
type packetGate struct {
	current atomic.Pointer[packetGeneration]
}

type packetGeneration struct {
	bps   int64
	burst int64
	debt  atomic.Int64
}

func (g *packetGate) reset(bps int64) {
	g.resetWithMinBurst(bps, 0)
}

func (g *packetGate) resetWithMinBurst(bps, minBurstBytes int64) {
	var next *packetGeneration
	if bps > 0 {
		burst := max(packetBurst, minBurstBytes*int64(time.Second)/bps)
		next = &packetGeneration{bps: bps, burst: burst}
		next.debt.Store(time.Since(packetClock).Nanoseconds() - burst)
	}
	g.current.Store(next)
}

// PacketAdmission is a shared ingress budget to check before queueing a
// complete datagram. Unlimited traffic costs only atomic loads.
type PacketAdmission struct {
	gates [4]*packetGate
}

func (a PacketAdmission) Allow(n int) bool {
	_, ok := a.Admit(n)
	return ok
}

// Admit returns a monotonic queue timestamp when a limit applies. An
// unlimited packet has a zero timestamp and needs no per-packet clock read.
func (a PacketAdmission) Admit(n int) (time.Time, bool) {
	var paid [4]*packetGeneration
	var costs [4]int64
	var stamp time.Time
	var now int64
	for i, gate := range a.gates {
		if gate == nil {
			continue
		}
		g := gate.current.Load()
		if g == nil {
			continue
		}
		if stamp.IsZero() {
			stamp = time.Now()
			now = stamp.Sub(packetClock).Nanoseconds()
		}
		if n <= 0 {
			return stamp, true
		}
		cost := 1 + (int64(n)*int64(time.Second)-1)/g.bps
		for {
			old := g.debt.Load()
			if old > now {
				for j, prev := range paid[:i] {
					if prev != nil {
						prev.debt.Add(-costs[j])
					}
				}
				return time.Time{}, false
			}
			if g.debt.CompareAndSwap(old, max(old, now-g.burst)+cost) {
				paid[i], costs[i] = g, cost
				break
			}
		}
	}
	return stamp, true
}

// Limited reports whether the currently published ingress policy has any
// positive limit. No clocks, allocation, or mutations are needed.
func (a PacketAdmission) Limited() bool {
	for _, gate := range a.gates {
		if gate != nil && gate.current.Load() != nil {
			return true
		}
	}
	return false
}

// PeerPacketAdmission protects a client-to-client relay's incoming UDP
// queues. Use it only after selecting relay, on the complete UDP payload.
func PeerPacketAdmission(source, target, shared *Rate) PacketAdmission {
	a := PacketAdmission{gates: [4]*packetGate{&globalPackets, packetGateOf(source)}}
	if target != source {
		a.gates[2] = packetGateOf(target)
	}
	a.gates[3] = packetGateOf(shared)
	return a
}

func packetGateOf(r *Rate) *packetGate {
	if r == nil {
		return nil
	}
	return &r.packets
}

type visitorIngress struct {
	net.PacketConn
	admission PacketAdmission
}

// NewVisitorIngress drops excess uploads before the socket reader dispatches
// them into per-session queues. Downloads are paced by the session.
func NewVisitorIngress(pc net.PacketConn, client *Rate, entry *Directional) net.PacketConn {
	return &visitorIngress{PacketConn: pc, admission: VisitorPacketAdmission(client, entry)}
}

// VisitorPacketAdmission is the policy of packets entering a server task.
func VisitorPacketAdmission(client *Rate, entry *Directional) PacketAdmission {
	a := PacketAdmission{gates: [4]*packetGate{&globalPackets, packetGateOf(client)}}
	if entry != nil {
		a.gates[2], a.gates[3] = &entry.uploadPackets, &entry.combinedPackets
	}
	return a
}

func (c *visitorIngress) ReadFrom(p []byte) (int, net.Addr, error) {
	for {
		n, addr, err := c.PacketConn.ReadFrom(p)
		if err != nil || c.admission.Allow(n) {
			return n, addr, err
		}
	}
}

// DatagramFlows paces queued packets without taking the pooled message path
// away from netx. Ready waits for previous datagrams' debt and Done charges
// the transmitted packet as a whole.
func DatagramFlows(client *Rate, entry *Directional, uploadPayload func(int64) int64) (upload, download *netx.RelayFlow) {
	g := connectionGroup(client, []*Directional{entry})
	return datagramFlow(g, true, uploadPayload), datagramFlow(g, false, nil)
}

func datagramFlow(group *byterate.Group, upload bool, payload func(int64) int64) *netx.RelayFlow {
	limit := group.Reads()
	if upload {
		limit = group.Writes()
	}
	return &netx.RelayFlow{
		Wait: func(ctx context.Context, size int64) (int64, error) {
			for g := group; g != nil; g = g.Parent() {
				read, write := g.Limiters()
				active := read
				if upload {
					active = write
				}
				if active != nil {
					_, err := limit.Ready(ctx, 1)
					return size, err
				}
			}
			// The accounting hierarchy still charges every forwarded packet.
			return size, ctx.Err()
		},
		Done: func(size int64) error {
			if payload != nil {
				size = payload(size)
			}
			return limit.Charge(size)
		},
	}
}

// NewBackendDatagramConn meters payloads on the backend side of a UDP session.
func NewBackendDatagramConn(c net.Conn, client *Rate, entry *Directional) *byterate.Conn {
	g := connectionGroup(client, []*Directional{entry})
	return byterate.NewConn(c, byterate.WithDatagram(), byterate.WithLimiters(g.Reads(), g.Writes()))
}
