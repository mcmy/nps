package proxy

import (
	"errors"
	"net"
	"sync"

	"github.com/djylb/nps/lib/model"
)

// PortRange serves the listeners of one task, with shared forwarding controls.
type PortRange struct {
	parent   *model.Tunnel
	children []PreparedBinder
	tasks    []*model.Tunnel
	bindOnce sync.Once
	bindErr  error
}

func NewPortRange(b NetBridge, parent *model.Tunnel, mappings []model.PortMapping, allowLocal bool) *PortRange {
	r := &PortRange{parent: parent}
	for _, mapping := range mappings {
		t := parent.PortListener(mapping)
		var listener PreparedBinder
		if t.Mode == "udp" {
			listener = NewUdpModeServer(b, t, allowLocal)
		} else {
			listener = NewTunnelModeServer(ProcessTunnel, b, t, allowLocal)
		}
		r.tasks = append(r.tasks, t)
		r.children = append(r.children, listener)
	}
	return r
}

func (r *PortRange) PrepareBind() error {
	if len(r.children) == 0 {
		return errors.New("port range has no listeners")
	}
	for _, child := range r.children {
		if err := child.PrepareBind(); err != nil {
			_ = r.Close()
			return err
		}
	}
	return nil
}

func (r *PortRange) Bind() error {
	if len(r.children) == 0 {
		return errors.New("port range has no listeners")
	}
	r.bindOnce.Do(func() {
		for i, child := range r.children {
			// Preparation precedes persistence. Attach the accepted parent's
			// controls before installing the per-socket wrappers.
			r.tasks[i].SharePortControls(r.parent)
			if err := child.Bind(); err != nil {
				r.bindErr = err
				_ = r.Close()
				return
			}
		}
	})
	return r.bindErr
}

func (r *PortRange) ListenAddrs() (net.Addr, net.Addr) {
	if len(r.children) == 0 {
		return nil, nil
	}
	return r.children[0].ListenAddrs()
}

func (r *PortRange) AllListenAddrs() []net.Addr {
	var out []net.Addr
	for _, child := range r.children {
		if tcp, udp := child.ListenAddrs(); tcp != nil {
			out = append(out, tcp)
		} else if udp != nil {
			out = append(out, udp)
		}
	}
	return out
}

func (r *PortRange) RestoreBind(_, _ net.Addr) error { return r.PrepareBind() }

func (r *PortRange) Start() error {
	if err := r.Bind(); err != nil {
		return err
	}
	results := make(chan error, len(r.children))
	for _, child := range r.children {
		go func() { results <- child.Start() }()
	}
	err := <-results
	_ = r.Close()
	for i := 1; i < len(r.children); i++ {
		<-results
	}
	return err
}

func (r *PortRange) Close() (err error) {
	for _, child := range r.children {
		err = errors.Join(err, child.Close())
	}
	return err
}
