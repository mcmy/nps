package coord

import (
	"log/slog"

	"github.com/djylb/holepunch/protocol"
)

// coordinationRecord correlates selection and contact evidence without
// recording peer addresses, session tokens, route keys or transport pins.
func coordinationRecord(e event, level slog.Level) slog.Record {
	rec := slog.NewRecord(e.At, level, "holepunch: coordination", 0)
	rec.AddAttrs(slog.String("event", e.Kind.String()), slog.String("session_id", e.SessionID),
		slog.String("role", string(e.Role)), slog.Int("round", e.Round), slog.String("reason", string(e.Reason)))
	switch data := e.Data.(type) {
	case reportedData:
		for _, family := range []protocol.Family{protocol.FamilyUDP4, protocol.FamilyUDP6} {
			i := family.Index()
			rec.Add(string(family)+"_local_addrs", data.LocalAddrs[i],
				string(family)+"_local_prefixes", data.LocalPrefixes[i])
		}
	case plannedData:
		rec.Add("pair_class", string(data.PairClass), "variant", data.Variant)
		for _, family := range data.Pair.SharedFamilies {
			rec.Add(string(family)+"_same_public_ip", data.Pair.SamePublicIP[family],
				string(family)+"_same_lan", data.Pair.LikelySameLAN[family], string(family)+"_lan_match", data.LANReason[family.Index()])
		}
		rec.Add("initiator_lan_candidates", data.LANCandidates[0], "responder_lan_candidates", data.LANCandidates[1],
			"initiator_lan_advertised", data.LANAdvertised[0], "responder_lan_advertised", data.LANAdvertised[1],
			"initiator_lan_planned", data.LANPlanned[0], "responder_lan_planned", data.LANPlanned[1])
	case roundEndedData:
		rec.Add("initiator_sent", data.Sent[0], "responder_sent", data.Sent[1],
			"initiator_hit", data.Hit[0], "responder_hit", data.Hit[1], "class", int(data.Class))
	case targetRejectedData:
		rec.Add("rule", data.Rule, "family", string(protocol.FamilyOf(data.Addr.Addr())))
	}
	return rec
}
