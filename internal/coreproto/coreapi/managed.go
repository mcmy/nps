package coreapi

import (
	"context"
	"net"
)

// ManagedListen is a staged listener on the originating NPC of a client link.
// Access proves possession of this lease on the authenticated outer session.
type ManagedListen struct {
	Address  string
	Protocol string
	Mode     string
	Access   []byte
}

type ManagedBinding interface {
	Start()
	Close() error
}

// ManagedSession is the capability of a full NPC session that supports
// server-managed client links.
type ManagedSession interface {
	Session
	ManagedNetwork() (id string, supported bool)
	MatchesClientKey(string) bool
	PrepareManagedListen(context.Context, ManagedListen) (net.Conn, error)
}
