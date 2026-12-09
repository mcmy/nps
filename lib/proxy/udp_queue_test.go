package proxy

import (
	"bytes"
	"net"
	"testing"
	"time"

	"github.com/djylb/netx"
	"github.com/djylb/nps/lib/conn"
	"github.com/djylb/nps/lib/rate"
)

type delayedUDPLink struct {
	benchmarkLink
	open   chan struct{}
	resume chan struct{}
}

func (b *delayedUDPLink) Session(int) conn.ClientSession { return b }

func (b *delayedUDPLink) OpenLink(l *conn.Link, id int) (net.Conn, error) {
	close(b.open)
	<-b.resume
	return b.benchmarkLink.OpenLink(l, id)
}

func TestUDPQueueDropsStalePacketsButKeepsFirstDuringDial(t *testing.T) {
	for _, disabled := range []bool{false, true} {
		name := "limited"
		if disabled {
			name = "cleared"
		}
		t.Run(name, func(t *testing.T) {
			backend, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
			if err != nil {
				t.Fatal(err)
			}
			defer backend.Close()
			task := newTestSocks5Task(0, "udp")
			task.Client.Id, task.Target.TargetStr = -1, backend.LocalAddr().String()
			task.SetRateLimits(8, 0)
			b := &delayedUDPLink{open: make(chan struct{}), resume: make(chan struct{})}
			resume := func() {
				select {
				case <-b.resume:
				default:
					close(b.resume)
				}
			}
			s := NewUdpModeServer(b, task, true)
			if err := s.Bind(); err != nil {
				t.Fatal(err)
			}
			done := make(chan error, 1)
			go func() { done <- s.Start() }()
			defer func() {
				resume()
				_ = s.Close()
				if err := <-done; err != nil {
					t.Error(err)
				}
			}()
			_, address := s.ListenAddrs()
			c, err := net.Dial("udp", address.String())
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			packets := [][]byte{bytes.Repeat([]byte{1}, 1024), bytes.Repeat([]byte{2}, 1024)}
			if _, err := c.Write(packets[0]); err != nil {
				t.Fatal(err)
			}
			select {
			case <-b.open:
			case <-time.After(time.Second):
				t.Fatal("first packet did not open the backend")
			}
			time.Sleep(130 * time.Millisecond) // refill after the first whole packet
			if _, err := c.Write(packets[1]); err != nil {
				t.Fatal(err)
			}
			l := s.listener.(*limitedUDPListener)
			until := time.Now().Add(time.Second)
			for count := 0; count != 2; {
				if time.Now().After(until) {
					t.Fatal("second packet did not enter the queue")
				}
				l.peers.Range(func(_, peer any) bool {
					p := peer.(*limitedUDPConn)
					p.q.mu.Lock()
					count = p.q.count
					p.q.mu.Unlock()
					return false
				})
				time.Sleep(2 * time.Millisecond)
			}
			time.Sleep(udpQueuedPacketLife + 15*time.Millisecond)
			if disabled {
				task.ClearUploadLimit()
			}
			resume()
			_ = backend.SetReadDeadline(time.Now().Add(time.Second))
			var buf [1024]byte
			if n, _, err := backend.ReadFromUDP(buf[:]); err != nil || !bytes.Equal(buf[:n], packets[0]) {
				t.Fatalf("the first queued packet was lost: %d, %v", n, err)
			}
			_ = backend.SetReadDeadline(time.Now().Add(250 * time.Millisecond))
			n, _, err := backend.ReadFromUDP(buf[:])
			if disabled {
				if err != nil || !bytes.Equal(buf[:n], packets[1]) {
					t.Fatalf("clearing the cap did not release the queued packet: %d, %v", n, err)
				}
			} else if n != 0 || !netx.IsTimeout(err) {
				t.Fatalf("a stale datagram was forwarded: %d, %v", n, err)
			}
		})
	}
}

func TestUDPQueueLiveByteBudgetAndUnlimitedAllocs(t *testing.T) {
	q := &udpQueue{ready: make(chan struct{}, 1), closed: make(chan struct{})}
	defer q.close()
	r := rate.NewRate(0)
	policy := rate.PeerPacketAdmission(r, nil, nil)
	b := make([]byte, 8000)
	r.ResetLimit(1 << 30)
	for i := range 9 {
		stamp, admitted := policy.Admit(len(b))
		if !admitted {
			t.Fatal("test hit the producer rate before reaching the queue byte budget")
		}
		if ok := q.push(b, stamp, i == 0); ok != (i < 8) {
			t.Fatalf("packet %d queued = %t with %d bytes retained", i, ok, q.bytes)
		}
	}
	if q.count != 8 || q.bytes != 64_000 {
		t.Fatalf("retained %d packets and %d bytes", q.count, q.bytes)
	}
	r.ResetLimit(0)
	if stamp, ok := policy.Admit(len(b)); !ok || !stamp.IsZero() || !q.push(b, stamp, false) {
		t.Fatal("clearing the rate did not restore the normal queue budget")
	}
	for q.count > 0 {
		p, err := q.next(policy)
		if err != nil {
			t.Fatal(err)
		}
		p.release()
	}
	if got := testing.AllocsPerRun(100, func() {
		stamp, _ := policy.Admit(100)
		q.push(b[:100], stamp, false)
		p, _ := q.next(policy)
		p.release()
	}); got != 0 {
		t.Fatalf("unlimited small packet queue allocated %v per packet", got)
	}
}
