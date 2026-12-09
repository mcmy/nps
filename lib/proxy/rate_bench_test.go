package proxy

import (
	"bufio"
	"crypto/tls"
	"fmt"
	"io"
	"net"
	"net/http"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/djylb/nps/lib/acl"
	"github.com/djylb/nps/lib/conn"
	"github.com/djylb/nps/lib/model"
	"github.com/djylb/nps/lib/rate"
)

// benchmarkLink uses an actual loopback target and the production forwarding
// listeners. Carrier-specific measurements should also run with real NPCs.
type benchmarkLink struct{}

func (benchmarkLink) IsServer() bool                { return true }
func (benchmarkLink) LinkCert() *tls.Certificate    { return &tls.Certificate{} }
func (benchmarkLink) GlobalSource() *acl.Source     { return nil }
func (benchmarkLink) CliProcess(*conn.Conn, string) {}
func (b benchmarkLink) Session(int) conn.ClientSession {
	return b
}
func (benchmarkLink) OpenLink(l *conn.Link, _ int) (net.Conn, error) {
	return net.DialTimeout(l.ConnType, l.Host, time.Second)
}

func BenchmarkForwardRate(b *testing.B) {
	for _, mode := range []string{"tcp", "udp", "http", "connect"} {
		for _, limit := range []int{0, 32768} {
			b.Run(mode+"/"+strconv.Itoa(limit), func(b *testing.B) {
				b.Run("bulk", func(b *testing.B) { benchForwardRate(b, mode, limit, false) })
				if mode != "udp" {
					b.Run("interactive", func(b *testing.B) { benchForwardRate(b, mode, limit, true) })
				}
			})
		}
	}
}

func benchForwardRate(b *testing.B, mode string, limit int, interactive bool) {
	kind := mode
	if mode != "udp" {
		kind = "tcp"
	}
	backendAddr := startRateBenchTarget(b, mode, kind)
	task := &model.Tunnel{
		Mode: mode, ServerIp: "127.0.0.1", Flow: &model.Flow{},
		Client: &model.Client{Id: -1, Rate: rate.NewRate(0), Cnf: &model.Config{}, Flow: &model.Flow{}},
		Target: &model.Target{TargetStr: backendAddr, LocalProxy: true},
	}
	task.SetRateLimits(limit, limit)
	var s PreparedBinder
	switch mode {
	case "udp":
		s = NewUdpModeServer(benchmarkLink{}, task, true)
	case "http", "connect":
		task.Mode, task.HttpProxy = "mixProxy", true
		s = NewTunnelModeServer(ProcessMix, benchmarkLink{}, task, true)
	default:
		s = NewTunnelModeServer(ProcessTunnel, benchmarkLink{}, task, true)
	}
	if err := s.Bind(); err != nil {
		b.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- s.Start() }()
	b.Cleanup(func() {
		_ = s.Close()
		if err := <-done; err != nil {
			b.Error(err)
		}
	})
	tcp, udp := s.ListenAddrs()
	addr := tcp
	if mode == "udp" {
		addr = udp
	}
	dial := func() (net.Conn, *bufio.Reader) {
		c, err := net.DialTimeout(kind, addr.String(), 2*time.Second)
		if err != nil {
			b.Fatal(err)
		}
		b.Cleanup(func() { _ = c.Close() })
		r := bufio.NewReader(c)
		if mode == "connect" {
			_, err = fmt.Fprintf(c, "CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", backendAddr, backendAddr)
			if err != nil {
				b.Fatal(err)
			}
			readBenchHTTP(b, r, http.MethodConnect, io.Discard)
		}
		return c, r
	}
	data := make([]byte, 16<<10)
	if mode == "udp" {
		data = data[:1200]
	}
	c, reader := dial()
	var bulk sync.WaitGroup
	if interactive {
		background, input := dial()
		bulk.Go(func() {
			buf := make([]byte, len(data))
			request := fmt.Sprintf("POST http://%s/bench HTTP/1.1\r\nHost: %s\r\nContent-Length: %d\r\n\r\n", backendAddr, backendAddr, len(data))
			for {
				if mode == "http" {
					if _, err := io.WriteString(background, request); err != nil {
						return
					}
				}
				if _, err := background.Write(buf); err != nil {
					return
				}
				if mode == "http" {
					resp, err := http.ReadResponse(input, &http.Request{Method: http.MethodPost})
					if err != nil {
						return
					}
					_, err = io.Copy(io.Discard, resp.Body)
					_ = resp.Body.Close()
					if err != nil {
						return
					}
				} else if _, err := io.ReadFull(input, buf); err != nil {
					return
				}
			}
		})
		b.Cleanup(func() { _ = background.Close(); bulk.Wait() })
		data = data[:64]
	}
	out := make([]byte, len(data))
	if mode == "udp" {
		out = out[:1200]
	}
	request := []byte(fmt.Sprintf("POST http://%s/bench HTTP/1.1\r\nHost: %s\r\nContent-Length: %d\r\n\r\n", backendAddr, backendAddr, len(data)))
	b.ReportAllocs()
	b.SetBytes(int64(len(data)) * 2)
	var samples [4096]int64
	count := 0
	for b.Loop() {
		start := time.Now()
		_ = c.SetDeadline(start.Add(2 * time.Second))
		if mode == "http" {
			if _, err := c.Write(request); err != nil {
				b.Fatal(err)
			}
		}
		if _, err := c.Write(data); err != nil {
			b.Fatal(err)
		}
		switch mode {
		case "http":
			readBenchHTTP(b, reader, http.MethodPost, io.Discard)
		case "udp":
			if n, err := c.Read(out); err != nil || n != len(data) {
				// A live packet admission limit may drop a datagram. A
				// paced offered rate avoids loss in this RTT workload.
				b.Fatalf("udp replies %d bytes, err %v", n, err)
			}
		default:
			if _, err := io.ReadFull(reader, out); err != nil {
				b.Fatal(err)
			}
		}
		samples[count%len(samples)] = time.Since(start).Nanoseconds()
		count++
		if mode == "udp" && limit > 0 {
			time.Sleep(time.Duration(len(data)*2) * time.Second / time.Duration(limit*1024))
		}
	}
	times := samples[:min(count, len(samples))]
	if len(times) > 0 {
		slices.Sort(times)
		for _, p := range []int{50, 95, 99} {
			b.ReportMetric(float64(times[(len(times)-1)*p/100])/1000, fmt.Sprintf("p%d-us", p))
		}
	}
	runtime.KeepAlive(c)
}

