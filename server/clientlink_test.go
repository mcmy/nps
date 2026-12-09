package server

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/djylb/netx"
	"github.com/djylb/nps/bridge"
	"github.com/djylb/nps/internal/coreproto/connect"
	"github.com/djylb/nps/internal/coreproto/coreapi"
	"github.com/djylb/nps/internal/coreproto/session"
	"github.com/djylb/nps/lib/config"
	"github.com/djylb/nps/lib/crypt"
	"github.com/djylb/nps/lib/file"
	"github.com/djylb/nps/lib/model"
	"github.com/djylb/nps/lib/rate"
	"github.com/djylb/nps/server/connection"
	"github.com/quic-go/quic-go"
)

func TestManagedClientLink(t *testing.T) {
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "conf"), 0o755); err != nil {
		t.Fatal(err)
	}
	db := file.New(root)
	a, b := model.NewClient("managed-test-a", false, false), model.NewClient("managed-test-b", false, false)
	other := model.NewClient("managed-test-other", false, false)
	for _, c := range []*model.Client{a, b, other} {
		if err := db.NewClient(c); err != nil {
			t.Fatal(err)
		}
	}
	old := connection.Network()
	t.Cleanup(func() { connection.Configure(old) })
	cfg := old
	cfg.BridgeTCPIP, cfg.BridgeTCPPort = "127.0.0.1", freePort(t)
	cfg.WebPort, cfg.HTTPProxyPort, cfg.HTTPSProxyPort, cfg.HTTP3ProxyPort = 0, 0, 0, 0
	connection.Configure(cfg)
	identity, err := crypt.NewIdentity(tls.Certificate{})
	if err != nil {
		t.Fatal(err)
	}
	punch := &managedTestPunch{tls: identity.TLSCert()}
	var producerOnly atomic.Bool
	s := New(db, Config{CoreEntry: managedTestEntry{Entry: realEntry(t, db), punch: punch, producerOnly: &producerOnly}, Identity: identity, Transports: bridge.Transports{TCP: true}})
	t.Cleanup(func() { _ = s.Close() })
	if err := s.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	s.bridge.StopP2P()
	echoPort := managedEcho(t)
	next := &model.Tunnel{Id: db.NextTunnelID(), Mode: model.ModeClientLink, Client: a, LinkClientID: b.Id,
		ServerIp: "127.0.0.1", Port: freePort(t), LinkTargetPort: echoPort, LinkProtocol: "all", LinkMode: "relay", Status: true}
	if err := db.NewTask(next); err != nil {
		t.Fatal(err)
	}
	if err := s.AddTunnel(next); err != nil || s.TunnelRunning(next.Id) {
		t.Fatalf("offline save: ready=%t err=%v", s.TunnelRunning(next.Id), err)
	}
	var leaseAccess atomic.Pointer[[]byte]
	var leaseVisitor atomic.Pointer[coreapi.Visitor]
	dial := func(c *model.Client, managed bool) coreapi.ClientSession {
		t.Helper()
		addr := net.JoinHostPort(cfg.BridgeTCPIP, strconv.Itoa(cfg.BridgeTCPPort))
		dc, err := connect.DialConfig(&config.CommonConfig{VKey: c.VerifyKey}, "tcp://"+addr)
		if err != nil {
			t.Fatal(err)
		}
		if !managed {
			dc.ManagedListen = nil
		} else if c == a {
			prepare := dc.ManagedListen
			dc.ManagedListen = func(ctx context.Context, cfg coreapi.ManagedListen, v coreapi.Visitor) (coreapi.ManagedBinding, error) {
				leaseAccess.Store(&cfg.Access)
				leaseVisitor.Store(&v)
				return prepare(ctx, cfg, v)
			}
		}
		dc.Puncher = punch
		dc.UsageInterval = 50 * time.Millisecond
		cs, err := session.NewDialer(dc).Dial(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = cs.Close(); <-cs.Done() })
		return cs
	}
	aSession := dial(a, true)
	oldB := dial(b, false)
	waitManaged(t, func() bool { return s.ClientConnected(b.Id) })
	if err := s.ReplaceTunnel(next, next.Clone(), nil); err == nil {
		t.Fatal("an old NPC accepted a managed listener")
	}
	_ = oldB.Close()
	<-oldB.Done()
	bSession := dial(b, true)
	waitManaged(t, func() bool { return s.TunnelRunning(next.Id) })
	addr := net.JoinHostPort(next.ServerIp, strconv.Itoa(next.Port))
	globalBeforeIn, globalBeforeOut := rate.GlobalTraffic()
	sourceBefore, targetBefore := a.Flow.Values(), b.Flow.Values()
	managedRoundTrip(t, "tcp", addr)
	managedRoundTrip(t, "udp", addr)
	waitManaged(t, func() bool {
		up, down := rate.GlobalTraffic()
		up, down = up-globalBeforeIn, down-globalBeforeOut
		source, target, task := a.Flow.Values(), b.Flow.Values(), next.Flow.Values()
		return up > 0 && down > 0 && task.InletFlow == up && task.ExportFlow == down &&
			source.InletFlow-sourceBefore.InletFlow == up && source.ExportFlow-sourceBefore.ExportFlow == down &&
			target.InletFlow-targetBefore.InletFlow == down && target.ExportFlow-targetBefore.ExportFlow == up
	})

	t.Run("live relay rate hierarchy", func(t *testing.T) {
		c := managedRoundTrip(t, "tcp", addr)
		defer c.Close()
		shared := next.ClientLinkRate()
		listener, _ := s.tasks.Load(next.Id)
		changeTaskRate := func(limit int) {
			t.Helper()
			probe := next.Clone()
			probe.SetClientLinkRate(limit)
			if err := s.ReplaceTunnel(next, probe, func() error { return db.UpdateTask(probe) }); err != nil {
				t.Fatal(err)
			}
			if current, err := db.GetTask(next.Id); err != nil || current != next || current.ClientLinkRate() != shared {
				t.Fatalf("rate-only edit replaced the task or its bucket: %v", err)
			}
			if current, _ := s.tasks.Load(next.Id); current != listener || !s.TunnelRunning(next.Id) {
				t.Fatal("rate-only edit replaced the remote listener")
			}
		}

		for _, step := range []struct {
			name   string
			change func(int)
		}{
			{"task", changeTaskRate},
			{"source client", func(limit int) { a.Rate.ResetLimit(int64(limit) * 1024) }},
			{"target client", func(limit int) { b.Rate.ResetLimit(int64(limit) * 1024) }},
		} {
			t.Run(step.name, func(t *testing.T) {
				change := func(limit int) {
					t.Helper()
					step.change(limit)
					if err := db.PersistClients(); err != nil {
						t.Fatal(err)
					}
				}
				defer change(0)
				change(1)
				payload := bytes.Repeat([]byte{0xc7}, 16<<10)
				got := make([]byte, len(payload))
				_ = c.SetDeadline(time.Now().Add(5 * time.Second))
				if _, err := c.Write(payload); err != nil {
					t.Fatal(err)
				}
				_ = c.SetReadDeadline(time.Now().Add(120 * time.Millisecond))
				n, err := io.ReadFull(c, got)
				if !errors.Is(err, os.ErrDeadlineExceeded) {
					t.Fatalf("live cap did not delay the existing relay: received %d bytes, err=%v", n, err)
				}
				change(0)
				_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
				if _, err := io.ReadFull(c, got[n:]); err != nil || !bytes.Equal(got, payload) {
					t.Fatalf("cleared cap did not resume the existing relay: %v", err)
				}
			})
		}
	})

	t.Run("sparse relay shares busy client rates and recovers", func(t *testing.T) {
		const sourceKiB, targetKiB, taskKiB = 384, 576, 384
		original := next.Clone()
		slow := next.Clone()
		slow.SetClientLinkRate(taskKiB)
		if err := s.ReplaceTunnel(next, slow, func() error { return db.UpdateTask(slow) }); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			a.Rate.ResetLimit(0)
			b.Rate.ResetLimit(0)
			if err := s.ReplaceTunnel(next, original, func() error { return db.UpdateTask(original) }); err != nil {
				t.Error(err)
			}
		})
		a.Rate.ResetLimit(sourceKiB << 10)
		b.Rate.ResetLimit(targetKiB << 10)
		if err := db.PersistClients(); err != nil {
			t.Fatal(err)
		}
		udp := managedRoundTrip(t, "udp", addr)
		defer udp.Close()

		var busy []net.Conn
		var forwarders sync.WaitGroup
		defer forwarders.Wait()
		defer func() {
			for _, c := range busy {
				_ = c.Close()
			}
		}()
		var tasks []*model.Tunnel
		for _, client := range []*model.Client{a, b} {
			task := &model.Tunnel{Id: db.NextTunnelID(), Mode: "tcp", Client: client, ServerIp: "127.0.0.1",
				Port: freePort(t), Status: true, Target: &model.Target{TargetStr: net.JoinHostPort("127.0.0.1", strconv.Itoa(echoPort))}}
			if err := db.NewTask(task); err != nil {
				t.Fatal(err)
			}
			if err := s.AddTunnel(task); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = s.DeleteTunnel(task.Id) })
			tasks = append(tasks, task)
		}
		for _, task := range tasks {
			endpoint := net.JoinHostPort("127.0.0.1", strconv.Itoa(task.Port))
			busy = append(busy, managedRoundTrip(t, "tcp", endpoint))
		}
		busy = append(busy, managedRoundTrip(t, "tcp", addr))
		for _, c := range busy {
			_ = c.SetDeadline(time.Time{})
			forwarders.Go(func() { _, _ = io.Copy(io.Discard, c) })
			forwarders.Go(func() {
				payload := make([]byte, 16<<10)
				for {
					if _, err := c.Write(payload); err != nil {
						return
					}
				}
			})
		}

		var seen [12]int
		probeEvery := 25 * time.Millisecond
		var lastRTT time.Duration
		globalBeforeIn, globalBeforeOut := rate.GlobalTraffic()
		start := time.Now()
		for time.Since(start) < time.Duration(len(seen))*time.Second {
			sent := time.Now()
			out := []byte(strconv.FormatInt(sent.UnixNano(), 10))
			_ = udp.SetDeadline(sent.Add(probeEvery))
			if _, err := udp.Write(out); err != nil {
				t.Fatal(err)
			}
			var buf [64]byte
			for {
				n, err := udp.Read(buf[:])
				if errors.Is(err, os.ErrDeadlineExceeded) {
					break
				}
				if err != nil {
					t.Fatal(err)
				}
				stamp, err := strconv.ParseInt(string(buf[:n]), 10, 64)
				if err != nil {
					t.Fatalf("invalid probe reply %q: %v", buf[:n], err)
				}
				lastRTT = time.Since(time.Unix(0, stamp))
				if window := int(time.Since(start) / time.Second); window < len(seen) && lastRTT < 2*time.Second {
					seen[window]++
				}
			}
		}
		// The two-second initial burst can fill the two relay legs at
		// different times. Allow both to drain before checking recurring
		// service across the following eight seconds.
		for i := 4; i < len(seen); i += 2 {
			if seen[i]+seen[i+1] == 0 {
				t.Errorf("sparse UDP made no progress at seconds %d–%d under load: %v", i, i+2, seen)
			}
		}
		globalAfterIn, globalAfterOut := rate.GlobalTraffic()
		t.Logf("UDP replies per second %v, last RTT %s, global bytes while busy %d", seen, lastRTT,
			globalAfterIn-globalBeforeIn+globalAfterOut-globalBeforeOut)
		stopped := time.Now()
		for _, c := range busy {
			_ = c.Close()
		}
		forwarders.Wait()
		for _, protocol := range []string{"tcp", "udp"} {
			c := managedRoundTrip(t, protocol, addr)
			_ = c.Close()
		}
		if recovery := time.Since(stopped); recovery > 3*time.Second {
			t.Errorf("two sparse probes took %s after competition stopped", recovery)
		}
	})

	t.Run("lease proof belongs to A", func(t *testing.T) {
		address := net.JoinHostPort(cfg.BridgeTCPIP, strconv.Itoa(cfg.BridgeTCPPort))
		dc, err := connect.DialConfig(&config.CommonConfig{VKey: other.VerifyKey}, "tcp://"+address)
		if err != nil {
			t.Fatal(err)
		}
		outer := session.NewOuterSessions(session.NewDialer(dc))
		defer outer.Close()
		access := leaseAccess.Load()
		if access == nil {
			t.Fatal("listener did not receive its lease")
		}
		visitor := outer.Visitor(*access, "relay", 0, false)
		defer visitor.Close()
		_, err = visitor.OpenLink(t.Context(), coreapi.LinkRequest{Network: "tcp", ProviderTarget: true, WantReply: true})
		if !coreapi.IsNotAllowed(err) {
			t.Fatalf("unrelated NPC got lease access: %v", err)
		}
	})

	t.Run("target is fixed by the rule", func(t *testing.T) {
		v := leaseVisitor.Load()
		if v == nil {
			t.Fatal("listener did not receive its visitor")
		}
		c, err := (*v).OpenLink(t.Context(), coreapi.LinkRequest{
			Network: "tcp", Target: "127.0.0.1:" + strconv.Itoa(next.Port), WantReply: true,
		})
		if err == nil {
			_ = c.Close()
			t.Fatal("managed link opened a TCP destination outside its rule")
		}
		if !coreapi.IsNotAllowed(err) {
			t.Fatalf("unexpected target refusal: %v", err)
		}
	})

	t.Run("both NPCs pace relay writes", func(t *testing.T) {
		producerOnly.Store(true)
		defer producerOnly.Store(false)
		for _, step := range []struct {
			name         string
			upload, down int
		}{{"source", 8, 0}, {"target", 0, 8}} {
			t.Run(step.name, func(t *testing.T) {
				task := next.Clone()
				task.Id, task.Port = db.NextTunnelID(), freePort(t)
				task.SetRateLimits(step.upload, step.down)
				if err := db.NewTask(task); err != nil {
					t.Fatal(err)
				}
				if err := s.AddTunnel(task); err != nil {
					t.Fatal(err)
				}
				defer func() { _ = s.DeleteTunnel(task.Id) }()
				waitManaged(t, func() bool { return s.TunnelRunning(task.Id) })

				c := managedRoundTrip(t, "tcp", net.JoinHostPort(task.ServerIp, strconv.Itoa(task.Port)))
				defer c.Close()
				payload := bytes.Repeat([]byte{0xaa}, 16<<10)
				got := make([]byte, len(payload))
				_ = c.SetDeadline(time.Now().Add(3 * time.Second))
				if _, err := c.Write(payload); err != nil {
					t.Fatal(err)
				}
				_ = c.SetReadDeadline(time.Now().Add(150 * time.Millisecond))
				n, err := io.ReadFull(c, got)
				if !errors.Is(err, os.ErrDeadlineExceeded) {
					t.Fatalf("NPC budget did not delay the relay: %d bytes, %v", n, err)
				}
				cleared := task.Clone()
				cleared.SetRateLimits(0, 0)
				if err := s.ReplaceTunnel(task, cleared, func() error { return db.UpdateTask(cleared) }); err != nil {
					t.Fatal(err)
				}
				_ = c.SetReadDeadline(time.Now().Add(time.Second))
				if _, err := io.ReadFull(c, got[n:]); err != nil || !bytes.Equal(got, payload) {
					t.Fatalf("cleared NPC budget did not unblock the active relay: %v", err)
				}
			})
		}
	})

	t.Run("loop and rollback", func(t *testing.T) {
		probe := next.Clone()
		probe.LinkTargetPort = probe.Port
		if err := s.ReplaceTunnel(next, probe, nil); !errors.Is(err, model.ErrClientLinkCycle) {
			t.Fatalf("shared-loopback cycle: %v", err)
		}
		conflict, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer conflict.Close()
		probe = next.Clone()
		probe.Port = conflict.Addr().(*net.TCPAddr).Port
		if err := s.ReplaceTunnel(next, probe, nil); err == nil {
			t.Fatal("remote bind conflict accepted")
		}
		managedRoundTrip(t, "tcp", addr)
		taskFile := db.JsonDb.TaskFilePath
		backup := taskFile + ".backup"
		if err := os.Rename(taskFile, backup); err != nil {
			t.Fatal(err)
		}
		if err := os.Mkdir(taskFile, 0o755); err != nil {
			t.Fatal(err)
		}
		probe = next.Clone()
		probe.LinkMode = "auto"
		saveErr := s.ReplaceTunnel(next, probe, func() error { return db.UpdateTask(probe) })
		if err := os.Remove(taskFile); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(backup, taskFile); err != nil {
			t.Fatal(err)
		}
		if saved, err := db.GetTask(next.Id); saveErr == nil || err != nil || saved != next {
			t.Fatalf("disk write failure did not preserve old rule: save=%v get=%v", saveErr, err)
		}
		waitManaged(t, func() bool { return s.TunnelRunning(next.Id) })
		managedRoundTrip(t, "tcp", addr)
	})

	t.Run("both ends revoke", func(t *testing.T) {
		for _, endpoint := range []struct {
			client  *model.Client
			session coreapi.ClientSession
		}{{b, bSession}, {a, aSession}} {
			c := managedRoundTrip(t, "tcp", addr)
			_ = endpoint.session.Close()
			<-endpoint.session.Done()
			waitManaged(t, func() bool { return !s.TunnelRunning(next.Id) })
			if _, err := c.Read(make([]byte, 1)); err == nil || errors.Is(err, os.ErrDeadlineExceeded) {
				t.Fatalf("revoked connection still up: %v", err)
			}
			restored := dial(endpoint.client, true)
			if endpoint.client == a {
				aSession = restored
			} else {
				bSession = restored
			}
			waitManaged(t, func() bool { return s.TunnelRunning(next.Id) })
			managedRoundTrip(t, "tcp", addr)
		}
	})

	t.Run("direct cannot relay", func(t *testing.T) {
		probe := next.Clone()
		probe.LinkMode = "direct"
		if err := s.ReplaceTunnel(next, probe, func() error { return db.UpdateTask(probe) }); err != nil {
			t.Fatal(err)
		}
		waitManaged(t, func() bool { return s.TunnelRunning(next.Id) })
		c, err := net.DialTimeout("tcp", addr, time.Second)
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		_ = c.SetDeadline(time.Now().Add(5 * time.Second))
		_, _ = c.Write([]byte("must not relay"))
		if n, err := c.Read(make([]byte, 16)); n != 0 || err == nil || errors.Is(err, os.ErrDeadlineExceeded) {
			t.Fatalf("unexpected transfer with P2P off: %d %v", n, err)
		}
	})

	t.Run("direct and automatic paths", func(t *testing.T) {
		punch.enabled.Store(true)
		direct, err := db.GetTask(next.Id)
		if err != nil {
			t.Fatal(err)
		}
		before := direct.Flow.Values()
		relayIn, relayOut := rate.GlobalTraffic()
		t.Run("relay limits do not reach direct", func(t *testing.T) {
			global := rate.GlobalLimit()
			defer rate.SetGlobalLimit(global)
			rate.SetGlobalLimit(1024)
			a.Rate.ResetLimit(1024)
			b.Rate.ResetLimit(1024)
			direct.SetClientLinkRate(1)
			defer a.Rate.ResetLimit(0)
			defer b.Rate.ResetLimit(0)
			defer direct.SetClientLinkRate(0)
			c := managedRoundTrip(t, "tcp", addr)
			defer c.Close()
			payload := bytes.Repeat([]byte{0xbb}, 16<<10)
			got := make([]byte, len(payload))
			_ = c.SetDeadline(time.Now().Add(2 * time.Second))
			if _, err := c.Write(payload); err != nil {
				t.Fatal(err)
			}
			if _, err := io.ReadFull(c, got); err != nil || !bytes.Equal(got, payload) {
				t.Fatalf("direct TCP was affected by relay limits: %v", err)
			}
		})
		managedRoundTrip(t, "udp", addr)
		waitManaged(t, func() bool { return direct.Flow.Values().DirectIn > before.DirectIn })
		after := direct.Flow.Values()
		if after.Used != before.Used {
			t.Fatalf("direct traffic entered relay accounting: before=%d after=%d", before.Used, after.Used)
		}
		if in, out := rate.GlobalTraffic(); in != relayIn || out != relayOut {
			t.Fatalf("direct traffic entered global relay accounting: before=%d/%d after=%d/%d", relayIn, relayOut, in, out)
		}

		auto := direct.Clone()
		auto.LinkMode = "auto"
		auto.SetClientLinkRate(16)
		punch.enabled.Store(false)
		if err := s.ReplaceTunnel(direct, auto, func() error { return db.UpdateTask(auto) }); err != nil {
			t.Fatal(err)
		}
		waitManaged(t, func() bool { return s.TunnelRunning(next.Id) })
		before = auto.Flow.Values()
		c := managedRoundTrip(t, "tcp", addr)
		defer c.Close()
		payload := strings.Repeat("A", 96<<10)
		got := make([]byte, len(payload))
		_ = c.SetDeadline(time.Now().Add(12 * time.Second))
		written := make(chan error, 1)
		go func() { _, err := io.WriteString(c, payload); written <- err }()
		_ = c.SetReadDeadline(time.Now().Add(150 * time.Millisecond))
		n, err := io.ReadFull(c, got)
		if !errors.Is(err, os.ErrDeadlineExceeded) {
			t.Fatalf("automatic link did not start on limited relay: %d bytes, %v", n, err)
		}
		punch.enabled.Store(true)
		_ = c.SetReadDeadline(time.Now().Add(6 * time.Second))
		if _, err := io.ReadFull(c, got[n:]); err != nil || string(got) != payload {
			t.Fatalf("automatic path did not finish transfer after switching: %v", err)
		}
		if err := <-written; err != nil {
			t.Fatal(err)
		}
		waitManaged(t, func() bool {
			v := auto.Flow.Values()
			return v.Used > before.Used && v.DirectIn > before.DirectIn
		})
	})
}

