package byterate

import (
	"context"
	"errors"
)

// ReservationFlow retains the fairness state of a byte stream across
// independently settled grants. Use a separate flow for each direction.
type ReservationFlow struct {
	on    reserveOn
	timer waitTimer
}

func NewReservationFlow(l Limiter) *ReservationFlow {
	return &ReservationFlow{on: reservationTarget(l)}
}

// Reserve reserves bytes for a stream using the same fairness state as a
// rate-limited writer. Settle each returned grant once.
func (f *ReservationFlow) Reserve(ctx context.Context, maxBytes int64) (Grant, error) {
	for {
		if err := ctx.Err(); err != nil {
			return Grant{}, err
		}
		g, err := f.on.reserve(ctx, &f.timer, 1, maxBytes)
		if !errors.Is(err, ErrBudgetExhausted) {
			return g, err
		}
		// A stop can be temporarily full while another record is still
		// queued for its carrier. Wait for settlement or a live edit.
		change, ok := f.on.v.reservationWait()
		if !ok {
			return Grant{}, err
		}
		if change != nil {
			select {
			case <-change:
			case <-ctx.Done():
				return Grant{}, ctx.Err()
			}
		}
	}
}

// TryUnpaced takes a grant without spawning a pacing waiter. When any level
// can pace, the caller should use Reserve so it retains the same fair turn
// as other streams that use that level.
func (f *ReservationFlow) TryUnpaced(maxBytes int64) (Grant, error) {
	o := &f.on
	if o.one != nil || o.rate != nil || o.budget != nil || !o.v.unpaced() {
		return Grant{}, ErrWouldWait
	}
	now := nowNs()
	n := o.v.credit(maxBytes, now)
	if n <= 0 {
		return Grant{}, ErrWouldWait
	}
	rc := receipt{held: true, bound: true}
	if err := o.v.tryWait(n, now, &rc); err != nil {
		rc.extra.release()
		return Grant{}, err
	}
	return Grant{&grantState{first: rc, split: n, size: n}}, nil
}

func (v *levels) unpaced() bool {
	for _, level := range v.lv {
		switch level.kind {
		case kindRate:
			if level.rate.Limit() > 0 {
				return false
			}
		case kindBudget:
			set := level.l.(*Budget).stepSet()
			for _, step := range set.steps {
				if step.Limit != nil || step.Pause {
					return false
				}
			}
		default:
			return false
		}
	}
	return true
}

// reservationWait is for a flat hierarchy of Rates and flow Budgets.
func (v *levels) reservationWait() (<-chan struct{}, bool) {
	var wait <-chan struct{}
	budgets := false
	for _, level := range v.lv {
		if level.kind == kindRate {
			continue
		}
		if level.kind != kindBudget {
			return nil, false
		}
		budgets = true
		b := level.l.(*Budget)
		if b.SettledExhausted() {
			return nil, false
		}
		if b.Remaining() > 0 {
			continue
		}
		change := b.reservationChange.Load()
		if change == nil {
			change = newChangeSignal()
			if !b.reservationChange.CompareAndSwap(nil, change) {
				// The racing signal may already have fired. Recheck.
				return nil, true
			}
		}
		if b.SettledExhausted() {
			return nil, false
		}
		if b.Remaining() == 0 {
			wait = change.channel()
		}
	}
	return wait, budgets
}
