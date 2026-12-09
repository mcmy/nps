package server

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/djylb/nps/lib/auth"
	"github.com/djylb/nps/lib/file"
	"github.com/djylb/nps/lib/model"
	"github.com/djylb/nps/server/ports"
)

func TestTunnelRateOnlyEditKeepsListener(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "conf"), 0o755); err != nil {
		t.Fatal(err)
	}
	db := file.New(dir)
	client := model.NewClient("rate edit", false, false)
	if err := db.NewClient(client); err != nil {
		t.Fatal(err)
	}
	s := New(db, Config{CoreEntry: stubEntry{}, DisconnectTimeout: 30})
	t.Cleanup(func() { _ = s.Close() })
	task := &model.Tunnel{Id: db.NextTunnelID(), Client: client, Mode: "tcp", ServerIp: "127.0.0.1", Status: true,
		Target: &model.Target{TargetStr: "127.0.0.1:1"}}
	task.Port = s.GenerateTunnelPort(task)
	if err := db.NewTask(task); err != nil {
		t.Fatal(err)
	}
	if err := s.AddTunnel(task); err != nil {
		t.Fatal(err)
	}
	listener, _ := s.tasks.Load(task.Id)
	edited := task.Clone()
	// Ordinary tunnel forms omit target_type. The store defaults it to all.
	edited.TargetType = ""
	edited.SetRateLimits(64, 128)
	if err := s.ReplaceTunnel(task, edited, func() error { return db.UpdateTask(edited) }); err != nil {
		t.Fatal(err)
	}
	got, _ := s.tasks.Load(task.Id)
	if got != listener {
		t.Fatal("changing only the rates restarted the listener")
	}
	stored, _ := db.GetTask(task.Id)
	disk := savedTunnel(t, db, task.Id)
	if stored != task || task.UploadLimit != 64 || task.DownloadLimit != 128 || disk.UploadLimit != 64 || disk.DownloadLimit != 128 {
		t.Fatalf("rate edit did not update the live task and the saved rates")
	}
}