// managedTestEntry exchanges fixture addresses over the existing PUNCH
// streams. The application traffic uses real loopback QUIC, independent of
// NAT discovery and the test machine's interfaces.
type managedTestEntry struct {
	coreapi.Entry
	punch        *managedTestPunch
	producerOnly *atomic.Bool
}

func (e managedTestEntry) RefreshIngress() {
	e.Entry.(interface{ RefreshIngress() }).RefreshIngress()
}

func (e managedTestEntry) Start(ctx context.Context, hooks coreapi.Hooks) error {
	resolve := hooks.ResolveLink
	hooks.ResolveLink = func(client int, r coreapi.LinkResolve) (*coreapi.LinkGrant, error) {
		g, err := resolve(client, r)
		if err == nil && g.Origin != nil && e.producerOnly.Load() {
			// Distinguish NPC producer shaping from the authoritative limiter.
			g.Limiters = nil
		}
		return g, err
	}
	hooks.Coordinate = func(ctx context.Context, p coreapi.PunchPair) {
		if e.punch.enabled.Load() {
			_, _, _ = netx.Relay(ctx, p.Visitor, p.Provider)
		} else {
			_ = p.Visitor.Close()
			_ = p.Provider.Close()
		}
	}
	return e.Entry.Start(ctx, hooks)
}

