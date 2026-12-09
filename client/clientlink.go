package client

import (
	"context"
	"crypto/sha256"
	"errors"
	"net"
	"net/netip"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/djylb/nps/internal/coreproto/coreapi"
	"github.com/djylb/nps/lib/conn"
	"github.com/djylb/nps/lib/model"
	"github.com/djylb/nps/lib/proxy"
)

// ClientLinkNetwork identifies a shared loopback network for cycle checks.
// It is a topology hint and plays no part in session authentication.
func ClientLinkNetwork() []byte {
	network := localClientLinkNetwork()
	if network == "" {
		group := strings.TrimSpace(os.Getenv("NPC_CLIENTLINK_NETWORK_ID"))
		if group == "" {
			return nil
		}
		network = "group:" + group
	}
	digest := sha256.Sum256([]byte("nps client link network:" + network))
	return digest[:]
}

type managedAccess struct{ secretAccess }

func (a *managedAccess) Session(int) conn.ClientSession { return a }

func (a *managedAccess) OpenLink(link *conn.Link, _ int) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(a.ctx, 15*time.Second)
	defer cancel()
	request := coreRequest(link)
	request.WantReply = true
	return a.core.OpenLink(ctx, request)
}

type clientLinkBinding struct {
	servers []proxy.PreparedBinder
	wg      sync.WaitGroup
}

func (b *clientLinkBinding) Start() {
	for _, srv := range b.servers {
		b.wg.Go(func() { _ = srv.Start() })
	}
}

func (b *clientLinkBinding) Close() error {
	var err error
	for _, srv := range b.servers {
		err = errors.Join(err, srv.Close())
	}
	b.wg.Wait()
	return err
}

// PrepareClientLink binds both requested protocols before the NPC acknowledges
// the listener. The authenticated command stream governs its lifetime.
func PrepareClientLink(ctx context.Context, cfg coreapi.ManagedListen, visitor coreapi.Visitor) (coreapi.ManagedBinding, error) {
	addr, err := netip.ParseAddrPort(cfg.Address)
	if err != nil || addr.Port() == 0 || addr.Addr().IsMulticast() {
		return nil, errors.New("invalid client link listen address")
	}
	if cfg.Protocol != "tcp" && cfg.Protocol != "udp" && cfg.Protocol != "all" {
		return nil, errors.New("invalid client link protocol")
	}
	if cfg.Mode != "auto" && cfg.Mode != "relay" && cfg.Mode != "direct" {
		return nil, errors.New("invalid client link connection mode")
	}
	access := &managedAccess{secretAccess{core: visitor, ctx: ctx}}
	task := &model.Tunnel{Id: 0, Mode: model.ModeClientLink, Port: int(addr.Port()), ServerIp: addr.Addr().String(),
		Status: true, Flow: &model.Flow{}, Target: &model.Target{},
		Client: &model.Client{Cnf: &model.Config{}, Status: true, IsConnect: true, Flow: &model.Flow{}}}
	binding := new(clientLinkBinding)
	if cfg.Protocol != "udp" {
		binding.servers = append(binding.servers, proxy.NewTunnelModeServer(proxy.ProcessTunnel, access, task, false))
	}
	if cfg.Protocol != "tcp" {
		binding.servers = append(binding.servers, proxy.NewUdpModeServer(access, task, false))
	}
	for _, srv := range binding.servers {
		if err := srv.PrepareBind(); err != nil {
			_ = binding.Close()
			return nil, err
		}
	}
	return binding, nil
}
