package session

import (
	"context"
	"io"
	"net"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/djylb/nps/internal/coreproto/coreapi"
	"github.com/djylb/nps/internal/coreproto/wire"
)

func TestNPCProducerLimitStaysOnRelayAfterAutoSwitch(t *testing.T) {
	p := startPeer(t, false)
	p.ingress.Store(8 << 10)
	p.a.RefreshIngress()
	p.punch.fail.Store(true)
	v := p.visitor(t, wire.ConnAuto, 100*time.Millisecond)
	ctx := peerCtx(t)
	c := openEcho(t, ctx, v)
	waitPipes(t, v, "relay", func(d, r bool) bool { return !d && r })
	outer := p.outer.live()
	waitFor(t, "visitor ingress", func() bool {
		outer.mu.Lock()
		defer outer.mu.Unlock()
		return outer.ingress.limits[14|wire.IngressUpload] == 8<<10
	})
	done := make(chan error, 1)
	const size = 32 << 10
	go func() {
		_, err := c.Write(make([]byte, size))
		done <- err
	}()
	_ = c.SetReadDeadline(time.Now().Add(300 * time.Millisecond))
	buf := make([]byte, size)
	n, err := io.ReadFull(c, buf)
	if err == nil || n > 4200 {
		t.Fatalf("relay forwarded %d bytes at 8 KiB/s in 300 ms, %v", n, err)
	}

	p.punch.fail.Store(false)
	l := v.live()
	l.mu.Lock()
	l.nextTry = time.Time{}
	l.mu.Unlock()
	waitPipes(t, v, "direct only", func(d, r bool) bool { return d && !r })
	_ = c.SetReadDeadline(time.Now().Add(time.Second))
	if _, err := io.ReadFull(c, buf[n:]); err != nil {
		t.Fatalf("the former relay limit delayed the same stream on direct QUIC: %v", err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestNPCProducerPacesSharedTCPAndClearsOnOpenLinks(t *testing.T) {
	var limit atomic.Int64
	e := startHooks(t, coreapi.Hooks{Ingress: func(id int) []coreapi.IngressBudget {
		if bps := limit.Load(); id == 1 && bps > 0 {
			return []coreapi.IngressBudget{{Scope: 1, BPS: bps}}
		}
		return nil
	}}, rec(1, "producer", true))
	d := e.dialer("producer")
	d.cfg.Exit = plainExit{}
	npc, nps := e.dial(d), e.waitOnline()
	ctx := bg(t)

	addr := listenEcho(t)
	const total = 32 << 10
	var counts [2]atomic.Int64
	var connections [2]net.Conn
	for i := range connections {
		c, err := nps.OpenLink(ctx, coreapi.LinkRequest{Network: coreapi.NetworkTCP, Target: addr, WantReply: true, IngressScope: uint64(i + 2)})
		if err != nil {
			t.Fatal(err)
		}
		connections[i] = c
		t.Cleanup(func() { _ = c.Close() })
	}
	waitFor(t, "shared producer budget", func() bool {
		npc.mu.Lock()
		defer npc.mu.Unlock()
		b := npc.ingress.active[1]
		return b != nil && b.refs == 2
	})
	// No NPS limiter is installed on these two outer streams. Any observed
	// cap comes from the real NPC exit after its authenticated CONFIG.
	limit.Store(8 << 10)
	e.a.RefreshIngress()
	awaitIngress := func(want int64) {
		waitFor(t, "ingress config", func() bool {
			npc.mu.Lock()
			defer npc.mu.Unlock()
			return npc.ingress.limits[1] == want
		})
	}
	awaitIngress(limit.Load())

	done := make(chan error, len(connections)*2)
	for i, c := range connections {
		go func() {
			_, err := c.Write(make([]byte, total))
			done <- err
		}()
		go func() {
			var buf [2048]byte
			for counts[i].Load() < total {
				n, err := c.Read(buf[:])
				counts[i].Add(int64(n))
				if err != nil {
					done <- err
					return
				}
			}
			done <- nil
		}()
	}
	start := time.Now()
	time.Sleep(300 * time.Millisecond)
	n := counts[0].Load() + counts[1].Load()
	if n == 0 || n > 3800 {
		t.Fatalf("two producers forwarded %d bytes in %v with a shared 8 KiB/s budget", n, time.Since(start))
	}
	t.Logf("shared cap delivered %d bytes across two streams in %v", n, time.Since(start))

	start = time.Now()
	limit.Store(0)
	e.a.RefreshIngress()
	awaitIngress(0)
	timer := time.NewTimer(time.Second)
	defer timer.Stop()
	for range len(connections) * 2 {
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-timer.C:
			t.Fatal("clearing the NPC budget did not unblock existing streams")
		}
	}
	t.Logf("clearing the budget allowed %d remaining bytes over the same streams in %v", 2*total-n, time.Since(start))
	for _, c := range connections {
		_ = c.Close()
	}
	waitFor(t, "producer budget release", func() bool {
		npc.mu.Lock()
		defer npc.mu.Unlock()
		return len(npc.ingress.active) == 0
	})
}

func TestNPCProducerDropsWholeUDPDatagramAndClears(t *testing.T) {
	var limit atomic.Int64
	limit.Store(1024)
	e := startHooks(t, coreapi.Hooks{Ingress: func(int) []coreapi.IngressBudget {
		if n := limit.Load(); n > 0 {
			return []coreapi.IngressBudget{{Scope: 2, BPS: n}}
		}
		return nil
	}}, rec(1, "udp producer", true))
	d := e.dialer("udp producer")
	d.cfg.Exit = plainExit{}
	npc, nps := e.dial(d), e.waitOnline()

	target, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	wg.Go(func() {
		var p [4096]byte
		for {
			n, a, err := target.ReadFrom(p[:])
			if err != nil {
				return
			}
			_, _ = target.WriteTo(p[:n], a)
		}
	})
	t.Cleanup(func() { _ = target.Close(); wg.Wait() })
	c, err := nps.OpenLink(context.Background(), coreapi.LinkRequest{
		Network: coreapi.NetworkUDP, Target: target.LocalAddr().String(), WantReply: true, IngressScope: 2,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	netFrame := func() {
		var p [1202]byte
		p[0], p[1] = 4, 176 // 1200-byte frame
		if _, err := c.Write(p[:]); err != nil {
			t.Fatal(err)
		}
	}
	readFrame := func() {
		var p [1202]byte
		_ = c.SetReadDeadline(time.Now().Add(time.Second))
		if _, err := io.ReadFull(c, p[:]); err != nil {
			t.Fatal(err)
		}
		if p[0] != 4 || p[1] != 176 {
			t.Fatal("datagram framing was corrupted")
		}
	}
	netFrame()
	readFrame()
	netFrame()
	_ = c.SetReadDeadline(time.Now().Add(60 * time.Millisecond))
	if n, err := c.Read(make([]byte, 1202)); n != 0 || err == nil {
		t.Fatalf("over-budget NPC sent another packet: %d, %v", n, err)
	}
	limit.Store(0)
	e.a.RefreshIngress()
	waitFor(t, "cleared UDP ingress", func() bool {
		npc.mu.Lock()
		defer npc.mu.Unlock()
		return npc.ingress.limits[2] == 0
	})
	netFrame()
	readFrame()
}
