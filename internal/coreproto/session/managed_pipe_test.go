package session

import (
	"context"
	"errors"
	"io"
	"net"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/djylb/byterate"
	"github.com/djylb/nps/internal/coreproto/coreapi"
	"github.com/zmuxio/zmux-go"
)

type testPipeRate struct {
	*byterate.Rate
	entered chan struct{}
}

func (l testPipeRate) MaxBurstBytes() int64 { return -1 }

type testEnteredWriter struct {
	io.WriteCloser
	entered chan struct{}
}

func (w testEnteredWriter) Write(p []byte) (int, error) {
	select {
	case w.entered <- struct{}{}:
	default:
	}
	return w.WriteCloser.Write(p)
}

func (l testPipeRate) PipeWriter(dst io.Writer) io.WriteCloser {
	return testEnteredWriter{byterate.NewWriter(dst, byterate.WithLimiter(l.Rate)), l.entered}
}

func managedStreamPair(t *testing.T, wrap ...func(net.Conn) net.Conn) (*linkConn, *zmux.Stream) {
	t.Helper()
	var carrier func(net.Conn) net.Conn
	if len(wrap) != 0 {
		carrier = wrap[0]
	}
	cli, srv := zmuxPairWithCarrier(t, false, carrier)
	peer, err := cli.OpenStream()
	if err != nil {
		t.Fatal(err)
	}
	if err = peer.SetPreamble([]byte{0x42}); err != nil {
		t.Fatal(err)
	}
	if err = peer.Flush(); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	server, err := srv.AcceptStream(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { peer.CancelRead(0); peer.CancelWrite(0) })
	return &linkConn{Stream: server}, peer
}

type testPipeAccounting struct {
	byterate.Rate
	bytes atomic.Int64
}

func (l *testPipeAccounting) MaxBurstBytes() int64 { return -1 }
func (l *testPipeAccounting) Acquire(ctx context.Context, min, max int64) (int64, error) {
	n, err := l.Rate.Acquire(ctx, min, max)
	l.bytes.Add(n)
	return n, err
}
func (l *testPipeAccounting) TryAcquire(min, max int64) (int64, error) {
	n, err := l.Rate.TryAcquire(min, max)
	l.bytes.Add(n)
	return n, err
}
func (l *testPipeAccounting) Refund(n int64) {
	l.Rate.Refund(n)
	l.bytes.Add(-n)
}

type testCountedPipeDst struct {
	io.Writer
	count *atomic.Int64
}

func (w testCountedPipeDst) Write(p []byte) (int, error) {
	n, err := w.Writer.Write(p)
	w.count.Add(int64(n))
	return n, err
}
func (l *testPipeAccounting) PipeWriter(dst io.Writer) io.WriteCloser {
	return byterate.NewWriter(testCountedPipeDst{dst, &l.bytes}, byterate.WithLimiter(&l.Rate))
}

func TestManagedPipePeerResetWhileBothRateBlocked(t *testing.T) {
	a, near := managedStreamPair(t)
	b, far := managedStreamPair(t)
	var up, down byterate.Rate
	up.Reset(1)
	down.Reset(1)
	l := testPipeRate{Rate: &up, entered: make(chan struct{}, 1)}
	r := testPipeRate{Rate: &down, entered: make(chan struct{}, 1)}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	defer func() {
		cancel()
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Error("managed relay did not stop on context cancel")
		}
	}()
	go func() { defer close(done); relayManagedPipe(ctx, a, b, l, r, func() {}) }()
	if _, err := near.Write(make([]byte, 128)); err != nil {
		t.Fatal(err)
	}
	if _, err := far.Write(make([]byte, 128)); err != nil {
		t.Fatal(err)
	}
	for _, entered := range []chan struct{}{l.entered, r.entered} {
		select {
		case <-entered:
		case <-time.After(time.Second):
			t.Fatal("write did not reach limiter")
		}
	}
	// Let both directions consume the initial burst and begin waiting.
	time.Sleep(100 * time.Millisecond)
	start := time.Now()
	near.CancelRead(0x37)
	near.CancelWrite(0x37)
	far.CancelRead(0x37)
	far.CancelWrite(0x37)
	select {
	case <-done:
		t.Logf("peer reset ended both active writes after %v", time.Since(start))
	case <-time.After(550 * time.Millisecond):
		t.Fatal("relay remained live for 550ms after both peers reset while both directions waited on a rate grant")
	}
}

func TestManagedPipePreservesReliableReset(t *testing.T) {
	a, near := managedStreamPair(t)
	b, far := managedStreamPair(t)
	var noLimit byterate.Rate
	l := testPipeRate{Rate: &noLimit}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	defer func() {
		cancel()
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Error("relay did not exit")
		}
	}()
	go func() {
		defer close(done)
		relayManagedPipe(ctx, a, b, l, l, func() {})
	}()
	const payload = "authenticated prefix that the upstream marks reliable"
	if _, err := near.Write([]byte(payload)); err != nil {
		t.Fatal(err)
	}
	near.SetReliableBoundary()
	near.CancelWrite(0x37)
	_ = far.SetDeadline(time.Now().Add(2 * time.Second))
	received, err := io.ReadAll(far)
	_ = far.Close()
	var streamError *zmux.StreamError
	if !errors.As(err, &streamError) || streamError.ErrorCode != 0x37 {
		t.Fatalf("reset result: payload %q, err %v", received, err)
	}
	t.Logf("received %d/%d bytes, downstream reliable size=%d, reset=%#x", len(received), len(payload), streamError.ReliableSize, streamError.ErrorCode)
	if string(received) != payload || streamError.ReliableSize < uint64(len(payload)) {
		t.Fatal("relay lost the authenticated reliable reset prefix or boundary")
	}
}

