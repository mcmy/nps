package rate

import (
	"crypto/tls"
	"errors"
	"net"
	"sync"
	"syscall"
	"time"

	"github.com/djylb/byterate"
	"github.com/djylb/netx"
	"golang.org/x/sys/unix"
)

type receiveWindow struct {
	raw               syscall.RawConn
	next              time.Time
	limit             int64
	original, applied int
}

func newReceiveWindow(tcp *net.TCPConn) *receiveWindow {
	raw, err := tcp.SyscallConn()
	if err != nil {
		return nil
	}
	return &receiveWindow{raw: raw}
}

// The serialized reader samples at most once per second unless the active
// budget changed. This only runs on sockets dedicated to a single stream.
func (w *receiveWindow) update(limit int64) {
	if limit == 0 && w.applied == 0 {
		w.limit = 0
		return
	}
	now := time.Now()
	if limit == w.limit && now.Before(w.next) {
		return
	}
	w.limit, w.next = limit, now.Add(time.Second)
	_ = w.raw.Control(func(fd uintptr) { w.tune(fd, limit) })
}

// TCP_WINDOW_CLAMP bounds the advertised window while leaving kernel
// receive-memory autotuning enabled. Keep the negotiated TCP scale.
func (w *receiveWindow) tune(fd uintptr, limit int64) {
	current, err := unix.GetsockoptInt(int(fd), unix.IPPROTO_TCP, unix.TCP_WINDOW_CLAMP)
	if err != nil || current <= 0 {
		return
	}
	// Autotuning may raise the clamp after our last sample.
	if current != w.applied {
		w.original = current
	}
	size := w.original
	if limit > 0 {
		info, err := unix.GetsockoptTCPInfo(int(fd), unix.IPPROTO_TCP, unix.TCP_INFO)
		if err != nil || info.Rtt == 0 {
			return
		}
		// On loopback and jumbo-MTU links an established socket may use very
		// large segments. A window below a few segments can stall window updates.
		size = max(receiveWindowBytes(limit, time.Duration(info.Rtt)*time.Microsecond), 4*int(info.Advmss))
		if w.applied == 0 {
			if size >= current {
				return
			}
			// Leave slow start alone while userspace keeps up. A large advertised
			// window alone does not imply that data is actually queued.
			queued, err := unix.IoctlGetUint32(int(fd), unix.TIOCINQ)
			if err != nil || queued < uint32(size/2) {
				return
			}
		}
		size = min(size, w.original)
	}
	if size != current && unix.SetsockoptInt(int(fd), unix.IPPROTO_TCP, unix.TCP_WINDOW_CLAMP, size) != nil {
		return
	}
	w.applied = size
	if limit == 0 {
		w.applied = 0
	}
}

type tcpIngressConn struct {
	net.Conn
	mu     sync.Mutex
	window *receiveWindow
	group  *byterate.Group
	upload bool
}

func tcpIngress(c net.Conn, group *byterate.Group, upload bool) net.Conn {
	// Limit socket inspection to wrappers known to carry this one TCP
	// connection. Changing the receive window of a multiplexed carrier
	// would also change unrelated streams.
	raw := c
	for {
		switch v := raw.(type) {
		case *net.TCPConn:
			if tcpLimit(group, upload) > 0 {
				if window := newReceiveWindow(v); window != nil {
					return &tcpIngressConn{Conn: c, window: window, group: group, upload: upload}
				}
			}
			return c
		case *tls.Conn:
			raw = v.NetConn()
		case *netx.PrefixConn:
			raw = v.NetConn()
		default:
			return c
		}
	}
}

func (c *tcpIngressConn) Read(p []byte) (int, error) {
	c.mu.Lock()
	c.window.update(tcpLimit(c.group, c.upload))
	c.mu.Unlock()
	return c.Conn.Read(p)
}

func (c *tcpIngressConn) CloseWrite() error {
	if closeWriter, ok := c.Conn.(interface{ CloseWrite() error }); ok {
		return closeWriter.CloseWrite()
	}
	return errors.ErrUnsupported
}
