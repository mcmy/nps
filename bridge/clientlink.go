package bridge

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"net"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/djylb/byterate"
	"github.com/djylb/nps/internal/coreproto/coreapi"
	"github.com/djylb/nps/lib/model"
	"github.com/djylb/nps/lib/rate"
)

var ErrClientLinkPending = errors.New("waiting for both client link endpoints")

type ClientLinkLease struct {
	bridge         *Bridge
	task           *model.Tunnel
	source, target coreapi.ManagedSession
	targetClient   *model.Client
	route          model.ClientLinkRoute
	key            []byte
	ctx            context.Context
	cancel         context.CancelFunc
	control        net.Conn
	ready          atomic.Bool
	done           chan struct{}
	closeOnce      sync.Once
}

func (s *Bridge) clientLinkEndpoint(id int) (*model.Client, error) {
	c, err := s.store.GetClient(id)
	if err != nil || id <= 0 || c.NoStore || c.NoDisplay || c.KeyKind != model.KeyControl {
		return nil, fmt.Errorf("client %d is unavailable for client links", id)
	}
	return c, nil
}

func (s *Bridge) managedEndpoint(id int) (coreapi.ManagedSession, error) {
	c, err := s.clientLinkEndpoint(id)
	if err != nil {
		return nil, err
	}
	c.RLock()
	enabled := c.Status
	c.RUnlock()
	v, online := s.Client.Load(id)
	if !enabled || !online {
		return nil, ErrClientLinkPending
	}
	var chosen coreapi.Session
	count := 0
	for _, n := range v.(*Client).nodeList() {
		cs := n.coreSession()
		if cs == nil && !n.IsOnline() || cs != nil && cs.Closed() {
			continue
		}
		chosen = cs
		count++
	}
	switch {
	case count == 0:
		return nil, ErrClientLinkPending
	case count > 1:
		return nil, fmt.Errorf("client %d has multiple online nodes", id)
	case chosen != nil && chosen.Suspended():
		return nil, ErrClientLinkPending
	}
	if cs, ok := chosen.(coreapi.ManagedSession); ok {
		if _, supported := cs.ManagedNetwork(); supported && cs.MatchesClientKey(clientLinkKey(c)) {
			return cs, nil
		}
	}
	return nil, fmt.Errorf("client %d does not support managed client links", id)
}

func clientLinkID(id int) string { return "client:" + strconv.Itoa(id) }

func clientLinkNetwork(cs coreapi.ManagedSession) string {
	if network, _ := cs.ManagedNetwork(); network != "" {
		return "network:" + network
	}
	return clientLinkID(cs.ClientID())
}

func (s *Bridge) CheckClientLink(t *model.Tunnel) error {
	if err := t.ValidateClientLink(); err != nil {
		return err
	}
	if _, err := s.clientLinkEndpoint(t.Client.Id); err != nil {
		return err
	}
	if _, err := s.clientLinkEndpoint(t.LinkClientID); err != nil {
		return err
	}
	var routes []model.ClientLinkRoute
	s.store.RangeTunnels(func(other *model.Tunnel) bool {
		if other.Id != t.Id {
			other.RLock()
			if other.Mode == model.ModeClientLink && other.Status && other.Client != nil {
				routes = append(routes, other.ClientLinkRoute(clientLinkID(other.Client.Id), clientLinkID(other.LinkClientID)))
			}
			other.RUnlock()
		}
		return true
	})
	proposed := t.ClientLinkRoute(clientLinkID(t.Client.Id), clientLinkID(t.LinkClientID))
	if err := model.CheckClientLinkConflict(proposed, routes); err != nil {
		return err
	}
	return model.CheckClientLinkCycle(proposed, routes)
}

