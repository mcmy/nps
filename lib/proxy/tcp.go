package proxy

import (
	"errors"
	"fmt"
	"net"
	"strconv"

	"github.com/djylb/netx"
	"github.com/djylb/netx/httpproxy"
	"github.com/djylb/netx/socks5"
	"github.com/djylb/nps/lib/conn"
	"github.com/djylb/nps/lib/model"
)

type TunnelModeServer struct {
	*BaseServer
	process           process
	address           string
	listener          net.Listener
	udp               net.PacketConn
	socks5            *socks5.Server
	httpProxy         *httpproxy.Server
	activeConnections netx.ConnGroup
}

// NewTunnelModeServer tcp|host|mixproxy
func NewTunnelModeServer(process process, bridge NetBridge, task *model.Tunnel, allowLocalProxy bool) *TunnelModeServer {
	s := &TunnelModeServer{
		BaseServer:        NewBaseServer(bridge, task, allowLocalProxy),
		process:           process,
		activeConnections: netx.ConnGroup{},
	}
	s.webObservation = task.NewWebTransportObservation()
	s.socks5 = newSocks5Server(s)
	s.httpProxy = newHTTPProxyServer(s)
	return s
}

func (s *TunnelModeServer) PrepareBind() error {
	address := net.JoinHostPort(s.Task.ListenIP(), strconv.Itoa(s.Task.Port))
	udpAddress := ""
	if s.usesSocks5UDP() {
		udpAddress = address
	}
	return s.prepareBind(address, udpAddress)
}

func (s *TunnelModeServer) RestoreBind(tcp, udp net.Addr) error {
	udpAddress := ""
	if udp != nil {
		udpAddress = udp.String()
	}
	return s.prepareBind(tcp.String(), udpAddress)
}

func (s *TunnelModeServer) prepareBind(tcpAddress, udpAddress string) error {
	return s.BindLocked(func() error {
		if s.listener != nil {
			return nil
		}
		var udp net.PacketConn
		if udpAddress != "" {
			var err error
			if udp, err = conn.NewUdpConnByAddr(udpAddress); err != nil {
				return err
			}
		}
		listen := func(address string) (net.Listener, error) { return net.Listen("tcp", address) }
		if mode := s.Task.View().Mode; mode == "tcpTrans" || mode == "p2pt" {
			listen = listenTransparent
		}
		listener, err := listen(tcpAddress)
		if err != nil {
			if udp != nil {
				_ = udp.Close()
			}
			return err
		}
		s.udp = udp
		s.listener = listener
		s.address = tcpAddress
		return nil
	})
}

// Bind opens the sockets and connects them to this tunnel's rate and ACL state.
func (s *TunnelModeServer) Bind() error {
	if err := s.PrepareBind(); err != nil {
		return err
	}
	return s.BindLocked(func() error {
		s.webObservation.Start()
		if s.udp != nil && s.socks5.UDPSocket == nil {
			s.socks5.UDPSocket = socks5PacketConn(s.Bridge, s.Task, s.udp)
		}
		return nil
	})
}

func (s *TunnelModeServer) ListenAddrs() (tcp, udp net.Addr) {
	_ = s.BindLocked(func() error {
		if s.listener != nil {
			tcp = s.listener.Addr()
		}
		if s.udp != nil {
			udp = s.udp.LocalAddr()
		}
		return nil
	})
	return tcp, udp
}

func (s *TunnelModeServer) Start() error {
	if err := s.Bind(); err != nil {
		return err
	}
	_ = conn.Accept(s.listener, s.handleConn)
	_ = s.socks5.Close()
	_ = s.httpProxy.Close()
	return nil
}

func (s *TunnelModeServer) Close() error {
	var listener net.Listener
	var unassignedUDP net.PacketConn
	s.MarkClosed(func() {
		s.webObservation.Close()
		listener = s.listener
		if s.socks5.UDPSocket == nil {
			unassignedUDP = s.udp
		}
	})
	if unassignedUDP != nil {
		_ = unassignedUDP.Close()
	}
	_ = s.activeConnections.Close()
	_ = s.socks5.Close()
	_ = s.httpProxy.Close()
	if listener == nil {
		return nil
	}
	if err := listener.Close(); err != nil && !errors.Is(err, net.ErrClosed) {
		return err
	}
	return nil
}

func (s *TunnelModeServer) ServeVirtual(c net.Conn) {
	if c != nil {
		go s.handleConn(c)
	}
}

func (s *TunnelModeServer) DialVirtual(rAddr string) (net.Conn, error) {
	remote, err := conn.ParseTCPAddr(rAddr)
	if err != nil {
		return nil, fmt.Errorf("invalid remote addr %q: %w", rAddr, err)
	}
	local, _ := conn.ParseTCPAddr(s.address)
	a, b := net.Pipe()
	// handleConn owns the server end and closes it.
	//noinspection GoResourceLeak
	go s.handleConn(netx.NewAddrOverrideConn(b, local, remote))
	return a, nil
}

func (s *TunnelModeServer) handleConn(c net.Conn) {
	if c == nil {
		return
	}
	remove, err := s.activeConnections.Add(c)
	if err != nil {
		_ = c.Close()
		return
	}
	defer func() {
		remove()
		_ = c.Close()
	}()

	if s.Bridge.IsServer() {
		release, err := s.AcquireForwarding(s.Task.Client, s.Task.ControlGroup())
		if err != nil {
			limitExceeded(s.Task, s.Task.Client.Flow, err)
			_ = c.Close()
			return
		}
		defer release()
	}
	trace("tcp connection", "client", s.Task.Client.Id, "tunnel", s.Task.Id, "src_ip", srcIP(c.RemoteAddr()))

	_ = s.process(conn.NewConn(c), s)
}

func (s *TunnelModeServer) usesSocks5UDP() bool {
	if s == nil || s.Task == nil {
		return false
	}
	_, socksEnabled := effectiveMixProxyFlags(s.Task)
	return socksEnabled
}

type process func(c *conn.Conn, s *TunnelModeServer) error

// ProcessTunnel tcp proxy
func ProcessTunnel(c *conn.Conn, s *TunnelModeServer) error {
	flows := []conn.Flow{s.Task.Flow, s.Task.Client.Flow}
	err := s.DealTarget(c, s.Task.Client, nil, conn.LinkTCP, nil, flows, s.Task)
	if !errors.Is(err, model.ErrNoTarget) {
		return err
	}
	if s.Bridge.IsServer() {
		_ = c.Close()
		relayFailed(s.Task, "", err)
		return err
	}
	target := s.Task.View().Target
	return s.DealClient(c, s.Task.Client, "", nil, conn.LinkTCP, nil, flows, target.ProxyProtocol, target.LocalProxy, s.Task)
}
