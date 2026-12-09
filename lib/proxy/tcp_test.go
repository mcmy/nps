package proxy

import (
	"bufio"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/djylb/nps/lib/model"

	"github.com/djylb/nps/lib/conn"
)

func newTestHTTPProxyServer(t *testing.T) *TunnelModeServer {
	t.Helper()
	task := &model.Tunnel{
		Mode: "httpProxy",
		Client: &model.Client{
			Id:   1,
			Cnf:  &model.Config{},
			Flow: &model.Flow{},
		},
		Flow:   &model.Flow{},
		Target: &model.Target{},
	}
	bridge := &localDialBridge{links: make(chan *conn.Link, 16)}
	return NewTunnelModeServer(ProcessMix, bridge, task, false)
}

func TestReplacedTCPListenerCannotPublishWhenRelayStartsLate(t *testing.T) {
	task := &model.Tunnel{
		Mode: "tcp", ServerIp: "127.0.0.1", Client: model.NewClient("observation-test", false, false),
		Flow: new(model.Flow), Target: new(model.Target),
	}
	bridge := &localDialBridge{}
	old := NewTunnelModeServer(ProcessTunnel, bridge, task, false)
	if err := old.Bind(); err != nil {
		t.Fatal(err)
	}
	defer old.Close()
	current := NewTunnelModeServer(ProcessTunnel, bridge, task, false)
	if err := current.Bind(); err != nil {
		t.Fatal(err)
	}
	defer current.Close()

	// This represents a handler of the old instance that was still opening
	// its backend link when the same task was rebound.
	relay := func(server *TunnelModeServer, response string) {
		t.Helper()
		inbound, visitor := net.Pipe()
		outbound, backend := net.Pipe()
		defer visitor.Close()
		defer backend.Close()
		done := make(chan struct{})
		go func() {
			defer close(done)
			link := conn.NewLink(conn.LinkTCP, "", false, false, "", true)
			server.pipeClientConn(outbound, conn.NewConn(inbound), link, task.Client,
				[]conn.Flow{task.Flow}, 0, nil, task, true, conn.LinkTCP)
		}()
		go func() { _, _ = io.WriteString(backend, response) }()
		_ = visitor.SetReadDeadline(time.Now().Add(3 * time.Second))
		got := make([]byte, len(response))
		if _, err := io.ReadFull(visitor, got); err != nil || string(got) != response {
			t.Errorf("relayed %q, err = %v, want %q", got, err, response)
		}
		_ = visitor.Close()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Fatal("relay did not finish")
		}
	}
	const httpResponse = "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"
	relay(old, httpResponse)
	if got := task.ObservedWebTransport(); got != "" {
		t.Fatalf("old listener observation = %q, want empty", got)
	}
	const tlsResponse = "\x16\x03\x03\x00\x2a\x02\x00\x00\x26\x03\x03"
	relay(current, tlsResponse)
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}
	if err := current.Bind(); err != nil {
		t.Fatal(err)
	}
	if got := task.ObservedWebTransport(); got != "tls" {
		t.Fatalf("observation after old close and repeated current bind = %q, want tls", got)
	}
	if task.IsHttp {
		t.Fatal("legacy IsHttp remained true after TLS")
	}
	if got, want := task.Flow.Values().ExportFlow, int64(len(httpResponse)+len(tlsResponse)); got != want {
		t.Fatalf("relayed bytes charged = %d, want %d", got, want)
	}
}

// TestProcessHttpServesKeepAliveAndReturnsOnClose checks the lifecycle of the
// forward proxy: it keeps the client connection open across requests,
// returns as soon as the client goes away, and closing the server closes
// the kept backend connections.
func TestProcessHttpServesKeepAliveAndReturnsOnClose(t *testing.T) {
	var mu sync.Mutex
	backendStates := map[net.Conn]http.ConnState{}
	backend := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "hello "+r.URL.Path)
	}))
	backend.Config.ConnState = func(c net.Conn, state http.ConnState) {
		mu.Lock()
		backendStates[c] = state
		mu.Unlock()
	}
	backend.Start()
	defer backend.Close()
	backendHost := strings.TrimPrefix(backend.URL, "http://")

	s := newTestHTTPProxyServer(t)
	client, server := tcpConnPair(t)
	done := make(chan error, 1)
	go func() { done <- ProcessHttp(conn.NewConn(server), s) }()

	_ = client.SetDeadline(time.Now().Add(5 * time.Second))
	br := bufio.NewReader(client)
	for _, path := range []string{"/one", "/two"} {
		req := "GET http://" + backendHost + path + " HTTP/1.1\r\nHost: " + backendHost + "\r\n\r\n"
		if _, err := io.WriteString(client, req); err != nil {
			t.Fatalf("write request %s: %v", path, err)
		}
		resp, err := http.ReadResponse(br, nil)
		if err != nil {
			t.Fatalf("read response %s: %v", path, err)
		}
		body, err := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if err != nil || resp.StatusCode != http.StatusOK || string(body) != "hello "+path {
			t.Fatalf("response %s = %d %q, %v", path, resp.StatusCode, body, err)
		}
	}
	select {
	case err := <-done:
		t.Fatalf("ProcessHttp returned while the client was still connected: %v", err)
	default:
	}

	_ = client.Close()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("ProcessHttp() error = %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("ProcessHttp did not return after the client closed")
	}

	// The target connection is kept for the client's next connection
	// until it idles out or the server closes.
	if n := s.httpProxy.IdleConns(); n != 1 {
		t.Fatalf("kept target connections = %d, want 1", n)
	}
	_ = s.httpProxy.Close()
	deadline := time.Now().Add(2 * time.Second)
	for {
		mu.Lock()
		open := 0
		for _, state := range backendStates {
			if state != http.StateClosed {
				open++
			}
		}
		total := len(backendStates)
		mu.Unlock()
		if total > 0 && open == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("backend connections still open after Close: %d of %d", open, total)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// TestProcessHttpReturnsWhenServerClosesConn covers a response that ends the
// connection: the proxy closes it and ProcessHttp returns without waiting
// for its idle timer.
func TestProcessHttpReturnsWhenServerClosesConn(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "bye")
	}))
	defer backend.Close()
	backendHost := strings.TrimPrefix(backend.URL, "http://")

	s := newTestHTTPProxyServer(t)
	client, server := tcpConnPair(t)
	done := make(chan error, 1)
	go func() { done <- ProcessHttp(conn.NewConn(server), s) }()

	_ = client.SetDeadline(time.Now().Add(5 * time.Second))
	req := "GET http://" + backendHost + "/ HTTP/1.1\r\nHost: " + backendHost + "\r\nConnection: close\r\n\r\n"
	if _, err := io.WriteString(client, req); err != nil {
		t.Fatalf("write request: %v", err)
	}
	br := bufio.NewReader(client)
	resp, err := http.ReadResponse(br, nil)
	if err != nil {
		t.Fatalf("read response: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if string(body) != "bye" {
		t.Fatalf("body = %q, want bye", body)
	}
	if _, err := br.ReadByte(); err != io.EOF {
		t.Fatalf("read after Connection: close = %v, want EOF", err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("ProcessHttp() error = %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("ProcessHttp did not return after closing the connection")
	}
}
