package session

import (
	"cmp"
	"context"
	"errors"
	"maps"
	"net"
	"slices"

	"github.com/djylb/nps/internal/coreproto/coreapi"
	"github.com/djylb/nps/internal/coreproto/wire"
	"github.com/djylb/nps/lib/rate"
)

func peerClientScope(id int) uint64 {
	return wire.IngressPeerClient | min(uint64(max(0, id)), wire.IngressPeerClient-1)
}

func (a *Acceptor) kickIngressVisitors(provider int) {
	a.linkMu.Lock()
	visitors := make(map[int]bool)
	for _, l := range a.links {
		if l.grant.Provider == provider && l.grant.Ingress != nil {
			visitors[l.visitor] = true
		}
		if l.grant.Origin != nil && l.visitor == provider && l.grant.Ingress != nil {
			visitors[l.grant.Provider] = true
		}
	}
	a.linkMu.Unlock()
	for visitor := range visitors {
		a.kickIngress(visitor)
	}
}

func (a *Acceptor) kickIngress(client int) {
	for _, s := range a.sessionsOf(client) {
		if s.t.hello.HasCap(wire.CapIngress) {
			s.kick()
		}
	}
}

// peerIngress adds policies for a live grant. A managed rule shares its
// settings only with the two authenticated sessions of the lease.
func (a *Acceptor) peerIngress(s *serverSession, rules []wire.IngressBudget) []wire.IngressBudget {
	a.linkMu.Lock()
	var visitor, provider []*coreapi.LinkGrant
	for _, l := range a.links {
		g := l.grant
		if g.Ingress == nil {
			continue
		}
		if g.Origin == s || g.Origin == nil && l.visitor == s.ClientID() {
			visitor = append(visitor, g)
		}
		if g.ProviderSession == s {
			provider = append(provider, g)
		}
	}
	a.linkMu.Unlock()
	for _, g := range visitor {
		up, _, client := g.Ingress()
		if up > 0 && g.IngressScope > 1 {
			rules = append(rules, wire.IngressBudget{Scope: g.IngressScope | wire.IngressUpload, BPS: up})
		}
		if client > 0 {
			rules = append(rules, wire.IngressBudget{Scope: peerClientScope(g.Provider), BPS: client})
		}
	}
	for _, g := range provider {
		_, down, _ := g.Ingress()
		if down > 0 {
			rules = append(rules, wire.IngressBudget{Scope: g.IngressScope, BPS: down})
		}
	}
	slices.SortFunc(rules, func(a, b wire.IngressBudget) int { return cmp.Compare(a.Scope, b.Scope) })
	return slices.CompactFunc(rules, func(a, b wire.IngressBudget) bool { return a.Scope == b.Scope })
}

// RefreshIngress publishes changes on the authenticated CONFIG channel.
// Older peers have no ingress policy and continue using the server's meter.
func (a *Acceptor) RefreshIngress() {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, sessions := range a.sess {
		for _, s := range sessions {
			if s.t.hello.HasCap(wire.CapIngress) {
				s.kick()
			}
		}
	}
}

type producerPolicy struct {
	limits map[uint64]int64
	active map[uint64]*producerBudget
}

type producerBudget struct {
	rate.ProducerBudget
	refs int
}

func (p *producerPolicy) apply(limits []wire.IngressBudget) {
	if len(limits) == 0 {
		p.limits = nil
	} else {
		if p.limits == nil {
			p.limits = make(map[uint64]int64, len(limits))
		} else {
			clear(p.limits)
		}
		for _, limit := range limits {
			p.limits[limit.Scope] = limit.BPS
		}
	}
	for scope, b := range p.active {
		b.SetLimit(p.limits[scope])
	}
}

func (p *producerPolicy) acquire(scope, client uint64, up bool) ([3]*rate.ProducerBudget, func()) {
	var out [3]*rate.ProducerBudget
	keys := [...]uint64{0, client, scope}
	if up {
		keys[2] |= wire.IngressUpload
	}
	if p.active == nil {
		p.active = make(map[uint64]*producerBudget)
	}
	for i, id := range keys {
		if i == 2 && scope <= 1 {
			continue
		}
		b := p.active[id]
		if b == nil {
			b = new(producerBudget)
			b.SetLimit(p.limits[id])
			p.active[id] = b
		}
		b.refs++
		out[i] = &b.ProducerBudget
	}
	return out, func() {
		for i, id := range keys {
			if out[i] == nil {
				continue
			}
			b := p.active[id]
			b.refs--
			// Retain configured buckets (and outstanding debt) across links.
			if b.refs == 0 && p.limits[id] == 0 {
				delete(p.active, id)
			}
		}
	}
}

func (s *clientSession) producer(ctx context.Context, scope, client uint64, up bool) ([3]*rate.ProducerBudget, func()) {
	if scope == 0 {
		return [3]*rate.ProducerBudget{}, func() {}
	}
	if s.configured != nil {
		select {
		case <-s.configured:
		case <-ctx.Done():
			return [3]*rate.ProducerBudget{}, func() {}
		}
	}
	s.mu.Lock()
	budgets, release := s.ingress.acquire(scope, client, up)
	s.mu.Unlock()
	return budgets, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		release()
	}
}

// relayProducer is only installed on an outer NPS-to-NPC stream (or directly
// on a relay PIPE). Nested TCP and UDP streams never consult the policy.
type relayProducer [3]*rate.ProducerBudget

func (b relayProducer) stream(c net.Conn, write bool) net.Conn {
	if b[0] == nil {
		return c
	}
	return rate.ProducerStream(c, write, b[:]...)
}

func (b relayProducer) packets(c net.Conn) {
	if udp, ok := c.(*udpConn); ok && b[0] != nil {
		producer := rate.ProducerPackets(b[:]...)
		udp.producer = &producer
	}
}

type producerConn struct {
	net.Conn
	release func()
}

func (c *producerConn) Close() error {
	defer c.release()
	return c.Conn.Close()
}

func (c *producerConn) CloseWrite() error {
	if half, ok := c.Conn.(interface{ CloseWrite() error }); ok {
		return half.CloseWrite()
	}
	return errors.ErrUnsupported
}

func (p *producerPolicy) prune() {
	maps.DeleteFunc(p.active, func(scope uint64, b *producerBudget) bool {
		return b.refs == 0 && p.limits[scope] == 0
	})
}
