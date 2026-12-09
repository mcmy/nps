package server

import (
	"io"
	"net"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/djylb/nps/lib/conn"
	"github.com/djylb/nps/lib/file"
	"github.com/djylb/nps/lib/model"
)

// heldBackendRead waits after reading real response bytes, before the relay
// can run its first-response callback.
type heldBackendRead struct {
	net.Conn
	read   chan struct{}
	resume chan struct{}
}

func (c *heldBackendRead) Read(data []byte) (int, error) {
	n, err := c.Conn.Read(data)
	if n > 0 {
		close(c.read)
		<-c.resume
	}
	return n, err
}

func TestTunnelRestartRejectsLateWebObservation(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "conf"), 0o700); err != nil {
		t.Fatal(err)
	}
	db := file.New(dir)
	s := New(db, Config{CoreEntry: stubEntry{}, DisableRemoteUpdate: true})
	t.Cleanup(func() { _ = s.Close() })
	client := model.NewClient("observation-test", false, false)
	if err := db.NewClient(client); err != nil {
		t.Fatal(err)
	}
	task := &model.Tunnel{Id: db.NextTunnelID(), Client: client, Status: true, Mode: "tcp", ServerIp: "127.0.0.1",
		Target: &model.Target{TargetStr: "127.0.0.1:9"}, Flow: new(model.Flow)}
	task.Port = s.GenerateTunnelPort(task)
	if err := db.NewTask(task); err != nil {
		t.Fatal(err)
	}
	if err := s.AddTunnel(task); err != nil {
		t.Fatal(err)
	}

	visitor, outside := net.Pipe()
	backend, peer := net.Pipe()
	held := &heldBackendRead{Conn: backend, read: make(chan struct{}), resume: make(chan struct{})}
	release := sync.OnceFunc(func() { close(held.resume) })
	done := make(chan struct{})
	t.Cleanup(func() {
		release()
		_ = outside.Close()
		_ = peer.Close()
		awaitObservationTest(t, done, "old relay cleanup")
	})
	go func() {
		defer close(done)
		conn.Join(visitor, held, []conn.Flow{task.Flow}, task, "127.0.0.1:0")
	}()
	const response = "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"
	go func() { _, _ = io.WriteString(peer, response) }()
	awaitObservationTest(t, held.read, "old relay reading its response")

	// The synthetic relay is not registered with the listener's connection
	// group. Close its visitor, then restart without accepting a new connection.
	_ = outside.Close()
	if err := s.StopTunnel(task.Id); err != nil {
		t.Fatal(err)
	}
	if s.TunnelRunning(task.Id) {
		t.Fatal("listener still running after stop")
	}
	if err := s.StartTunnel(task.Id); err != nil {
		t.Fatal(err)
	}
	if !s.TunnelRunning(task.Id) {
		t.Fatal("listener did not restart")
	}
	if got := task.ObservedWebTransport(); got != "" {
		t.Fatalf("observation before resumed callback = %q, want empty", got)
	}
	release()
	awaitObservationTest(t, done, "old relay returning")
	current, err := db.GetTask(task.Id)
	if err != nil || current != task {
		t.Fatalf("restart did not reuse the same task: %v", err)
	}
	snapshot := current.Clone()
	if got := snapshot.ObservedWebTransport(); got != "" {
		t.Fatalf("old relay published %q to the new listener before its first connection", got)
	}
	if !snapshot.IsHttp {
		t.Fatal("legacy IsHttp detection did not run on the late response")
	}

	newVisitor, newOutside := net.Pipe()
	newBackend, newPeer := net.Pipe()
	defer newOutside.Close()
	defer newPeer.Close()
	next := make(chan struct{})
	go func() {
		defer close(next)
		conn.Join(newVisitor, newBackend, []conn.Flow{task.Flow}, task, "127.0.0.1:0")
	}()
	go func() { _, _ = io.WriteString(newPeer, response) }()
	_ = newOutside.SetReadDeadline(time.Now().Add(3 * time.Second))
	body := make([]byte, len(response))
	if _, err := io.ReadFull(newOutside, body); err != nil || string(body) != response {
		t.Fatalf("new relay forwarded %q, err = %v", body, err)
	}
	_ = newOutside.Close()
	awaitObservationTest(t, next, "new relay returning")
	if got := task.ObservedWebTransport(); got != "http" {
		t.Fatalf("new relay observation = %q, want http", got)
	}
	if got := task.Flow.Values().ExportFlow; got != int64(len(response)) {
		t.Fatalf("outbound bytes charged = %d, want %d", got, len(response))
	}
	if err := s.StopTunnel(task.Id); err != nil {
		t.Fatal(err)
	}
	if got := task.ObservedWebTransport(); got != "" {
		t.Fatalf("observation after stop = %q, want empty", got)
	}
}

func awaitObservationTest(t *testing.T, done <-chan struct{}, action string) {
	t.Helper()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for %s", action)
	}
}
