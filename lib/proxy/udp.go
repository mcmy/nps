package proxy

import (
	"context"
	"io"
	"net"
	"strconv"
	"time"

	"github.com/djylb/netx"
	"github.com/djylb/netx/udpflow"
	"github.com/djylb/nps/lib/conn"
	"github.com/djylb/nps/lib/model"
	"github.com/djylb/nps/lib/rate"
)

const (
	// udpSessionIdleTimeout ends a session once neither direction has
	// carried a datagram for this long.
	udpSessionIdleTimeout = 60 * time.Second
	// udpSessionQueue is how many datagrams of a session wait to be relayed.
	udpSessionQueue = 1024
)

type UdpModeServer struct {
	*BaseServer
	listener net.Listener
	socket   *net.UDPConn
}

func NewUdpModeServer(bridge NetBridge, task *model.Tunnel, allowLocalProxy bool) *UdpModeServer {
	return &UdpModeServer{BaseServer: NewBaseServer(bridge, task, allowLocalProxy)}
}

func (s *UdpModeServer) PrepareBind() error {
	return s.prepareBind(net.JoinHostPort(s.Task.ListenIP(), strconv.Itoa(s.Task.Port)))
}

func (s *UdpModeServer) RestoreBind(_, udp net.Addr) error {
	return s.prepareBind(udp.String())
}

func (s *UdpModeServer) prepareBind(address string) error {
	return s.BindLocked(func() error {
		if s.socket == nil {
			addr, err := net.ResolveUDPAddr("udp", address)
			if err != nil {
				return err
			}
			socket, err := net.ListenUDP("udp", addr)
			if err != nil {
				return err
			}
			s.socket = socket
		}
		return nil
	})
}

// Bind gives each visitor address a session on the prepared UDP socket.
func (s *UdpModeServer) Bind() error {
	if err := s.PrepareBind(); err != nil {
		return err
	}
	return s.BindLocked(func() error {
		if s.listener != nil {
			return nil
		}
		if s.Bridge.IsServer() && s.Task.View().Mode != model.ModeClientLink {
			policy := rate.VisitorPacketAdmission(s.Task.Client.Rate, s.Task.RateLimiter())
			s.listener = newLimitedUDPListener(s.socket, policy, func(peer net.Addr) bool {
				return !datagramDenied(peer, s.Bridge.GlobalSource(), s.Task.Client, s.Task.View().Source)
			})
		} else {
			s.listener = udpflow.NewPacketListener(s.socket, udpflow.WithPacketIdleTimeout(udpSessionIdleTimeout),
				udpflow.WithPacketQueue(udpSessionQueue))
		}
		return nil
	})
}

func (s *UdpModeServer) ListenAddrs() (tcp, udp net.Addr) {
	_ = s.BindLocked(func() error {
		if s.socket != nil {
			udp = s.socket.LocalAddr()
		}
		return nil
	})
	return nil, udp
}

func (s *UdpModeServer) Start() error {
	if err := s.Bind(); err != nil {
		return err
	}
	for {
		c, err := s.listener.Accept()
		if err != nil {
			return nil
		}
		trace("udp session", "client", s.Task.Client.Id, "tunnel", s.Task.Id, "src_ip", srcIP(c.RemoteAddr()))
		go s.serve(c)
	}
}

