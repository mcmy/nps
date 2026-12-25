package coord

import (
	"net/netip"
	"slices"

	"github.com/djylb/holepunch/internal/netaddr"
	engine "github.com/djylb/holepunch/internal/plan"
	"github.com/djylb/holepunch/protocol"
)

// Only the primary fires the LAN stage. Its concrete Local may describe
// the route to the Internet even though it listens on every interface.
// Keep the observed socket ID and the actual listening port on every alias.
type lanEndpoint struct {
	protocol.Endpoint
	prefix netip.Prefix
}

func primaryLAN(fr protocol.FamilyReport) []lanEndpoint {
	var out []lanEndpoint
	if len(fr.Sockets) == 0 {
		return nil
	}
	sk := fr.Sockets[0]
	port := sk.Local.Port()
	if sk.Kind != protocol.SocketPrimary || sk.ID != uint8(fr.Family.Index())<<7 || port < netaddr.MinUserPort || engine.SensitivePort(port) {
		return nil
	}
	// Older clients only reported Overlay on wildcard sockets.
	wildcard := fr.PrimaryWildcard || len(fr.Overlay) > 0
	for _, p := range fr.LocalPrefixes {
		ip := p.Addr()
		if !wildcard && ip != sk.Local.Addr() || !netaddr.LANHost(p, ip) || slices.Contains(fr.Overlay, ip) {
			continue
		}
		out = append(out, lanEndpoint{protocol.Endpoint{Source: protocol.EndpointLAN, Socket: sk.ID, Addr: netip.AddrPortFrom(ip, port)}, p})
	}
	return out
}

func familyReport(rep protocol.ProbeReport, f protocol.Family) protocol.FamilyReport {
	for _, fr := range rep.Families {
		if fr.Family == f {
			return fr
		}
	}
	return protocol.FamilyReport{}
}

// matchLAN runs only for two verified public primaries in bounded mode.
// Match before truncating so unrelated adapters cannot consume the LAN
// budget. The planner, admission and disclosure all get the same subset.
func matchLAN(out *planOut, f protocol.Family, reports [2]protocol.FamilyReport, samePublic bool) bool {
	var candidates [2][]lanEndpoint
	var endpoints [2][]protocol.Endpoint
	var added [2]int
	for i, fr := range reports {
		candidates[i] = primaryLAN(fr)
		fv, _ := familyView(out.views[i], f)
		for _, e := range fv.Endpoints {
			if e.Source != protocol.EndpointLAN || !netaddr.Private(e.Addr.Addr()) {
				endpoints[i] = append(endpoints[i], e)
			}
		}
	}
	for _, a := range candidates[0] {
		for _, b := range candidates[1] {
			x, y := a.Addr.Addr(), b.Addr.Addr()
			if !netaddr.LANHost(a.prefix, y) || !netaddr.LANHost(b.prefix, x) {
				continue
			}
			if x == y && (!samePublic || x != reports[0].Sockets[0].Local.Addr() || y != reports[1].Sockets[0].Local.Addr()) {
				continue
			}
			pair := [2]protocol.Endpoint{a.Endpoint, b.Endpoint}
			fits := true
			for i, e := range pair {
				if !slices.Contains(endpoints[i], e) && (added[i] >= protocol.MaxLANTargets || len(endpoints[i]) >= protocol.MaxEndpoints) {
					fits = false
				}
			}
			if !fits {
				continue
			}
			for i, e := range pair {
				if !slices.Contains(endpoints[i], e) {
					endpoints[i] = append(endpoints[i], e)
					added[i]++
				}
			}
		}
	}
	if added[0] == 0 {
		out.lanReason[f.Index()] = "no_mutual_prefix"
		if len(candidates[0]) == 0 || len(candidates[1]) == 0 {
			out.lanReason[f.Index()] = "no_usable_binding"
		}
		return false
	}
	for r, eps := range endpoints {
		for _, v := range []*protocol.PeerView{&out.views[r], &out.pviews[r]} {
			for i := range v.Families {
				if v.Families[i].Family == f {
					v.Families[i].Endpoints = slices.Clone(eps)
				}
			}
		}
	}
	out.lanReason[f.Index()] = "mutual_prefix"
	return true
}
