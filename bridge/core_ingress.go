package bridge

import (
	"cmp"
	"slices"

	"github.com/djylb/nps/internal/coreproto/coreapi"
	"github.com/djylb/nps/lib/model"
	"github.com/djylb/nps/lib/rate"
)

func (s *Bridge) coreIngress(client int) []coreapi.IngressBudget {
	var out []coreapi.IngressBudget
	add := func(scope uint64, bps int64) {
		if bps > 0 {
			out = append(out, coreapi.IngressBudget{Scope: scope, BPS: bps})
		}
	}
	add(0, rate.GlobalLimit())
	if c, err := s.store.GetClient(client); err == nil {
		add(1, c.Rate.Limit())
	}
	s.store.RangeClientTunnels(client, func(t *model.Tunnel) bool {
		if t.View().Mode == model.ModeClientLink {
			return true // Managed links publish budgets to the two lease sessions.
		}
		_, down := t.ConfiguredRateBytes()
		add(t.IngressScope(), down)
		return true
	})
	s.store.RangeClientHosts(client, func(h *model.Host) bool {
		_, down := h.ConfiguredRateBytes()
		add(model.HostIngressScope(h.Id), down)
		return true
	})
	slices.SortFunc(out, func(a, b coreapi.IngressBudget) int { return cmp.Compare(a.Scope, b.Scope) })
	return out
}