// serve relays the datagrams of visitor, one session, through a link to the
// client until either side ends or the session idles out.
func (s *UdpModeServer) serve(visitor net.Conn) {
	defer func() { _ = visitor.Close() }()
	if s.Bridge.IsServer() {
		release, err := s.AcquireForwarding(s.Task.Client, s.Task.ControlGroup())
		if err != nil {
			limitExceeded(s.Task, s.Task.Client.Flow, err)
			return
		}
		defer release()
		if err := conn.CheckFlowLimits(s.Task.Flow, "Task"); err != nil {
			limitExceeded(s.Task, s.Task.Flow, err)
			return
		}
	}
	addr := visitor.RemoteAddr()
	route := s.Task.Route()
	isLocal := s.AllowLocalProxy && route.Target.LocalProxy || s.Task.Client.Id < 0
	link := conn.NewLink(conn.LinkUDP, route.Target.TargetStr, s.Task.Client.Cnf.Crypt, s.Task.Client.Cnf.Compress, addr.String(), isLocal)
	link.Option.Node = route.Node
	link.Option.IngressScope = s.Task.IngressScope()
	clientConn, err := s.Bridge.Session(s.Task.Client.Id).OpenLink(link, s.Task.Id)
	if err != nil {
		relayFailed(s.Task, route.Target.TargetStr, err)
		return
	}
	tunnel := clientConn
	if s.Task.View().Mode != model.ModeClientLink {
		target := conn.LinkConn(clientConn, link.Crypt, link.Compress, s.Bridge.LinkCert(), isLocal)
		tunnel = conn.NewFlowConn(target, s.Task.Flow, s.Task.Client.Flow)
	}
	if !isLocal || !s.Bridge.IsServer() {
		tunnel = netx.NewFramedConn(tunnel, netx.WithFramedDatagrams())
	}
	defer func() { _ = tunnel.Close() }()
	start := time.Now()
	var in, out int64
	defer func() { connClosed(s.Task, addr, route.Target.TargetStr, in, out, start) }()

	// The PROXY header, if any, goes in front of the first datagram, or of
	// every datagram with ProxyProtocolEach. It is built once.
	var visitorSide io.ReadWriteCloser = visitor
	var hc *headerConn
	var uploadPayload func(int64) int64
	if hdr := conn.ProxyProtocolHeader(route.Target.ProxyProtocol, addr, &net.UDPAddr{Port: s.Task.Port}); hdr != nil {
		if header, err := hdr.AppendBinary(nil); err != nil {
			log.Warn("proxy protocol header not built", "src_ip", srcIP(addr), "err", err)
		} else {
			hc = &headerConn{Conn: visitor, header: header, each: route.Target.ProxyProtocolEach}
			visitorSide = hc
			uploadPayload = func(written int64) int64 {
				return max(0, written-int64(hc.prefixSize))
			}
		}
	}
	// The relay ends with either side and closes both.
	var options []netx.RelayOption
	if s.Bridge.IsServer() && s.Task.View().Mode != model.ModeClientLink {
		up, down := rate.DatagramFlows(s.Task.Client.Rate, s.Task.RateLimiter(), uploadPayload)
		options = append(options, netx.WithRelayFlows(up, down))
	}
	in, out, err = netx.Relay(context.Background(), visitorSide, tunnel, options...)
	if hc != nil {
		in = hc.payload // the datagrams without their headers
	}
	if err != nil && !netx.IsClosed(err) {
		log.Debug("udp session ended", "src_ip", srcIP(addr), "err", err)
	}
}

// headerConn is the visitor side of a session whose datagrams carry a PROXY
// header: Read puts the header in front of each datagram it returns, of the
// first only unless each is set.
type headerConn struct {
	net.Conn
	header     []byte
	payload    int64 // the bytes read without the headers
	prefixSize int   // bytes prepended to the most recently read datagram
	each       bool
}

func (c *headerConn) Read(p []byte) (int, error) {
	h := len(c.header)
	c.prefixSize = h
	if h == 0 {
		n, err := c.Conn.Read(p)
		c.payload += int64(n)
		return n, err
	}
	if len(p) <= h {
		return 0, io.ErrShortBuffer
	}
	n, err := c.Conn.Read(p[h:])
	if err != nil {
		return n, err
	}
	copy(p, c.header)
	c.payload += int64(n)
	if !c.each {
		c.header = nil // later datagrams go without
	}
	return n + h, nil
}

func (s *UdpModeServer) Close() error {
	var listener net.Listener
	var socket *net.UDPConn
	s.MarkClosed(func() { listener, socket = s.listener, s.socket })
	if listener != nil {
		_ = listener.Close()
	} else if socket != nil {
		_ = socket.Close()
	}
	return nil
}
