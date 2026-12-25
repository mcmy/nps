package session

import (
	"bytes"
	"context"
	"net"
	"sync/atomic"
	"testing"
	"time"

	"github.com/djylb/netx"
	"github.com/djylb/nps/internal/coreproto/coreapi"
	"github.com/djylb/nps/internal/coreproto/wire"
)

// Hold the visitor's first punch while the real relay carries both kinds
// of traffic. Subsequent attempts still use the real QUIC test carrier.
type switchingPuncher struct {
	base     coreapi.Puncher
	ready    chan struct{}
	watched  chan chan<- struct{}
	attempts atomic.Int32
	lan      atomic.Bool
}

func (p *switchingPuncher) WatchNetwork(ch chan<- struct{}) func() {
	p.watched <- ch
	return func() {}
}
func (p *switchingPuncher) Punch(ctx context.Context, c net.Conn, bg, accept bool) (*coreapi.DirectPath, error) {
	p.attempts.Add(1)
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-p.ready:
	}
	d, err := p.base.Punch(ctx, c, bg, accept)
	if d != nil {
		d.LAN = p.lan.Load()
	}
	return d, err
}

func TestAutoFirstTrafficAndNetworkChange(t *testing.T) {
	p := startPeer(t, false)
	punch := &switchingPuncher{base: p.punch, ready: make(chan struct{}), watched: make(chan chan<- struct{}, 1)}
	p.outer.d.cfg.Puncher = punch
	v := p.visitor(t, wire.ConnAuto, time.Minute)
	ctx := peerCtx(t)
	start := time.Now()
	c, err := v.OpenLink(ctx, coreapi.LinkRequest{Network: coreapi.NetworkTCP, ProviderTarget: true, WantReply: true})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	checkEcho(t, c, "first")
	t.Logf("first TCP echo while punch blocked: %s", time.Since(start))
	if time.Since(start) > 3*time.Second {
		t.Fatal("first echo waited for punching")
	}
	udp, err := v.OpenLink(ctx, coreapi.LinkRequest{Network: coreapi.NetworkUDP, Target: listenUDPEcho(t), WantReply: true})
	if err != nil {
		t.Fatal(err)
	}
	f := netx.NewFramedConn(udp, netx.WithFramedDatagrams())
	defer f.Close()
	check := func(label string) {
		t.Helper()
		checkEcho(t, c, label)
		udpExchange(t, f, []byte(label), func(b []byte) {
			if !bytes.Equal(b, []byte(label)) {
				t.Fatalf("UDP echo %q, expected %q", b, label)
			}
		})
		echoOnce(t, ctx, v, "new-"+label)
	}
	check("relay")
	var changed chan<- struct{}
	select {
	case changed = <-punch.watched:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	close(punch.ready)
	waitPipes(t, v, "public direct", func(d, r bool) bool { return d && r })
	check("public")
	punch.lan.Store(true)
	for range 3 {
		changed <- struct{}{}
	}
	l := v.live()
	waitUntil(t, "LAN upgrade", func() bool {
		l.mu.Lock()
		defer l.mu.Unlock()
		return l.direct != nil && l.direct.LAN && !l.punching
	})
	check("lan")
	changed <- struct{}{}
	time.Sleep(1200 * time.Millisecond)
	if got := punch.attempts.Load(); got != 2 {
		t.Fatalf("unstable retry count %d", got)
	}
	p.punch.fail.Store(true)
	l.closeDirect()
	waitPipes(t, v, "relay fallback", func(d, r bool) bool { return !d && r })
	check("fallback")
	waitUntil(t, "failed punch", func() bool {
		l.mu.Lock()
		defer l.mu.Unlock()
		return !l.punching && !l.nextTry.IsZero()
	})
	p.punch.fail.Store(false)
	changed <- struct{}{}
	waitPipes(t, v, "new network", func(d, r bool) bool { return d && r })
	check("restored")
}

func TestAutoNetworkInvalidatesPendingPunch(t *testing.T) {
	p := startPeer(t, false)
	punch := &switchingPuncher{base: p.punch, ready: make(chan struct{}), watched: make(chan chan<- struct{}, 1)}
	p.outer.d.cfg.Puncher = punch
	v := p.visitor(t, wire.ConnAuto, time.Minute)
	ctx := peerCtx(t)
	echoOnce(t, ctx, v, "initial")
	waitUntil(t, "first attempt", func() bool { return punch.attempts.Load() == 1 })
	l := v.live()
	l.mu.Lock()
	l.retryAfter = time.Now().Add(500 * time.Millisecond)
	l.mu.Unlock()
	l.networkChanged(time.Now())
	waitUntil(t, "old punch canceled", func() bool { l.mu.Lock(); defer l.mu.Unlock(); return !l.punching })
	if punch.attempts.Load() != 1 {
		t.Fatal("server retry delay ignored")
	}
	close(punch.ready)
	waitPipes(t, v, "refreshed", func(d, r bool) bool { return d && r })
	echoOnce(t, ctx, v, "refreshed")
	// A remote-only change is discovered by expiry on an active public path.
	// A joining pipe is already usable, but step starts its expiry clock
	// only once it sees OutboundActive. Wait for that transition first.
	waitUntil(t, "public refresh clock", func() bool {
		l.mu.Lock()
		defer l.mu.Unlock()
		return !l.punching && !l.upSince.IsZero() && l.direct != nil && !l.direct.LAN
	})
	punch.lan.Store(true)
	l.mu.Lock()
	l.refreshAfter = time.Now()
	l.mu.Unlock()
	waitUntil(t, "expired public candidates", func() bool { l.mu.Lock(); defer l.mu.Unlock(); return l.direct != nil && l.direct.LAN })
	echoOnce(t, ctx, v, "lan")
}

func TestAutoCancelPendingPunch(t *testing.T) {
	p := startPeer(t, false)
	punch := &switchingPuncher{base: p.punch, ready: make(chan struct{}), watched: make(chan chan<- struct{}, 1)}
	p.outer.d.cfg.Puncher = punch
	v := p.visitor(t, wire.ConnAuto, time.Minute)
	echoOnce(t, peerCtx(t), v, "first")
	waitUntil(t, "pending punch", func() bool { return punch.attempts.Load() == 1 })
	if err := v.Close(); err != nil {
		t.Fatal(err)
	}
	if v.live() != nil {
		t.Fatal("closed link revived")
	}
}
