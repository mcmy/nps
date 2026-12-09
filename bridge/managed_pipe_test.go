package bridge

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/djylb/byterate"
	"github.com/djylb/nps/lib/model"
)

func TestManagedPipeSettlesOnlyHandoffs(t *testing.T) {
	var task, source, target model.Flow
	target.Budget().SetSteps(byterate.Step{After: 511, Stop: true})
	up := newPipeLimiter(new(byterate.Rate), []*model.Flow{&task, &source}, &target, true)
	down := newPipeLimiter(new(byterate.Rate), []*model.Flow{&task, &source}, &target, false)
	var global byterate.Counter
	for _, l := range []*pipeLimiter{up, down} {
		l.counters = append(l.counters, &global)
		l.pipeFlow = byterate.NewReservationFlow(l.limit)
	}
	g := up.TryPipeBytes(511)
	if g.Bytes != 511 {
		t.Fatalf("reserved %d", g.Bytes)
	}
	g.Complete(73, 0)
	if target.Budget().SettledExhausted() || target.Values().ExportFlow != 73 {
		t.Fatal("pending bytes became traffic or stopped the quota early")
	}
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	waiting := make(chan error, 1)
	go func() {
		r, err := down.ReservePipeBytes(ctx, 500)
		if err == nil {
			if r.Bytes != 438 {
				waiting <- errors.New("reverse direction did not get exactly the refunded room")
				r.Complete(0, r.Bytes)
				return
			}
			r.Complete(r.Bytes, 0)
		}
		waiting <- err
	}()
	g.Complete(0, 438)
	if err := <-waiting; err != nil {
		t.Fatal(err)
	}
	want := [2]int64{73, 438}
	for _, f := range []*model.Flow{&task, &source} {
		v := f.Values()
		if got := [2]int64{v.InletFlow, v.ExportFlow}; got != want || f.Budget().Used() != 511 {
			t.Fatalf("traffic=%v budget=%d, want %v and 511", got, f.Budget().Used(), want)
		}
	}
	v := target.Values()
	if got := [2]int64{v.ExportFlow, v.InletFlow}; got != want || !target.Budget().SettledExhausted() {
		t.Fatalf("target orientation or exhaustion: traffic=%v budget=%d", got, target.Budget().Used())
	}
	if rd, wr := global.Total(); rd != 438 || wr != 73 {
		t.Fatalf("global traffic read=%d written=%d", rd, wr)
	}
}

func TestManagedPipeRefundStaysInItsQuotaPeriod(t *testing.T) {
	var flow model.Flow
	lim := newPipeLimiter(new(byterate.Rate), []*model.Flow{&flow}, nil, true)
	lim.pipeFlow = byterate.NewReservationFlow(lim.limit)
	old := lim.TryPipeBytes(100)
	flow.ResetTraffic()
	fresh := lim.TryPipeBytes(30)
	fresh.Complete(30, 0)
	old.Complete(42, 58)
	if used := flow.Budget().Used(); used != 30 || flow.Values().InletFlow != 30 {
		t.Fatalf("old reservation reduced the new period: used=%d flow=%v", used, flow.Values())
	}
}
