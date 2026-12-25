package client

import (
	"context"
	"sync"

	"github.com/djylb/holepunch/hostaddr"
)

// All auto links of a dialer share one monitor. Only a wake-up crosses the
// session boundary. The next punch takes its own fresh interface snapshot.
type networkChanges struct {
	mu        sync.Mutex
	listeners map[chan<- struct{}]struct{}
	cancel    context.CancelFunc
	done      chan struct{}
}

func (p *corePuncher) WatchNetwork(ch chan<- struct{}) func() {
	n := &p.changes
	n.mu.Lock()
	defer n.mu.Unlock()
	if len(n.listeners) == 0 {
		n.listeners = make(map[chan<- struct{}]struct{})
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan struct{})
		n.cancel, n.done = cancel, done
		go func() {
			defer close(done)
			_ = hostaddr.Watch(ctx, 0, func([]hostaddr.Addr) {
				n.mu.Lock()
				defer n.mu.Unlock()
				if ctx.Err() != nil {
					return
				}
				for dst := range n.listeners {
					select {
					case dst <- struct{}{}:
					default:
					}
				}
			})
		}()
	}
	n.listeners[ch] = struct{}{}
	return sync.OnceFunc(func() {
		n.mu.Lock()
		delete(n.listeners, ch)
		last, done := len(n.listeners) == 0, n.done
		if last {
			n.cancel()
		}
		n.mu.Unlock()
		if last {
			<-done
		}
	})
}
