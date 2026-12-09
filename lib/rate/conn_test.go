package rate

import (
	"errors"
	"io"
	"net"
	"os"
	"testing"
	"time"
)

func TestPeerRelayCountsOnceAndUsesLiveTargetRate(t *testing.T) {
	ResetGlobalTraffic()
	t.Cleanup(ResetGlobalTraffic)
	source, target, shared := NewRate(0), NewRate(0), NewRate(0)
	raw, backend := net.Pipe()
	c := NewPeerRelayConn(raw, source, target, shared, true)
	defer c.Close()
	defer backend.Close()
	read := make(chan error, 1)
	go func() {
		_, err := io.Copy(io.Discard, backend)
		read <- err
	}()
	t.Cleanup(func() {
		_ = c.Close()
		<-read
	})

	// This connection was opened unlimited. Its live target limiter must
	// now prevent the datagram even when the task and source are unlimited.
	target.ResetLimit(1)
	payload := []byte("four")
	if err := c.SetWriteDeadline(time.Now().Add(20 * time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	if n, err := c.Write(payload); n != 0 || !errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatalf("limited write = %d, %v", n, err)
	}
	target.ResetLimit(0)
	if err := c.SetWriteDeadline(time.Time{}); err != nil {
		t.Fatal(err)
	}
	if n, err := c.Write(payload); n != len(payload) || err != nil {
		t.Fatalf("cleared write = %d, %v", n, err)
	}
	if up, down := GlobalTraffic(); up != int64(len(payload)) || down != 0 {
		t.Fatalf("global counts = %d/%d", up, down)
	}
	if read, written := source.Group().Traffic().Total(); read != 0 || written != int64(len(payload)) {
		t.Fatalf("source counts = %d/%d", read, written)
	}
	if read, written := target.peerCounter().Total(); read != 0 || written != int64(len(payload)) {
		t.Fatalf("target peer counts = %d/%d", read, written)
	}
}

func TestPacketAdmissionOversizeAndLiveChange(t *testing.T) {
	source, target := NewRate(1), NewRate(0)
	allow := PeerPacketAdmission(source, target, nil)
	if !allow.Allow(32<<10) || allow.Allow(1) {
		t.Fatal("an oversized packet must be admitted once and leave debt")
	}
	source.ResetLimit(0)
	if !allow.Allow(32 << 10) {
		t.Fatal("clearing the live rate did not clear admission debt")
	}
	target.ResetLimit(1)
	if !allow.Allow(1) || allow.Allow(1) {
		t.Fatal("changing the second client did not update admission")
	}
}

func TestCombinedPacketAdmissionLeavesRoomForAdjacentSmallPacket(t *testing.T) {
	entry := &Directional{}
	entry.SetCombinedLimits(0, 0, 1024)
	allow := VisitorPacketAdmission(nil, entry)
	if !allow.Allow(1200) || !allow.Allow(32) {
		t.Fatal("a standard-sized packet blocked the adjacent small packet")
	}
	if !allow.Allow(1200) || allow.Allow(32) {
		t.Fatal("admission must still leave debt when a packet exceeds the available burst")
	}
	entry.SetCombinedLimits(0, 0, 0)
	if !allow.Allow(32) {
		t.Fatal("clearing the combined rate must clear its admission debt")
	}
}

func TestVisitorPacketConnDropsOverLimit(t *testing.T) {
	r := NewRate(1000)
	r.Start()
	defer r.Stop()

	recv, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = recv.Close() }()
	send, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	pc := NewVisitorPacketConn(send, r)
	defer func() { _ = pc.Close() }()

	// 10 KB at 1000 B/s is far over the burst: the writes must not wait,
	// and most datagrams must be dropped.
	start := time.Now()
	for range 10 {
		if n, err := pc.WriteTo(make([]byte, 1000), recv.LocalAddr()); n != 1000 || err != nil {
			t.Fatalf("WriteTo = %d, %v", n, err)
		}
	}
	if d := time.Since(start); d > time.Second {
		t.Fatalf("writes waited %v for the limit", d)
	}
	got := 0
	buf := make([]byte, 2000)
	for {
		_ = recv.SetReadDeadline(time.Now().Add(200 * time.Millisecond))
		if _, _, err := recv.ReadFrom(buf); err != nil {
			break
		}
		got++
	}
	if got == 0 || got >= 10 {
		t.Fatalf("received %d datagrams, want some but not all", got)
	}
}
