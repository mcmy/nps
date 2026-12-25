package client

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"log/slog"
	"net"
	"net/netip"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/djylb/holepunch"
	"github.com/djylb/holepunch/coord"
	"github.com/djylb/holepunch/natprobe"
	"github.com/djylb/holepunch/protocol"
	"github.com/djylb/nps/internal/coreproto/coreapi"
)

// Run the real observer, coordinator and two punching clients. Only loopback
// UDP is used. The six-byte header models the source selected per destination.
type punchLab struct {
	sync.Mutex
	routes                map[netip.AddrPort]net.Addr
	public, corrupt       bool
	lanWrites, unexpected int
}
type labHost struct {
	holepunch.Network
	lab                *punchLab
	external, outbound netip.Addr
	local              netip.Prefix
	viaTunnel          bool
}

func (h labHost) OutboundAddr(context.Context, string) (netip.Addr, error) { return h.outbound, nil }
func (h labHost) RouteSource(_ context.Context, dst netip.AddrPort) (netip.Addr, error) {
	if !h.viaTunnel && h.local.Contains(dst.Addr()) {
		return h.local.Addr(), nil
	}
	return h.outbound, nil
}

func (h labHost) InterfaceAddrs() ([]net.Interface, [][]netip.Prefix, error) {
	if !h.local.IsValid() {
		return nil, nil, errors.New("unavailable")
	}
	var tunnel []netip.Prefix
	if h.outbound != h.local.Addr() {
		tunnel = []netip.Prefix{netip.PrefixFrom(h.outbound, 32)}
	}
	return []net.Interface{
		{Flags: net.FlagUp | net.FlagPointToPoint},
		{Flags: net.FlagUp},
		{},
		{Flags: net.FlagUp},
	}, [][]netip.Prefix{
		tunnel,
		{netip.MustParsePrefix("172.20.6.1/24")},
		{netip.MustParsePrefix("10.22.2.99/23")},
		{h.local},
	}, nil
}

type labSocket struct {
	net.PacketConn
	h     labHost
	local netip.AddrPort
}

func (h labHost) ListenPacket(_ context.Context, network string, ap netip.AddrPort, _ string) (net.PacketConn, error) {
	if network != "udp4" {
		return nil, errors.New("v4 only")
	}
	c, err := net.ListenPacket(network, "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	if !ap.Addr().IsValid() {
		ap = netip.AddrPortFrom(netip.IPv4Unspecified(), ap.Port())
	}
	if ap.Port() == 0 {
		ap = netip.AddrPortFrom(ap.Addr(), c.LocalAddr().(*net.UDPAddr).AddrPort().Port())
	}
	h.lab.Lock()
	defer h.lab.Unlock()
	h.lab.routes[netip.AddrPortFrom(h.external, ap.Port())] = c.LocalAddr()
	if h.local.IsValid() && (ap.Addr().IsUnspecified() || ap.Addr() == h.local.Addr()) {
		h.lab.routes[netip.AddrPortFrom(h.local.Addr(), ap.Port())] = c.LocalAddr()
	}
	return &labSocket{c, h, ap}, nil
}
func (c *labSocket) LocalAddr() net.Addr { return net.UDPAddrFromAddrPort(c.local) }
func (c *labSocket) WriteTo(p []byte, a net.Addr) (int, error) {
	dst := a.(*net.UDPAddr).AddrPort()
	l := c.h.lab
	l.Lock()
	route := l.routes[dst]
	src := c.h.external
	if dst.Addr().IsPrivate() {
		l.lanWrites++
		if !c.h.local.Contains(dst.Addr()) || route == nil {
			l.unexpected++
		}
		src = c.h.local.Addr()
	} else if !l.public && dst.Addr() != labObserver && c.h.external != labObserver {
		route = nil
	}
	l.Unlock()
	if route == nil {
		return len(p), nil
	}
	ip := src.As4()
	msg := binary.BigEndian.AppendUint16(ip[:], c.local.Port())
	msg = append(msg, p...)
	if l.corrupt && dst.Addr().IsPrivate() && len(p) > 0 {
		msg[len(msg)-1] ^= 1
	}
	_, err := c.PacketConn.WriteTo(msg, route)
	return len(p), err
}
func (c *labSocket) ReadFrom(p []byte) (int, net.Addr, error) {
	msg := make([]byte, len(p)+6)
	n, _, err := c.PacketConn.ReadFrom(msg)
	if err != nil {
		return 0, nil, err
	}
	if n < 6 {
		return 0, nil, errors.New("short lab datagram")
	}
	src := netip.AddrPortFrom(netip.AddrFrom4([4]byte(msg)), binary.BigEndian.Uint16(msg[4:]))
	return copy(p, msg[6:n]), net.UDPAddrFromAddrPort(src), nil
}

