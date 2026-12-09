package model

import (
	"errors"
	"fmt"
	"net/netip"

	"github.com/djylb/nps/lib/rate"
)

const ModeClientLink = "clientlink"

var ErrClientLinkCycle = errors.New("client link would create a forwarding loop")
var ErrClientLinkConflict = errors.New("client link listen address and port are already assigned")

func (t *Tunnel) ClientLinkRate() *rate.Rate {
	t.Lock()
	defer t.Unlock()
	if t.linkRate == nil {
		t.linkRate = rate.NewRate(limitBytes(t.LinkRateLimit))
	}
	return t.linkRate
}

func (t *Tunnel) SetClientLinkRate(limit int) {
	t.Lock()
	defer t.Unlock()
	if t.LinkRateLimit == limit {
		return
	}
	t.LinkRateLimit = limit
	if t.linkRate != nil {
		t.linkRate.ResetLimit(limitBytes(limit))
	}
}

func (t *Tunnel) ValidateClientLink() error {
	t.RLock()
	defer t.RUnlock()
	if t.Client == nil || t.Client.Id <= 0 || t.LinkClientID <= 0 || t.LinkClientID == t.Client.Id {
		return errors.New("select two distinct clients for the client link")
	}
	if t.Port < 1 || t.Port > 65535 || t.LinkTargetPort < 1 || t.LinkTargetPort > 65535 {
		return errors.New("client link ports must be between 1 and 65535")
	}
	if t.LinkRateLimit < 0 {
		return errors.New("client link shared rate must be non-negative")
	}
	ip, err := netip.ParseAddr(t.ServerIp)
	if err != nil || ip.IsMulticast() {
		return errors.New("client link requires a unicast or wildcard listen address")
	}
	switch t.LinkProtocol {
	case "tcp", "udp", "all":
	default:
		return errors.New("invalid client link protocol")
	}
	switch t.LinkMode {
	case "auto", "relay", "direct":
	default:
		return errors.New("invalid client link connection mode")
	}
	return nil
}

type ClientLinkRoute struct {
	Source, Target         string
	ListenPort, TargetPort int
	Protocol               string
	ListenIP               string
	IPv4Loopback           bool
}

func (t *Tunnel) ClientLinkRoute(source, target string) ClientLinkRoute {
	ip, _ := netip.ParseAddr(t.ServerIp)
	ip = ip.Unmap()
	return ClientLinkRoute{Source: source, Target: target, ListenPort: t.Port, TargetPort: t.LinkTargetPort,
		ListenIP: t.ServerIp, Protocol: t.LinkProtocol, IPv4Loopback: ip.IsUnspecified() || ip == netip.MustParseAddr("127.0.0.1")}
}

func (r ClientLinkRoute) Overlaps(other ClientLinkRoute) bool {
	return r.ListenPort == other.ListenPort && ListenIPsOverlap(r.ListenIP, other.ListenIP) &&
		(r.Protocol == other.Protocol || r.Protocol == "all" || other.Protocol == "all")
}

func CheckClientLinkConflict(candidate ClientLinkRoute, existing []ClientLinkRoute) error {
	for _, route := range existing {
		if route.Source == candidate.Source && route.Overlaps(candidate) {
			return ErrClientLinkConflict
		}
	}
	return nil
}

// CheckClientLinkCycle follows only listeners reached by a dial to IPv4
// loopback. TCP and UDP have independent route graphs.
func CheckClientLinkCycle(candidate ClientLinkRoute, existing []ClientLinkRoute) error {
	type endpoint struct {
		network string
		port    int
	}
	for _, network := range []string{"tcp", "udp"} {
		listens := func(r ClientLinkRoute) bool {
			return r.IPv4Loopback && (r.Protocol == "all" || r.Protocol == network)
		}
		if !listens(candidate) {
			continue
		}
		edges := make(map[endpoint][]endpoint)
		for _, route := range existing {
			if listens(route) {
				from := endpoint{route.Source, route.ListenPort}
				edges[from] = append(edges[from], endpoint{route.Target, route.TargetPort})
			}
		}
		from := endpoint{candidate.Source, candidate.ListenPort}
		seen := make(map[endpoint]bool)
		queue := []endpoint{{candidate.Target, candidate.TargetPort}}
		for len(queue) > 0 {
			next := queue[0]
			queue = queue[1:]
			if next == from {
				return fmt.Errorf("%s: %w", network, ErrClientLinkCycle)
			}
			if !seen[next] {
				seen[next] = true
				queue = append(queue, edges[next]...)
			}
		}
	}
	return nil
}
