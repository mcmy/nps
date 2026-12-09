package proxy

import (
	"net"
	"net/netip"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"github.com/djylb/netx/deadline"
	"github.com/djylb/nps/lib/conn"
	"github.com/djylb/nps/lib/rate"
)

const (
	udpBufferSize       = 2 << 10
	udpLimitedPackets   = 16
	udpLimitedBytes     = 65535
	udpQueuedPacketLife = 200 * time.Millisecond
	udpAcceptBacklog    = 128
)

var udpSmallBuffers = sync.Pool{New: func() any {
	buf := make([]byte, udpBufferSize)
	return &buf
}}
var udpEpoch = time.Now()

type queuedPacket struct {
	buf     *[]byte
	expires time.Duration // since udpEpoch, zero for a packet without expiry
}

func (p queuedPacket) release() {
	if cap(*p.buf) == udpBufferSize {
		udpSmallBuffers.Put(p.buf)
	}
}

// udpQueue is the socket-side queue of a visitor session. The first packet
// may wait for the backend dial. Limited subsequent packets expire while the
// backend is unavailable. Both the packet and retained buffer counts are
// bounded before making a copy.
type udpQueue struct {
	mu            sync.Mutex
	packets       []queuedPacket
	head, count   int
	bytes         int
	ready, closed chan struct{}
	read, write   deadline.Deadline
}

func (q *udpQueue) push(b []byte, stamp time.Time, first bool) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	select {
	case <-q.closed:
		return false
	default:
	}
	packets, budget := udpSessionQueue, udpSessionQueue*udpBufferSize
	var expires time.Duration
	if !stamp.IsZero() {
		packets, budget = udpLimitedPackets, udpLimitedBytes
		age := stamp.Sub(udpEpoch)
		q.expire(age)
		if !first {
			expires = age + udpQueuedPacketLife
		}
	}
	if q.count >= packets || q.bytes+max(len(b), udpBufferSize) > budget {
		return false
	}
	p := queuedPacket{expires: expires}
	if len(b) <= udpBufferSize {
		p.buf = udpSmallBuffers.Get().(*[]byte)
		*p.buf = (*p.buf)[:len(b)]
	} else {
		buf := make([]byte, len(b))
		p.buf = &buf
	}
	copy(*p.buf, b)
	if q.count == len(q.packets) {
		ring := make([]queuedPacket, min(max(4, len(q.packets)*2), packets))
		for i := range q.count {
			ring[i] = q.packets[(q.head+i)%len(q.packets)]
		}
		q.packets, q.head = ring, 0
	}
	q.packets[(q.head+q.count)%len(q.packets)] = p
	q.count++
	q.bytes += cap(*p.buf)
	select {
	case q.ready <- struct{}{}:
	default:
	}
	return true
}

// pop and expire are called with q.mu held.
func (q *udpQueue) pop() queuedPacket {
	p := q.packets[q.head]
	q.packets[q.head] = queuedPacket{}
	q.head = (q.head + 1) % len(q.packets)
	q.count--
	q.bytes -= cap(*p.buf)
	if q.count == 0 && len(q.packets) > 4 {
		q.packets, q.head = nil, 0
	}
	return p
}

func (q *udpQueue) expire(now time.Duration) {
	for q.count > 0 {
		p := q.packets[q.head]
		if p.expires == 0 || now < p.expires {
			break
		}
		q.pop().release()
	}
}

func (q *udpQueue) next(policy rate.PacketAdmission) (queuedPacket, error) {
	for {
		q.mu.Lock()
		select {
		case <-q.closed:
			q.mu.Unlock()
			return queuedPacket{}, net.ErrClosed
		default:
		}
		expired := q.read.Done()
		select {
		case <-expired:
			q.mu.Unlock()
			return queuedPacket{}, os.ErrDeadlineExceeded
		default:
		}
		if q.count > 0 && q.packets[q.head].expires != 0 && policy.Limited() {
			q.expire(time.Since(udpEpoch))
		}
		if q.count != 0 {
			p := q.pop()
			q.mu.Unlock()
			return p, nil
		}
		q.mu.Unlock()
		select {
		case <-q.closed:
		case <-q.ready:
		case <-expired:
		}
	}
}

func (q *udpQueue) close() {
	q.mu.Lock()
	defer q.mu.Unlock()
	close(q.closed)
	for q.count > 0 {
		q.pop().release()
	}
	q.packets = nil
	q.read.Stop()
	q.write.Stop()
}

// limitedUDPListener keeps the stock udpflow listener for NPC direct
// access. The NPS socket already has remote-only flow keys because of its
// ingress admission wrapper, so the controlled listener uses the same keys.
type limitedUDPListener struct {
	socket *net.UDPConn
	policy rate.PacketAdmission
	allow  func(net.Addr) bool
	accept chan *limitedUDPConn
	done   chan struct{}
	wg     sync.WaitGroup
	mu     sync.Mutex
	peers  sync.Map // netip.AddrPort -> *limitedUDPConn
	closed bool
}

func newLimitedUDPListener(socket *net.UDPConn, policy rate.PacketAdmission, allow func(net.Addr) bool) *limitedUDPListener {
	l := &limitedUDPListener{
		socket: socket, policy: policy, allow: allow,
		accept: make(chan *limitedUDPConn, udpAcceptBacklog), done: make(chan struct{}),
	}
	l.wg.Go(l.run)
	l.wg.Go(l.expireIdle)
	return l
}