func readBenchHTTP(b *testing.B, r *bufio.Reader, method string, dst io.Writer) {
	b.Helper()
	resp, err := http.ReadResponse(r, &http.Request{Method: method})
	if err != nil {
		b.Fatal(err)
	}
	if resp.StatusCode != http.StatusOK {
		b.Fatalf("backend returned %v", resp.Status)
	}
	if method != http.MethodConnect {
		_, err = io.Copy(dst, resp.Body)
		_ = resp.Body.Close()
		if err != nil {
			b.Fatal(err)
		}
	}
}

func startRateBenchTarget(b *testing.B, mode, kind string) string {
	b.Helper()
	if kind == "udp" {
		s, err := net.ListenPacket("udp4", "127.0.0.1:0")
		if err != nil {
			b.Fatal(err)
		}
		done := make(chan struct{})
		go func() {
			defer close(done)
			var p [4096]byte
			for {
				n, addr, err := s.ReadFrom(p[:])
				if err != nil {
					return
				}
				_, _ = s.WriteTo(p[:n], addr)
			}
		}()
		b.Cleanup(func() { _ = s.Close(); <-done })
		return s.LocalAddr().String()
	}
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		b.Fatal(err)
	}
	done := make(chan struct{})
	if mode == "http" {
		s := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.Copy(io.Discard, r.Body)
			w.Header().Set("Content-Length", strconv.FormatInt(r.ContentLength, 10))
			_, _ = io.WriteString(w, strings.Repeat("x", int(r.ContentLength)))
		})}
		go func() { defer close(done); _ = s.Serve(l) }()
		b.Cleanup(func() { _ = s.Close(); <-done })
	} else {
		go func() {
			defer close(done)
			for {
				c, err := l.Accept()
				if err != nil {
					return
				}
				go func() { defer c.Close(); _, _ = io.Copy(c, c) }()
			}
		}()
		b.Cleanup(func() { _ = l.Close(); <-done })
	}
	return l.Addr().String()
}
