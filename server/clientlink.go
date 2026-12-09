package server

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"time"

	"github.com/djylb/nps/bridge"
	"github.com/djylb/nps/lib/model"
	"github.com/djylb/nps/lib/proxy"
)

type managedTunnel struct {
	bridge *bridge.Bridge
	task   *model.Tunnel
	ctx    context.Context
	cancel context.CancelFunc

	mu    sync.Mutex
	lease *bridge.ClientLinkLease
	ready atomic.Bool
}

func (s *Server) newManagedTunnel(t *model.Tunnel) *managedTunnel {
	ctx, cancel := context.WithCancel(s.scope.Context())
	return &managedTunnel{bridge: s.bridge, task: t, ctx: ctx, cancel: cancel}
}

func (m *managedTunnel) prepare() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.ctx.Err() != nil {
		return proxy.ErrServerClosed
	}
	if m.lease != nil {
		return nil
	}
	lease, err := m.bridge.PrepareClientLink(m.ctx, m.task)
	if err == nil {
		m.lease = lease
	}
	return err
}

func (m *managedTunnel) Start() error {
	var lastError string
	for m.ctx.Err() == nil {
		err := m.prepare()
		if err == nil {
			m.mu.Lock()
			lease := m.lease
			m.mu.Unlock()
			err = lease.Activate()
			if err == nil {
				m.ready.Store(true)
				lastError = ""
				<-lease.Done()
				m.ready.Store(false)
			}
			_ = lease.Close()
			m.mu.Lock()
			m.lease = nil
			m.mu.Unlock()
		}
		if err != nil && !errors.Is(err, bridge.ErrClientLinkPending) && err.Error() != lastError && m.ctx.Err() == nil {
			log.Warn("client link listener unavailable", "tunnel", m.task.Id, "err", err)
			lastError = err.Error()
		}
		timer := time.NewTimer(time.Second)
		select {
		case <-m.ctx.Done():
			timer.Stop()
		case <-timer.C:
		}
	}
	return proxy.ErrServerClosed
}

func (m *managedTunnel) Close() error {
	m.cancel()
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.lease != nil {
		return m.lease.Close()
	}
	return nil
}

func (s *Server) restoreManagedTunnel(t *model.Tunnel) error {
	managed := s.newManagedTunnel(t)
	// Rebind before returning from a rollback when both endpoints are ready.
	// Start keeps retrying if a client or socket is temporarily unavailable.
	_ = managed.prepare()
	return s.serveTunnel(t, managed, nil)
}

func (s *Server) replaceManagedTunnel(previous, proposed *model.Tunnel, commit func() error) error {
	if err := s.bridge.CheckClientLink(proposed); err != nil {
		return err
	}
	_, running := s.tasks.Load(previous.Id)
	if running && commit != nil && previous.IsRateOnlyEdit(proposed) {
		return commit()
	}
	if running && previous.ClientLinkRoute("", "").Overlaps(proposed.ClientLinkRoute("", "")) {
		// The sockets may overlap even when the endpoints belong to distinct
		// client IDs. Close and acknowledge the former bind before rebinding.
		old, _ := s.tasks.LoadAndDelete(previous.Id)
		if err := old.(proxy.Service).Close(); err != nil {
			return errors.Join(err, s.restoreManagedTunnel(previous))
		}
		if err := s.stageManagedTunnel(proposed, commit); err != nil {
			if restoreErr := s.restoreManagedTunnel(previous); restoreErr != nil {
				return errors.Join(err, fmt.Errorf("restore client link: %w", restoreErr))
			}
			return err
		}
		return nil
	}
	return s.stageManagedTunnel(proposed, commit)
}

func (s *Server) stageManagedTunnel(t *model.Tunnel, commit func() error) error {
	m := s.newManagedTunnel(t)
	if err := m.prepare(); err != nil && !errors.Is(err, bridge.ErrClientLinkPending) {
		_ = m.Close()
		return err
	}
	return s.serveTunnel(t, m, commit)
}
