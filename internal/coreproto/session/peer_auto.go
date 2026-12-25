package session

import (
	"context"
	"errors"
	"time"

	"github.com/djylb/nps/internal/coreproto/coreapi"
	"github.com/zmuxio/zmux-go"
)

type pathOffer struct {
	pipe   zmux.PipeIO
	direct *coreapi.DirectPath
	err    error
}

func (o pathOffer) discard() {
	if o.err != nil {
		return
	}
	zmux.ClosePipeIO(o.pipe)
	if o.direct != nil {
		o.direct.Close()
	}
}

// firstAuto races carriers only after LINK admission. Exactly one starts
// the nested session. If relay wins, the same in-flight punch joins it.
// Offers are handed off synchronously so cancellation always has an owner.
func (l *visitorLink) firstAuto(ctx context.Context) (pathOffer, <-chan pathOffer) {
	relayCtx, stop := context.WithCancel(ctx)
	defer stop()
	relay, direct := make(chan pathOffer), make(chan pathOffer)
	l.wg.Go(func() {
		p, err := l.openRelay(relayCtx)
		o := pathOffer{pipe: p, err: err}
		select {
		case relay <- o:
		case <-relayCtx.Done():
			o.discard()
		}
	})
	attempt, cancel := context.WithTimeout(l.ctx, 2*time.Minute)
	l.stopPunch = cancel
	l.wg.Go(func() {
		o := l.offerDirect(attempt, true)
		select {
		case direct <- o:
		case <-l.ctx.Done():
			cancel()
			o.discard()
		}
	})
	for {
		select {
		case <-ctx.Done():
			return pathOffer{err: ctx.Err()}, nil
		case <-l.ctx.Done():
			return pathOffer{err: l.ctx.Err()}, nil
		case o := <-direct:
			if o.err == nil || relay == nil {
				cancel()
				l.stopPunch = nil
				return o, nil
			}
			l.punchDone(o.err)
			direct = nil
		case o := <-relay:
			if o.err == nil || direct == nil {
				return o, direct
			}
			relay = nil
		}
	}
}

// joinOffer leaves the incumbent in service until the peer has accepted
// the replacement on the same nested zmux session. A public candidate
// alone is no improvement over an active direct pipe.
func (l *visitorLink) joinOffer(ctx context.Context, o pathOffer) error {
	if o.err != nil {
		return o.err
	}
	l.mu.Lock()
	stale := l.refresh
	l.mu.Unlock()
	if stale || ctx.Err() != nil {
		o.discard()
		return context.Canceled
	}
	if !o.direct.LAN && directActive(l.zc.PipeStats()) {
		o.discard()
		return nil
	}
	p, err := l.zc.AddPipe(ctx, o.pipe, zmux.PipeOptions{RecordMode: zmux.Set(zmux.RecordBound)})
	if err != nil {
		o.direct.Close()
		return err
	}
	l.mu.Lock()
	if l.ctx.Err() != nil || l.refresh {
		l.mu.Unlock()
		_ = p.Close()
		o.direct.Close()
		return context.Canceled
	}
	old := l.direct
	l.direct = o.direct
	if !l.upSince.IsZero() {
		l.upPath = l.direct
		l.upSince = time.Now()
	}
	l.mu.Unlock()
	log.Debug("p2p direct attached", "link", l.id, "lan", o.direct.LAN, "replacement", old != nil)
	if old != nil {
		// The old pipe is drained by zmux. Keep its socket alive until QUIC
		// closes or until this link is torn down.
		var drained <-chan struct{}
		for _, st := range l.zc.PipeStats() {
			if st.PipeID != p.ID() && isDirectPipe(st) {
				if prev, ok := l.zc.Pipe(st.PipeID); ok {
					drained = prev.Done()
					_ = prev.Close()
				}
			}
		}
		if drained == nil {
			old.Close()
			return nil
		}
		l.wg.Go(func() {
			defer old.Close()
			select {
			case <-old.QUIC.Context().Done():
			case <-l.ctx.Done():
			case <-drained:
			}
		})
	}
	return nil
}

func (l *visitorLink) punchDone(err error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.punching = false
	if l.stopPunch != nil {
		l.stopPunch()
		l.stopPunch = nil
	}
	if err != nil {
		now := time.Now()
		var pf *coreapi.PunchFailure
		if errors.As(err, &pf) && pf.RetryAfter > 0 {
			l.retryAfter = now.Add(pf.RetryAfter)
		}
		if l.refresh {
			return
		}
		l.nextTry = now.Add(punchWait(err, l.backoff.Next()))
		if l.ctx.Err() == nil {
			log.Debug("direct path not made", "link", l.id, "retry_in", l.nextTry.Sub(now))
		}
	}
}

// Network changes invalidate local backoff, never the server's retry floor.
// Revalidate live pipes before replacing them. A stable LAN needs no probes.
func (l *visitorLink) networkChanged(now time.Time) {
	_ = l.zc.RevalidatePipes()
	l.mu.Lock()
	defer l.mu.Unlock()
	l.backoff.Reset()
	l.nextTry = now
	if l.stopPunch != nil {
		l.stopPunch()
	}
	l.refresh = true
	log.Debug("p2p network changed", "link", l.id)
}
