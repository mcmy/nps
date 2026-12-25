package client

import "testing"

func TestAutoLinksShareNetworkMonitor(t *testing.T) {
	var p corePuncher
	a, b := make(chan struct{}, 1), make(chan struct{}, 1)
	leave := p.WatchNetwork(a)
	done := p.changes.done
	last := p.WatchNetwork(b)
	if p.changes.done != done {
		t.Fatal("second monitor created")
	}
	leave()
	select {
	case <-done:
		t.Fatal("monitor stopped with a live subscriber")
	default:
	}
	last()
	select {
	case <-done:
	default:
		t.Fatal("monitor outlived last subscriber")
	}
	stop := p.WatchNetwork(a)
	leave() // an old cleanup cannot remove a new subscription
	if p.changes.done == done || len(p.changes.listeners) != 1 {
		t.Fatal("stale subscription")
	}
	stop()
}
