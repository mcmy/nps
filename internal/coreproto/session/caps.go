package session

import (
	"slices"

	"github.com/djylb/nps/internal/coreproto/wire"
)

// serverCaps and clientCaps are what Hello advertises (§2.3).
var (
	serverCaps = []uint64{wire.CapLink}
	clientCaps = []uint64{wire.CapLink, wire.CapHealth, wire.CapShaping, wire.CapIngress}
)

func serverHello() []byte {
	return wire.AppendHello(nil, &wire.Hello{Caps: serverCaps, CompressAlgs: compressAlgs})
}

// clientHello advertises update only when the client can act on an update
// request (§2.3, §6).
func clientHello(agent, label, localAddr, installID string, canUpdate, visitorOnly bool, managed ...[]byte) []byte {
	caps := clientCaps
	if canUpdate {
		caps = append(slices.Clone(caps), wire.CapUpdate)
	}
	var network []byte
	if len(managed) > 0 && !visitorOnly {
		caps = append(slices.Clone(caps), wire.CapManagedListen)
		network = managed[0]
	}
	return wire.AppendHello(nil, &wire.Hello{ManagedNetwork: network, Caps: caps, CompressAlgs: compressAlgs, Agent: agent, Label: label, VisitorOnly: visitorOnly, LocalAddr: localAddr, InstallID: installID})
}