func (s *Bridge) PrepareClientLink(ctx context.Context, task *model.Tunnel) (*ClientLinkLease, error) {
	if err := s.CheckClientLink(task); err != nil {
		return nil, err
	}
	source, sourceErr := s.managedEndpoint(task.Client.Id)
	target, targetErr := s.managedEndpoint(task.LinkClientID)
	for _, err := range []error{sourceErr, targetErr} {
		if err != nil && !errors.Is(err, ErrClientLinkPending) {
			return nil, err
		}
	}
	if sourceErr != nil || targetErr != nil {
		return nil, ErrClientLinkPending
	}
	targetClient, err := s.clientLinkEndpoint(task.LinkClientID)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(ctx)
	lease := &ClientLinkLease{bridge: s, task: task, source: source, target: target, targetClient: targetClient,
		route: task.ClientLinkRoute(clientLinkNetwork(source), clientLinkNetwork(target)),
		key:   make([]byte, 32), ctx: ctx, cancel: cancel, done: make(chan struct{})}
	_, _ = rand.Read(lease.key)
	access := string(coreapi.AccessID(lease.key))
	s.clientLinkMu.Lock()
	var routes, competing []model.ClientLinkRoute
	s.clientLinks.Range(func(_, value any) bool {
		current := value.(*ClientLinkLease)
		competing = append(competing, current.route)
		if current.task.Id != task.Id {
			routes = append(routes, current.route)
		}
		return true
	})
	if err = model.CheckClientLinkConflict(lease.route, competing); err == nil {
		err = model.CheckClientLinkCycle(lease.route, routes)
	}
	if err == nil {
		s.clientLinks.Store(access, lease)
	}
	s.clientLinkMu.Unlock()
	if err != nil {
		cancel()
		return nil, err
	}
	control, err := source.PrepareManagedListen(ctx, coreapi.ManagedListen{
		Address:  net.JoinHostPort(task.ServerIp, strconv.Itoa(task.Port)),
		Protocol: task.LinkProtocol, Mode: task.LinkMode, Access: lease.key,
	})
	if err != nil {
		cancel()
		s.clientLinks.Delete(access)
		return nil, err
	}
	lease.control = control
	go lease.watch(access)
	return lease, nil
}

func clientLinkKey(c *model.Client) string {
	c.RLock()
	defer c.RUnlock()
	return c.VerifyKey
}

func (l *ClientLinkLease) endpointsHold() bool {
	a, aErr := l.bridge.managedEndpoint(l.source.ClientID())
	b, bErr := l.bridge.managedEndpoint(l.target.ClientID())
	return aErr == nil && bErr == nil && a == l.source && b == l.target
}

func (l *ClientLinkLease) watch(access string) {
	defer close(l.done)
	defer l.bridge.clientLinks.Delete(access)
	defer l.cancel()
	defer l.control.Close()
	readDone := make(chan struct{})
	go func() {
		defer close(readDone)
		var b [1]byte
		_, _ = l.control.Read(b[:])
	}()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-readDone:
			return
		case <-ticker.C:
			if l.endpointsHold() {
				continue
			}
		case <-l.ctx.Done():
		}
		l.cancel()
		// NPC closes its sockets before acknowledging the end with FIN.
		_ = l.control.SetDeadline(time.Now().Add(3 * time.Second))
		if c, ok := l.control.(interface{ CloseWrite() error }); ok {
			_ = c.CloseWrite()
		} else {
			_ = l.control.Close()
		}
		<-readDone
		return
	}
}

func (l *ClientLinkLease) Activate() error {
	if l.ctx.Err() != nil || !l.endpointsHold() {
		return ErrClientLinkPending
	}
	_ = l.control.SetWriteDeadline(time.Now().Add(5 * time.Second))
	l.ready.Store(true)
	_, err := l.control.Write([]byte{1})
	return err
}

func (l *ClientLinkLease) Done() <-chan struct{} { return l.done }

func (l *ClientLinkLease) Close() error {
	l.closeOnce.Do(l.cancel)
	<-l.done
	return nil
}

func (s *Bridge) revokeClientLinkSession(cs coreapi.Session) {
	s.clientLinks.Range(func(_, value any) bool {
		l := value.(*ClientLinkLease)
		if l.source == cs || l.target == cs {
			l.cancel()
		}
		return true
	})
}

