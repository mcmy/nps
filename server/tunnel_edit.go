package server

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strings"
	"syscall"

	"github.com/djylb/nps/lib/logevent"
	"github.com/djylb/nps/lib/model"
	"github.com/djylb/nps/lib/proxy"
	"github.com/djylb/slogx"
)

// The web manager recognizes this error text for its port validation message.
var errTunnelPort = errors.New("the port open error")

func (s *Server) checkTunnelPort(t *model.Tunnel) error {
	mode := t.View().Mode
	mappings, err := t.PortMappings()
	if err != nil {
		return err
	}
	for _, mapping := range mappings {
		if !s.ports.Allows(mapping.Port) {
			return errTunnelPort
		}
	}
	if len(mappings) == 0 && mode != "secret" && mode != "httpHostServer" && !s.ports.Allows(t.Port) {
		return errTunnelPort
	}
	return nil
}

// ReplaceTunnel applies an edit without publishing the proposed task before
// its listeners can serve it. An overlapping socket can require a rebind.
// In that case the old configuration is restarted if binding or saving fails.
func (s *Server) ReplaceTunnel(previous, proposed *model.Tunnel, commit func() error) error {
	s.tunnelMu.Lock()
	defer s.tunnelMu.Unlock()
	if s.scope.Context().Err() != nil {
		return ErrClosed
	}
	current, err := s.db.GetTask(previous.Id)
	if err != nil || current != previous {
		return errors.New("tunnel changed before it could be saved")
	}
	if previous.View().Mode == model.ModeClientLink || proposed.View().Mode == model.ModeClientLink {
		if previous.View().Mode != proposed.View().Mode {
			return errors.New("client link mode cannot be changed")
		}
		return s.replaceManagedTunnel(previous, proposed, commit)
	}
	if err = s.checkTunnelPort(proposed); err != nil {
		return rejectedTunnelBind(proposed, err)
	}
	if s.TunnelRunning(previous.Id) && previous.IsRateOnlyEdit(proposed) {
		return commit()
	}

	svr, err := s.prepareTunnelListener(proposed)
	if err == nil {
		return s.serveTunnel(proposed, svr, commit)
	}
	old, _ := s.tasks.Load(previous.Id)
	bound, ok := old.(proxy.PreparedBinder)
	if !ok {
		return rejectedTunnelBind(proposed, err)
	}
	tcp, udp := bound.ListenAddrs()
	conflict := listenerConflict(tcp, udp, err)
	if addresses, ok := bound.(interface{ AllListenAddrs() []net.Addr }); ok && !conflict {
		for _, addr := range addresses.AllListenAddrs() {
			var overlaps bool
			if strings.HasPrefix(addr.Network(), "udp") {
				overlaps = listenerConflict(nil, addr, err)
			} else {
				overlaps = listenerConflict(addr, nil, err)
			}
			if overlaps {
				conflict = true
				break
			}
		}
	}
	if !conflict {
		return rejectedTunnelBind(proposed, err)
	}

	// Check that the new address and listener options work while the old
	// sockets are still open. The real port is checked again during binding.
	probe := proposed.Clone()
	probe.Port, probe.Ports = 0, ""
	if test, err := s.prepareTunnelListener(probe); err != nil {
		return rejectedTunnelBind(proposed, err)
	} else {
		_ = test.Close()
	}

	s.tasks.CompareAndDelete(previous.Id, old)
	if err = bound.Close(); err == nil {
		svr, err = s.prepareTunnelListener(proposed)
		if err == nil {
			err = s.serveTunnel(proposed, svr, commit)
			if err == nil {
				return nil
			}
		} else {
			err = rejectedTunnelBind(proposed, err)
		}
	}

	// The old task remains authoritative. Restore its prior binding even if
	// the current port policy would reject a new task on that port.
	restored, ok := s.newMode(previous).(proxy.PreparedBinder)
	if !ok {
		return errors.Join(err, fmt.Errorf("restore tunnel %d listener: unexpected mode %q", previous.Id, previous.View().Mode))
	}
	restoreErr := restored.RestoreBind(tcp, udp)
	if restoreErr == nil {
		restoreErr = s.serveTunnel(previous, restored, nil)
	}
	if restoreErr != nil {
		_ = restored.Close()
		return errors.Join(err, fmt.Errorf("restore tunnel %d listener: %w", previous.Id, restoreErr))
	}
	return err
}

func rejectedTunnelBind(t *model.Tunnel, err error) error {
	reason := logevent.NetReason(err)
	if errors.Is(err, errTunnelPort) {
		reason = "port_policy"
	} else if addressInUse(err) {
		reason = "in_use"
	}
	slogx.Emit(context.Background(), log, &logevent.ListenFailed, "route", tunnelRoute(t), "tunnel", t.Id,
		"client", clientID(t), "listen", tunnelListen(t), "reason", reason, "err", err)
	if addressInUse(err) {
		return errTunnelPort
	}
	return err
}

func addressInUse(err error) bool {
	// Winsock returns WSAEADDRINUSE (10048) through net.OpError.
	return errors.Is(err, syscall.EADDRINUSE) || errors.Is(err, syscall.Errno(10048))
}

func listenerConflict(tcp, udp net.Addr, err error) bool {
	var op *net.OpError
	if !addressInUse(err) || !errors.As(err, &op) || op.Addr == nil {
		return false
	}
	old := tcp
	if strings.HasPrefix(op.Net, "udp") {
		old = udp
	}
	if old == nil {
		return false
	}
	current, currentErr := netip.ParseAddrPort(old.String())
	wanted, wantedErr := netip.ParseAddrPort(op.Addr.String())
	return currentErr == nil && wantedErr == nil && current.Port() == wanted.Port() &&
		model.ListenIPsOverlap(current.Addr().String(), wanted.Addr().String())
}
