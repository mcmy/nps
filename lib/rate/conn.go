package rate

import (
	"io"
	"net"

	"github.com/djylb/byterate"
)

// NewRateConn limits conn's reads and writes together by r and by the global
// limit and optional per-entry directional limits, and counts global traffic;
// conn is a connection to an
// npc. A net.Conn stays a net.Conn. A nil r leaves only the global limit.
// Close wakes a Read or Write waiting for a limit.
func NewRateConn(conn io.ReadWriteCloser, r *Rate, entry ...*Directional) io.ReadWriteCloser {
	group := connectionGroup(r, entry)
	limits := byterate.WithLimiters(group.Reads(), group.Writes())

	if c, ok := conn.(net.Conn); ok {
		return byterate.NewConn(c, limits)
	}
	return byterate.NewStream(conn, limits)
}

// connectionGroup is the Group that limits one standalone wrapper: r's, under
// the global limit, with each non-nil entry's directional limits on top.
func connectionGroup(r *Rate, entry []*Directional) *byterate.Group {
	group := r.Group()
	for _, e := range entry {
		if e != nil {
			group = e.connectionGroup(group)
		}
	}
	return group
}

// NewVisitorPacketConn limits and counts the datagrams of pc, a socket that
// visitors send to, as NewRateConn does for a connection to an npc: by r, by
// the global limit and by the optional per-entry directional limits. The
// directions are those of the visitor, so datagrams read from pc are uploads
// and datagrams written to it downloads. Datagrams that the limits do not
// let through at once are dropped instead of waiting, as a full socket buffer
// drops them.
func NewVisitorPacketConn(pc net.PacketConn, r *Rate, entry ...*Directional) *byterate.PacketConn {
	group := connectionGroup(r, entry)
	return byterate.NewPacketConn(pc, byterate.WithLimiters(group.Writes(), group.Reads()), byterate.WithDrop())
}

// NewPeerRelayConn applies the global ceiling, both clients’ combined ceilings,
// and the task’s combined ceiling to a target-facing relay payload connection.
// The task must share one Rate across all its streams and datagrams. Use
// ResetLimit on that same Rate when its configured limit changes.
//
// The global meter counts each byte once. A write is an upload for the source
// client and a download for the target client. Packet clients must call this
// after removing transport framing. This wrapper owns no forwarding slot or
// flow quota, and should only be used for traffic relayed by the server.
func NewPeerRelayConn(conn net.Conn, source, target, shared *Rate, datagram bool) *byterate.Conn {
	if source == target {
		target = nil
	}
	read, write, targetTraffic := PeerRelayLimits(source.Group(), target, shared)
	opts := []byterate.Option{byterate.WithLimiters(read, write)}
	if targetTraffic != nil {
		opts = append(opts, byterate.WithCounter(targetTraffic))
	}
	if datagram {
		opts = append(opts, byterate.WithDatagram())
	}
	return byterate.NewConn(conn, opts...)
}

// PeerRelayLimits supplies the same hierarchy to a caller that relays its
// own streams. The source group includes its ancestor rates and counters.
// The target counter uses the relay's read/write orientation.
func PeerRelayLimits(source *byterate.Group, target, shared *Rate) (read, write byterate.Limiter, targetTraffic *byterate.Counter) {
	var taskLimit, targetLimit byterate.Limiter
	if shared != nil {
		taskLimit = shared.relayLimits()
	}
	if target != nil {
		targetLimit = target.relayLimits()
		targetTraffic = target.peerCounter()
	}
	return byterate.NewHierarchy(source.Reads(), targetLimit, taskLimit),
		byterate.NewHierarchy(source.Writes(), targetLimit, taskLimit), targetTraffic
}

// PeerRelayRates returns the byte ceilings of a managed PIPE as one flat
// hierarchy. Reserve against the underlying live rates together so that debt
// at one endpoint does not delay entry into the next endpoint's queue.
// The caller accounts for each group's traffic when settling the splice.
func PeerRelayRates(source, target, shared *Rate, entry *Directional) (read, write byterate.Limiter, targetTraffic *byterate.Counter) {
	common := []byterate.Limiter{&globalRate}
	if source != nil {
		common = append(common, &source.l)
	}
	if target != nil && target != source {
		common = append(common, &target.l)
		targetTraffic = target.peerCounter()
	}
	if shared != nil {
		common = append(common, &shared.l)
	}
	if entry == nil {
		limit := byterate.NewHierarchy(common...)
		return limit, limit, targetTraffic
	}
	return byterate.NewHierarchy(append(common, &entry.download)...),
		byterate.NewHierarchy(append(common, &entry.upload)...), targetTraffic
}