type pipeCarrierGate struct {
	net.Conn
	armed   *atomic.Bool
	entered chan struct{}
	release chan struct{}
	once    sync.Once
}

func (c *pipeCarrierGate) Write(p []byte) (int, error) {
	if c.armed.Load() {
		c.once.Do(func() { close(c.entered) })
		<-c.release
		return 0, net.ErrClosed
	}
	return c.Conn.Write(p)
}

func TestManagedPipeDiscardedOutputAccounting(t *testing.T) {
	a, near := managedStreamPair(t)
	var armed atomic.Bool
	entered, release := make(chan struct{}), make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	b, far := managedStreamPair(t, func(c net.Conn) net.Conn {
		return &pipeCarrierGate{Conn: c, armed: &armed, entered: entered, release: release}
	})
	defer unblock()
	var up, down testPipeAccounting
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan struct{})
	go func() {
		defer close(done)
		relayManagedPipe(ctx, a, b, &up, &down, func() {})
	}()
	defer func() {
		unblock()
		cancel()
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Error("relay remained live")
		}
	}()
	// Deliver a prefix before holding the actual downstream carrier.
	first := make([]byte, 4096)
	_ = near.SetDeadline(time.Now().Add(2 * time.Second))
	_ = far.SetDeadline(time.Now().Add(2 * time.Second))
	if _, err := near.Write(first); err != nil {
		t.Fatal(err)
	}
	if _, err := io.ReadFull(far, first); err != nil {
		t.Fatal(err)
	}
	armed.Store(true)
	if _, err := near.Write(make([]byte, 8192)); err != nil {
		t.Fatal(err)
	}
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("forwarding never reached the gated carrier")
	}
	if stats := b.Stats(); stats.BytesWritten <= uint64(len(first)) {
		t.Fatalf("no pending payload at the test gate: %+v", stats)
	}
	far.CancelRead(0x37)
	far.CancelWrite(0x37)
	unblock()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("relay remained live after downstream carrier failed")
	}
	if got := up.bytes.Load(); got != int64(len(first)) {
		t.Fatalf("carrier delivered %d bytes, relay charged %d", len(first), got)
	}
	t.Logf("the carrier accepted %d bytes; all failed bytes were refunded", len(first))
}

func TestManagedPipeStopSendingPreservesReverse(t *testing.T) {
	a, near := managedStreamPair(t)
	b, far := managedStreamPair(t)
	var meter byterate.Rate
	l := testPipeRate{Rate: &meter}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	defer func() {
		cancel()
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Error("relay remained live")
		}
	}()
	go func() {
		defer close(done)
		relayManagedPipe(ctx, a, b, l, l, func() {})
	}()
	for _, p := range []*zmux.Stream{near, far} {
		_ = p.SetDeadline(time.Now().Add(time.Second))
	}
	far.CancelRead(0x42)
	// Write until the opposite end observes STOP_SENDING. The
	// reverse sending direction remains independently open.
	for {
		if _, err := near.Write(make([]byte, 4096)); err != nil {
			var e *zmux.StreamError
			if !errors.As(err, &e) || e.ErrorCode != 0x42 {
				t.Fatal(err)
			}
			break
		}
	}
	const response = "independent reverse data"
	if _, err := far.Write([]byte(response)); err != nil {
		t.Fatalf("reverse write after normal STOP_SENDING got %v", err)
	}
	_ = far.Close()
	data, err := io.ReadAll(near)
	if err != nil || string(data) != response {
		t.Fatalf("reverse data %q, got %v", data, err)
	}
	t.Log("reverse flow remained usable after upstream observed STOP_SENDING code 0x42")
}

func (l testPipeRate) TryPipeBytes(int) coreapi.PipeByteGrant { return coreapi.PipeByteGrant{} }
func (l testPipeRate) ReservePipeBytes(ctx context.Context, n int) (coreapi.PipeByteGrant, error) {
	select {
	case l.entered <- struct{}{}:
	default:
	}
	return reserveFixtureBytes(ctx, l.Rate, n, nil)
}

func (l *testPipeAccounting) TryPipeBytes(int) coreapi.PipeByteGrant { return coreapi.PipeByteGrant{} }
func (l *testPipeAccounting) ReservePipeBytes(ctx context.Context, n int) (coreapi.PipeByteGrant, error) {
	return reserveFixtureBytes(ctx, &l.Rate, n, &l.bytes)
}

func reserveFixtureBytes(ctx context.Context, rate *byterate.Rate, n int, counter *atomic.Int64) (coreapi.PipeByteGrant, error) {
	g, err := byterate.Reserve(ctx, rate, 1, int64(n))
	if err != nil {
		return coreapi.PipeByteGrant{}, err
	}
	var left, used atomic.Int64
	left.Store(g.Bytes())
	return coreapi.PipeByteGrant{Bytes: int(g.Bytes()), Complete: func(sent, unsent int) {
		if counter != nil {
			counter.Add(int64(sent))
		}
		used.Add(int64(sent))
		if left.Add(-int64(sent+unsent)) == 0 {
			g.Settle(used.Load())
		}
	}}, nil
}