func (l *ClientLinkLease) grant(r coreapi.LinkResolve) (*coreapi.LinkGrant, error) {
	valid := func() bool { return l.ctx.Err() == nil && l.endpointsHold() }
	if !l.ready.Load() || r.Session != l.source || r.ServerExit || !valid() || r.Verify == nil || !r.Verify(l.key) {
		return nil, coreapi.LinkNotAllowed()
	}
	t, a, b := l.task, l.task.Client, l.targetClient
	var ingress func() (int64, int64, int64)
	if t.LinkMode != "direct" {
		ingress = func() (int64, int64, int64) {
			up, down := t.ConfiguredRateBytes()
			shared, source := t.ClientLinkRate().Limit(), a.Rate.Limit()
			return positiveMin(up, shared, source), positiveMin(down, shared, source), b.Rate.Limit()
		}
	}
	flows := []*model.Flow{t.Flow, a.Flow, b.Flow}
	relayAllowed := func() bool {
		return t.LinkMode != "direct" && !t.Flow.Budget().SettledExhausted() && !a.Flow.Budget().SettledExhausted() && !b.Flow.Budget().SettledExhausted()
	}
	return &coreapi.LinkGrant{
		Tunnel: t.Id, Origin: l.source, Provider: b.Id, ProviderSession: l.target, Lease: l.ctx, Mode: t.LinkMode,
		Ingress: ingress, IngressScope: t.IngressScope(),
		Policy:       coreapi.LinkPolicy{Targets: []string{net.JoinHostPort("127.0.0.1", strconv.Itoa(t.LinkTargetPort))}, TargetType: t.LinkProtocol},
		Valid:        func() bool { return valid() && !flowExpired(t.Flow) && !flowExpired(a.Flow) && !flowExpired(b.Flow) },
		RelayAllowed: relayAllowed,
		WatchRelay: func(changed func()) func() {
			x, y, z := t.Flow.Watch(changed), a.Flow.Watch(changed), b.Flow.Watch(changed)
			return func() { x(); y(); z() }
		},
		Admit: func(stop func()) (func(), error) {
			if !relayAllowed() || flowExpired(t.Flow) || flowExpired(a.Flow) || flowExpired(b.Flow) {
				return nil, coreapi.LinkNotAllowed()
			}
			group := t.ControlGroup()
			if err := group.Acquire(); err != nil {
				return nil, err
			}
			unwatch := watchExpiry(stop, flows...)
			return sync.OnceFunc(func() { unwatch(); group.Release() }), nil
		},
		Limiters: func() (coreapi.Limiter, coreapi.Limiter) {
			group := t.ControlGroup()
			b.ControlGroup() // Initialize B's client budget if needed.
			a.RLock()
			sourceRate := a.Rate
			a.RUnlock()
			b.RLock()
			targetRate := b.Rate
			b.RUnlock()
			read, write, targetTraffic := rate.PeerRelayRates(sourceRate, targetRate, t.ClientLinkRate(), t.RateLimiter())
			up := newPipeLimiter(write, flows[:2], b.Flow, true)
			down := newPipeLimiter(read, flows[:2], b.Flow, false)
			up.pipeFlow = byterate.NewReservationFlow(up.limit)
			down.pipeFlow = byterate.NewReservationFlow(down.limit)
			for g := group; g != nil; g = g.Parent() {
				up.counters = append(up.counters, g.Traffic())
				down.counters = append(down.counters, g.Traffic())
			}
			if targetTraffic != nil {
				up.counters = append(up.counters, targetTraffic)
				down.counters = append(down.counters, targetTraffic)
			}
			return up, down
		},
		AddDirect: func(in, out uint64) { t.Flow.AddDirect(clampInt64(in), clampInt64(out)) },
	}, nil
}

func positiveMin(values ...int64) int64 {
	var smallest int64
	for _, v := range values {
		if v > 0 && (smallest == 0 || v < smallest) {
			smallest = v
		}
	}
	return smallest
}