func (l *limitedUDPListener) run() {
	b := conn.BufPool.Get()
	defer conn.BufPool.Put(b)
	for {
		n, addr, err := l.socket.ReadFromUDPAddrPort(b)
		if err != nil {
			l.stop()
			return
		}
		addr = netip.AddrPortFrom(addr.Addr().Unmap(), addr.Port())
		if peer, ok := l.peers.Load(addr); ok {
			c := peer.(*limitedUDPConn)
			if stamp, admit := l.policy.Admit(n); admit {
				c.enqueue(b[:n], stamp, false)
			}
		} else {
			l.newPeer(addr, b[:n])
		}
	}
}

// Only the socket reader creates peers. It serializes creation with closing
// the listener, while packets of established peers use their own queue lock.
func (l *limitedUDPListener) newPeer(addr netip.AddrPort, packet []byte) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed || len(l.accept) == cap(l.accept) {
		return
	}
	remote := net.UDPAddrFromAddrPort(addr)
	if !l.allow(remote) {
		return
	}
	stamp, admit := l.policy.Admit(len(packet))
	if !admit {
		return
	}
	c := &limitedUDPConn{l: l, peer: addr, addr: remote,
		q: udpQueue{ready: make(chan struct{}, 1), closed: make(chan struct{})},
	}
	c.enqueue(packet, stamp, true)
	l.peers.Store(addr, c)
	l.accept <- c
}

func (l *limitedUDPListener) expireIdle() {
	timer := time.NewTicker(udpSessionIdleTimeout / 4)
	defer timer.Stop()
	for {
		select {
		case <-l.done:
			return
		case now := <-timer.C:
			before := int64(now.Sub(udpEpoch) - udpSessionIdleTimeout)
			l.mu.Lock()
			l.peers.Range(func(addr, peer any) bool {
				c := peer.(*limitedUDPConn)
				if c.accepted.Load() && c.used.Load() <= before {
					l.peers.Delete(addr)
					c.q.close()
				}
				return true
			})
			l.mu.Unlock()
		}
	}
}

func (l *limitedUDPListener) Accept() (net.Conn, error) {
	select {
	case <-l.done:
		return nil, net.ErrClosed
	case c := <-l.accept:
		select {
		case <-l.done:
			return nil, net.ErrClosed
		default:
		}
		c.touch()
		c.accepted.Store(true)
		return c, nil
	}
}

func (l *limitedUDPListener) Addr() net.Addr { return l.socket.LocalAddr() }

func (l *limitedUDPListener) stop() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed {
		return
	}
	l.closed = true
	close(l.done)
	_ = l.socket.Close()
	l.peers.Range(func(_, c any) bool {
		c.(*limitedUDPConn).q.close()
		return true
	})
	l.peers.Clear()
	for len(l.accept) > 0 {
		select {
		case <-l.accept:
		default:
		}
	}
}

func (l *limitedUDPListener) Close() error {
	l.stop()
	l.wg.Wait()
	return nil
}

type limitedUDPConn struct {
	l        *limitedUDPListener
	peer     netip.AddrPort
	addr     *net.UDPAddr
	q        udpQueue
	used     atomic.Int64
	accepted atomic.Bool
}

func (c *limitedUDPConn) enqueue(b []byte, stamp time.Time, first bool) {
	if c.q.push(b, stamp, first) {
		if stamp.IsZero() {
			stamp = time.Now()
		}
		c.used.Store(int64(stamp.Sub(udpEpoch)))
	}
}

func (c *limitedUDPConn) Read(b []byte) (int, error) {
	p, err := c.q.next(c.l.policy)
	if err != nil {
		return 0, err
	}
	n := copy(b, *p.buf)
	p.release()
	return n, nil
}

func (c *limitedUDPConn) Write(p []byte) (int, error) {
	select {
	case <-c.q.closed:
		return 0, net.ErrClosed
	case <-c.q.write.Done():
		return 0, os.ErrDeadlineExceeded
	default:
	}
	n, err := c.l.socket.WriteToUDPAddrPort(p, c.peer)
	if err == nil {
		c.touch()
	}
	return n, err
}

func (c *limitedUDPConn) touch() { c.used.Store(int64(time.Since(udpEpoch))) }

func (c *limitedUDPConn) Close() error {
	c.l.mu.Lock()
	defer c.l.mu.Unlock()
	if c.l.peers.CompareAndDelete(c.peer, c) {
		c.q.close()
	}
	return nil
}

func (c *limitedUDPConn) LocalAddr() net.Addr  { return c.l.Addr() }
func (c *limitedUDPConn) RemoteAddr() net.Addr { return c.addr }

func (c *limitedUDPConn) SetDeadline(t time.Time) error {
	c.q.read.Set(t)
	c.q.write.Set(t)
	return nil
}
func (c *limitedUDPConn) SetReadDeadline(t time.Time) error  { c.q.read.Set(t); return nil }
func (c *limitedUDPConn) SetWriteDeadline(t time.Time) error { c.q.write.Set(t); return nil }
