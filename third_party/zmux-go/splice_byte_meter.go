package zmux

import (
	"context"
	"sync"
)

type spliceBytePermit struct {
	mu      sync.Mutex
	ready   chan struct{}
	cancel  context.CancelFunc
	grant   SpliceByteGrant
	err     error
	revoked bool
}

func (g SpliceByteGrant) refund(n int) {
	if n > 0 && g.Complete != nil {
		g.Complete(0, n)
	}
}

func (d *spliceRelay) takeByteGrant(ctx context.Context, maxBytes int) (SpliceByteGrant, bool) {
	p := d.bytePermit
	if p == nil {
		if g := d.byteMeter.TryReserve(maxBytes); g.Bytes > 0 {
			return g, true
		}
		ctx, cancel := context.WithCancel(ctx)
		p = &spliceBytePermit{ready: make(chan struct{}), cancel: cancel}
		d.bytePermit = p
		meter := d.byteMeter
		go func() {
			g, err := meter.Reserve(ctx, maxBytes)
			p.mu.Lock()
			if p.revoked {
				p.mu.Unlock()
				g.refund(g.Bytes)
				close(p.ready)
				return
			}
			p.grant, p.err = g, err
			close(p.ready)
			p.mu.Unlock()
		}()
	}
	if !spliceSignalReady(p.ready) {
		return SpliceByteGrant{}, false
	}
	if d.observe(ctx) || d.flush {
		return SpliceByteGrant{}, false
	}
	p.cancel()
	d.bytePermit = nil
	if p.err != nil || p.grant.Bytes <= 0 {
		p.grant.refund(p.grant.Bytes)
		d.result.Cause = p.err
		d.end(ctx, SpliceEnd{Kind: SpliceLimiterFailed})
		return SpliceByteGrant{}, false
	}
	return p.grant, true
}

func (d *spliceRelay) revokeBytePermit() {
	p := d.bytePermit
	if p == nil {
		return
	}
	d.bytePermit = nil
	p.cancel()
	p.mu.Lock()
	p.revoked = true
	g := p.grant
	p.mu.Unlock()
	g.refund(g.Bytes)
}