type managedTestPunch struct {
	enabled atomic.Bool
	tls     tls.Certificate
}

func (p *managedTestPunch) Punch(ctx context.Context, ctrl net.Conn, _, provider bool) (*coreapi.DirectPath, error) {
	if !p.enabled.Load() {
		return nil, errors.New("fixture direct path disabled")
	}
	const alpn = session.DirectALPN
	cfg := session.QUICConfig(nil)
	if provider {
		ln, err := quic.ListenAddr("127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{p.tls}, NextProtos: []string{alpn}}, cfg)
		if err != nil {
			return nil, err
		}
		if _, err = io.WriteString(ctrl, ln.Addr().String()+"\n"); err != nil {
			_ = ln.Close()
			return nil, err
		}
		qc, err := ln.Accept(ctx)
		if err != nil {
			_ = ln.Close()
			return nil, err
		}
		return &coreapi.DirectPath{QUIC: qc, Close: func() { _ = qc.CloseWithError(0, ""); _ = ln.Close() }}, nil
	}
	if deadline, ok := ctx.Deadline(); ok {
		_ = ctrl.SetReadDeadline(deadline)
	}
	line, err := bufio.NewReader(ctrl).ReadString('\n')
	if err != nil {
		return nil, err
	}
	pin := crypt.PinFingerprint(crypt.GetCertFingerprint(p.tls))
	tlsConfig := pin.ClientConfig(&tls.Config{NextProtos: []string{alpn}})
	qc, err := quic.DialAddr(ctx, strings.TrimSpace(line), tlsConfig, cfg)
	if err != nil {
		return nil, err
	}
	return &coreapi.DirectPath{QUIC: qc, Close: func() { _ = qc.CloseWithError(0, "") }}, nil
}

func managedEcho(t *testing.T) int {
	t.Helper()
	tcp, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = tcp.Close() })
	udp, err := net.ListenPacket("udp", tcp.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = udp.Close() })
	go func() {
		for {
			c, err := tcp.Accept()
			if err != nil {
				return
			}
			go func() { defer c.Close(); _, _ = io.Copy(c, c) }()
		}
	}()
	go func() {
		b := make([]byte, 65535)
		for {
			n, addr, err := udp.ReadFrom(b)
			if err != nil {
				return
			}
			_, _ = udp.WriteTo(b[:n], addr)
		}
	}()
	return tcp.Addr().(*net.TCPAddr).Port
}

func managedRoundTrip(t *testing.T, network, addr string) net.Conn {
	t.Helper()
	c, err := net.DialTimeout(network, addr, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	_ = c.SetDeadline(time.Now().Add(6 * time.Second))
	const sent = "client-link-payload"
	if _, err := c.Write([]byte(sent)); err != nil {
		t.Fatal(err)
	}
	got := make([]byte, len(sent))
	if _, err = io.ReadFull(c, got); err != nil || string(got) != sent {
		t.Fatalf("%s echo %q: %v", network, got, err)
	}
	return c
}

func waitManaged(t *testing.T, check func() bool) {
	t.Helper()
	end := time.Now().Add(8 * time.Second)
	for !check() {
		if time.Now().After(end) {
			t.Fatal("client link state did not converge")
		}
		time.Sleep(20 * time.Millisecond)
	}
}
