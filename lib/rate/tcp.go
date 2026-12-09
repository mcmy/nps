package rate

import (
	"math"
	"net"
	"strings"
	"syscall"
	"time"

	"github.com/djylb/byterate"
)

// Allow for bytes in flight as well as 80 ms of scheduling headroom. Use
// milliseconds to avoid overflow with large bandwidths and long RTTs.
func receiveWindowBytes(limit int64, rtt time.Duration) int {
	ms := int64(80) + 2*min(rtt.Milliseconds(), int64(math.MaxInt32))
	if limit >= int64(math.MaxInt32)*1000/ms {
		return math.MaxInt32
	}
	return int(max(int64(16<<10), limit*ms/1000))
}

// TCPControl prepares a loopback producer socket for a rate fixed for the
// lifetime of its listener. Live caps use TCPIngress instead so changing the
// limit does not require renegotiating TCP window scale.
func TCPControl(limitBps int64) func(string, string, syscall.RawConn) error {
	if limitBps <= 0 || limitBps > 1<<20 {
		return nil
	}
	size := receiveWindowBytes(limitBps, 0)
	return func(network, address string, raw syscall.RawConn) error {
		if !strings.HasPrefix(network, "tcp") {
			return nil
		}
		host, _, _ := net.SplitHostPort(address)
		if !net.ParseIP(host).IsLoopback() {
			return nil
		}
		return raw.Control(func(fd uintptr) {
			// Do not force the kernel to allocate a larger fixed socket buffer.
			if initial, err := receiveBuffer(fd); err == nil && size < initial {
				_ = setReceiveBuffer(fd, size)
			}
		})
	}
}

// TCPIngress adapts the receive window of an owned TCP socket while it
// carries a rate-limited stream in the chosen visitor-relative direction.
// The group is the authoritative byte scheduler. Ingress tuning is advisory
// and never accounts for bytes itself.
func TCPIngress(c net.Conn, client *Rate, upload bool, entry ...*Directional) net.Conn {
	group := connectionGroup(client, entry)
	return tcpIngress(c, func() int64 { return tcpLimit(group, upload) })
}

func tcpLimit(group *byterate.Group, upload bool) int64 {
	var limit int64
	for g := group; g != nil; g = g.Parent() {
		rd, wr := g.Limiters()
		l := rd
		if upload {
			l = wr
		}
		if r, ok := l.(*byterate.Rate); ok {
			if bps := r.Limit(); bps > 0 && (limit == 0 || bps < limit) {
				limit = bps
			}
		}
	}
	return limit
}