// legacyReport drops fields added after the indicated release while
// keeping the same authenticated frame format.
type legacyReport struct {
	holepunch.Signal
	noPrefixes bool
}

func (r legacyReport) Send(ctx context.Context, msg []byte) error {
	const header = 8
	if len(msg) < header || protocol.MessageType(msg[3]) != protocol.MsgProbeReport {
		return r.Signal.Send(ctx, msg)
	}
	report, err := protocol.Unmarshal[protocol.ProbeReport](protocol.MsgProbeReport, msg[header:])
	if err != nil {
		return err
	}
	for i := range report.Families {
		report.Families[i].PrimaryWildcard = false
		if r.noPrefixes {
			report.Families[i].LocalPrefixes = nil
		}
	}
	b, err := protocol.Marshal(&report)
	if err != nil {
		return err
	}
	out := append(bytes.Clone(msg[:header]), b...)
	binary.BigEndian.PutUint32(out[4:], uint32(len(b)))
	return r.Signal.Send(ctx, out)
}

var labObserver = netip.MustParseAddr("203.0.113.10")

func TestMultiNICPair(t *testing.T) {
	for _, tc := range []struct {
		name                                                   string
		tunnel, one, public, corrupt, noList, pinned, verified bool
		f3, old, mismatch, wrongPin, denied, viaTunnel, native bool
		want                                                   protocol.PathKind
	}{
		{name: "different exits", want: protocol.PathLAN},
		{name: "one tunnel", one: true, want: protocol.PathLAN},
		{name: "public and LAN", tunnel: true, public: true, want: protocol.PathLAN},
		{name: "f3 reports", one: true, f3: true, want: protocol.PathLAN},
		{name: "old no masks", old: true, public: true, want: protocol.PathPublic},
		{name: "asymmetric masks", mismatch: true, public: true, want: protocol.PathPublic},
		{name: "wrong QUIC pin", one: true, wrongPin: true, want: protocol.PathLAN},
		{name: "unauthorized", one: true, denied: true},
		{name: "two tunnels", tunnel: true, want: protocol.PathLAN},
		{name: "native public", native: true, public: true, want: protocol.PathPublic},
		{name: "public only", noList: true, public: true, want: protocol.PathPublic},
		{name: "wrong LAN identity", tunnel: true, corrupt: true},
		{name: "same subnet elsewhere", tunnel: true, corrupt: true, public: true, want: protocol.PathPublic},
		{name: "explicit bind", tunnel: true, pinned: true, public: true, want: protocol.PathPublic},
		{name: "LAN diverted by policy", tunnel: true, viaTunnel: true, public: true, want: protocol.PathPublic},
		{name: "verified only", tunnel: true, verified: true, public: true, want: protocol.PathPublic},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 9*time.Second)
			defer cancel()
			lab := &punchLab{routes: map[netip.AddrPort]net.Addr{}, public: tc.public, corrupt: tc.corrupt}
			var logs bytes.Buffer
			logger := slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
			cfg := coord.HostConfig{
				Env:      holepunch.Env{Net: labHost{lab: lab, external: labObserver}, Logger: logger},
				Groups:   []natprobe.ObserverGroup{{Bind: labObserver}},
				Families: []protocol.Family{protocol.FamilyUDP4},
				Policy: holepunch.PolicyFuncs{Pair: func(context.Context, holepunch.PeerID, holepunch.PeerID) error {
					if tc.denied {
						return holepunch.ErrDenied
					}
					return nil
				}},
				Timeouts: protocol.Timeouts{ProbeTimeoutMs: 800, HandshakeTimeoutMs: 3000, MaxRounds: 1, TransportTimeoutMs: 1500},
			}
			if tc.verified {
				cfg.Targets = coord.TargetsVerifiedOnly
			}
			h, err := coord.NewHost(ctx, cfg)
			if err != nil {
				t.Fatal(err)
			}
			defer h.Close()
			var wg sync.WaitGroup
			var server [2]holepunch.Signal
			var got [2]protocol.PathKind
			var errs [2]error
			var paths [2]*coreapi.DirectPath
			for i, addr := range []string{"10.22.2.12/23", "10.22.3.17/23"} {
				local := netip.MustParsePrefix(addr)
				if tc.mismatch && i == 0 {
					local = netip.PrefixFrom(local.Addr(), 24)
				}
				n := labHost{lab: lab, local: local, external: netip.AddrFrom4([4]byte{192, 0, 2, byte(i + 1)}), outbound: local.Addr()}
				n.viaTunnel = tc.viaTunnel
				if tc.tunnel || tc.one && i == 1 {
					n.outbound = netip.AddrFrom4([4]byte{198, 18, byte(i), 1})
				}
				if tc.f3 && i == 1 {
					// A private point-to-point address is an overlay in f3. Its
					// presence in Overlay proves the old client used a wildcard.
					n.outbound = netip.MustParseAddr("10.91.0.1")
				}
				if tc.native {
					// The public interface itself owns the observed endpoint.
					n.local = netip.PrefixFrom(n.external, 32)
					n.outbound = n.external
				}
				if tc.noList {
					n.local = netip.Prefix{}
					n.outbound = n.external
				}
				opts := holepunch.Options{Env: holepunch.Env{Net: n, Logger: logger}, Mode: protocol.ModeBackground}
				opts.TransportMode, opts.TransportData = p2pTransportMode, p2pLocalPin()
				if tc.wrongPin {
					opts.TransportData = make([]byte, len(opts.TransportData))
				}
				if tc.pinned {
					opts.Sockets.LocalAddrs = []netip.Addr{n.outbound}
				}
				a, b := net.Pipe()
				server[i] = holepunch.StreamSignal(a)
				sig := holepunch.StreamSignal(b)
				if tc.f3 || tc.old {
					sig = legacyReport{sig, tc.old}
				}
				wg.Go(func() {
					s, err := holepunch.Punch(ctx, sig, opts)
					errs[i] = err
					if err == nil {
						got[i] = s.Result().Path.Kind
						paths[i], errs[i] = p2pQUIC(ctx, s, p2pQUICConfig(), "h3", i == 1)
						if errs[i] != nil {
							_ = s.Close()
						}
					}
				})
			}
			pair, err := h.Open(ctx, coord.Peer{ID: []byte("a"), Signal: server[0]}, []byte("b"), coord.PairOptions{Mode: protocol.ModeBackground})
			if tc.denied {
				cancel()
				_ = server[1].Close()
				wg.Wait()
				_ = h.Close()
				if err == nil || lab.lanWrites != 0 || strings.Contains(logs.String(), "lan_candidates") {
					t.Fatal("unauthorized pair planned")
				}
				return
			}
			if err != nil {
				cancel()
				_ = server[1].Close()
				wg.Wait()
				t.Fatal(err)
			}
			_, err = pair.Join(server[1], coord.JoinOptions{})
			wg.Wait()
			_ = h.Close()
			for i, path := range paths {
				if path != nil {
					path.Close()
				}
				if (path != nil) != (tc.want != "" && !tc.wrongPin) {
					t.Errorf("peer %d pinned QUIC: %v", i, errs[i])
				}
			}
			if got != [2]protocol.PathKind{tc.want, tc.want} || (tc.want == "" && err == nil) || (tc.want != "" && err != nil) {
				t.Errorf("paths %v, coordinator %v, clients %v", got, err, errs)
			}
			lab.Lock()
			lanWrites, unexpected := lab.lanWrites, lab.unexpected
			lab.Unlock()
			if unexpected != 0 || (tc.want == protocol.PathLAN || tc.corrupt) != (lanWrites > 0) {
				t.Errorf("LAN writes %d, unexpected %d", lanWrites, unexpected)
			}
			if tc.corrupt && lanWrites > 2*protocol.LANRepeats {
				t.Errorf("exceeded LAN probe budget: %d", lanWrites)
			}
			for _, raw := range []string{"10.22.", "172.20.", "192.0.2.", "198.18."} {
				if strings.Contains(logs.String(), raw) {
					t.Errorf("diagnostics contain raw endpoint %q", raw)
				}
			}
			if tc.want == protocol.PathLAN {
				for _, key := range []string{"udp4_lan_match=mutual_prefix", "initiator_lan_advertised=1", "responder_lan_planned=1", "LAN probe", "authenticated contact", "kind=lan"} {
					if !strings.Contains(logs.String(), key) {
						t.Errorf("missing diagnostic %s", key)
					}
				}
			}
			if t.Failed() {
				for _, line := range strings.Split(logs.String(), "\n") {
					if strings.Contains(line, "lan_candidates") || strings.Contains(line, "local_prefixes") {
						t.Log(line)
					}
				}
			}
		})
	}
}