func TestEditTunnelListenerTransaction(t *testing.T) {
	for _, test := range []struct {
		name        string
		mode        string
		proposedIP  string
		stopped     bool
		blockTCP    string
		blockUDP    bool
		denyPort    bool
		duplicate   bool
		wantSuccess bool
	}{
		{name: "owned TCP and free UDP", mode: "socks5", wantSuccess: true},
		{name: "new UDP is occupied", mode: "socks5", blockUDP: true},
		{name: "stopped TCP is occupied", mode: "httpProxy", stopped: true, blockTCP: "127.0.0.1"},
		{name: "stopped TCP is free", mode: "httpProxy", stopped: true, wantSuccess: true},
		{name: "changed address is invalid", mode: "httpProxy", proposedIP: "192.0.2.12"},
		{name: "changed address is occupied", mode: "httpProxy", proposedIP: "::1", blockTCP: "::1"},
		{name: "changed address binds on the same port", mode: "httpProxy", proposedIP: "0.0.0.0", wantSuccess: true},
		{name: "changed protocol checks its address", mode: "udp", proposedIP: "192.0.2.12"},
		{name: "running port is no longer allowed", mode: "httpProxy", denyPort: true},
		{name: "store rejects edit after rebinding", mode: "httpProxy", duplicate: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			dir := t.TempDir()
			if err := os.MkdirAll(filepath.Join(dir, "conf"), 0o755); err != nil {
				t.Fatal(err)
			}
			db := file.New(dir)
			client := model.NewClient("edit-test", false, false)
			if err := db.NewClient(client); err != nil {
				t.Fatal(err)
			}
			s := New(db, Config{CoreEntry: stubEntry{}, DisconnectTimeout: 30})
			t.Cleanup(func() { _ = s.Close() })
			original := &model.Tunnel{Id: db.NextTunnelID(), Client: client, Status: true,
				Mode: "httpProxy", ServerIp: "127.0.0.1", Remark: "original",
				UserAuth: &model.MultiAccount{Content: "editor=password", AccountMap: auth.DealMultiUser("editor=password")},
				Target:   new(model.Target), Flow: &model.Flow{FlowLimit: 12},
			}
			original.Port = s.GenerateTunnelPort(original)
			if err := db.NewTask(original); err != nil {
				t.Fatal(err)
			}
			original.Flow.Add(321, 456)
			if err := db.UpdateTask(original); err != nil {
				t.Fatal(err)
			}
			if err := s.AddTunnel(original); err != nil {
				t.Fatal(err)
			}
			address := net.JoinHostPort("127.0.0.1", strconv.Itoa(original.Port))
			assertHTTPProxy(t, address)
			if test.stopped {
				if err := s.StopTunnel(original.Id); err != nil {
					t.Fatal(err)
				}
			}
			if test.blockTCP != "" {
				listener, err := net.Listen("tcp", net.JoinHostPort(test.blockTCP, strconv.Itoa(original.Port)))
				if err != nil {
					if test.blockTCP == "::1" {
						t.Skipf("independent IPv6 loopback listener unavailable: %v", err)
					}
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = listener.Close() })
			}
			if test.blockUDP {
				listener, err := net.ListenPacket("udp4", address)
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = listener.Close() })
			}
			if test.denyPort {
				s.ports = ports.ParseAllowed(strconv.Itoa(freeTunnelPort(t)))
			}
			password := ""
			if test.duplicate {
				password = "already-owned"
				if err := db.NewTask(&model.Tunnel{Id: db.NextTunnelID(), Client: client, Mode: "secret", Password: password}); err != nil {
					t.Fatal(err)
				}
			}
			ip := test.proposedIP
			if ip == "" {
				ip = "127.0.0.1"
			}
			proposed := original.Clone()
			proposed.Mode, proposed.ServerIp, proposed.Remark, proposed.Password = test.mode, ip, "proposed", password
			proposed.Status, proposed.UserAuth = true, nil
			proposed.Flow.SetFlowLimit(0)
			err := s.ReplaceTunnel(original, proposed, func() error { return db.UpdateTaskWithTrafficReset(proposed, true) })
			if (err == nil) != test.wantSuccess {
				t.Fatalf("edit error = %v, want success %t", err, test.wantSuccess)
			}
			if test.blockTCP != "" || test.blockUDP || test.denyPort {
				if !errors.Is(err, errTunnelPort) {
					t.Fatalf("wanted port unavailable, got %v", err)
				}
			}
			current, err := db.GetTask(original.Id)
			if err != nil {
				t.Fatal(err)
			}
			persisted := savedTunnel(t, db, original.Id)
			wantIP, wantRemark, wantStatus, wantSOCKS, wantLimit := "127.0.0.1", "original", !test.stopped, false, int64(12)
			if test.wantSuccess {
				wantIP, wantRemark, wantStatus, wantSOCKS, wantLimit = ip, "proposed", true, test.mode == "socks5", 0
			}
			for key, record := range map[string]*model.Tunnel{"memory": current, "disk": persisted} {
				if record.Port != original.Port || record.Mode != "mixProxy" || record.ServerIp != wantIP ||
					record.Remark != wantRemark || record.Status != wantStatus || record.Socks5Proxy != wantSOCKS ||
					record.HttpProxy == wantSOCKS || record.Flow.Values().FlowLimit != wantLimit {
					t.Errorf("%s: got port %d, mode %s, addr %s, remark %s, running %t, SOCKS5 %t, HTTP %t, flow limit %d",
						key, record.Port, record.Mode, record.ServerIp, record.Remark, record.Status, record.Socks5Proxy,
						record.HttpProxy, record.Flow.Values().FlowLimit)
				}
				flow := record.Flow.Values()
				wantIn, wantOut := int64(321), int64(456)
				if test.wantSuccess {
					wantIn, wantOut = 0, 0
				}
				if flow.InletFlow != wantIn || flow.ExportFlow != wantOut {
					t.Errorf("%s: got flow %d/%d, want %d/%d", key, flow.InletFlow, flow.ExportFlow, wantIn, wantOut)
				}
			}
			if s.TunnelRunning(original.Id) != wantStatus {
				t.Fatal("runtime status differs from stored state")
			}
			if wantSOCKS {
				c := dialTunnelFixture(t, address)
				defer c.Close()
				if _, err := c.Write([]byte{5, 1, 0}); err != nil {
					t.Fatal(err)
				}
				var reply [2]byte
				if _, err := io.ReadFull(c, reply[:]); err != nil || reply != [2]byte{5, 0} {
					t.Fatalf("SOCKS5 listener replied %v, %v", reply, err)
				}
				if socket, err := net.ListenPacket("udp4", address); err == nil {
					_ = socket.Close()
					t.Fatal("SOCKS5 did not bind UDP")
				}
			} else if !test.wantSuccess && wantStatus {
				assertHTTPProxy(t, address)
			} else if wantStatus && !listening(original.Port) {
				t.Fatal("edited HTTP listener did not start")
			}
		})
	}
}

func dialTunnelFixture(t *testing.T, address string) net.Conn {
	t.Helper()
	c, err := net.DialTimeout("tcp", address, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if err := c.SetDeadline(time.Now().Add(time.Second)); err != nil {
		_ = c.Close()
		t.Fatal(err)
	}
	return c
}

func assertHTTPProxy(t *testing.T, address string) {
	t.Helper()
	c := dialTunnelFixture(t, address)
	defer c.Close()
	if _, err := fmt.Fprint(c, "CONNECT 127.0.0.1:80 HTTP/1.1\r\nHost: 127.0.0.1:80\r\n\r\n"); err != nil {
		t.Fatal(err)
	}
	line, err := bufio.NewReader(c).ReadString('\n')
	if err != nil || !strings.Contains(line, " 407 ") {
		t.Fatalf("original HTTP proxy replied %q, %v", line, err)
	}
}

func savedTunnel(t *testing.T, db *file.DbUtils, id int) *model.Tunnel {
	t.Helper()
	body, err := os.ReadFile(db.JsonDb.TaskFilePath)
	if err != nil {
		t.Fatal(err)
	}
	var tasks []*model.Tunnel
	if err := json.Unmarshal(body, &tasks); err != nil {
		t.Fatal(err)
	}
	for _, task := range tasks {
		if task.Id == id {
			return task
		}
	}
	t.Fatalf("tunnel %d absent from store", id)
	return nil
}
