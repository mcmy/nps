package model

import (
	"encoding/json"
	"testing"
)

func TestLegacySymmetricEntryRate(t *testing.T) {
	const data = `{"RateLimit":64,"UploadLimit":0}`
	var tunnel Tunnel
	var host Host
	for _, test := range []struct {
		entry any
		limit *RateLimits
	}{{&tunnel, &tunnel.RateLimits}, {&host, &host.RateLimits}} {
		if err := json.Unmarshal([]byte(data), test.entry); err != nil {
			t.Fatal(err)
		}
		if test.limit.UploadLimit != 0 || test.limit.DownloadLimit != 64 {
			t.Fatalf("%T did not retain explicit unlimited upload and legacy download", test.entry)
		}
	}
}

func TestLegacyClientLinkRate(t *testing.T) {
	var task Tunnel
	const old = `{"Mode":"clientlink","Client":{"Id":1},"TargetClientId":2,"Port":18001,"ServerIp":"127.0.0.1","LinkProtocol":"all","LinkRateLimit":42}`
	if err := json.Unmarshal([]byte(old), &task); err != nil {
		t.Fatal(err)
	}
	if err := task.ValidateClientLink(); err != nil {
		t.Fatal(err)
	}
	if task.LinkClientID != 2 || task.LinkTargetPort != 18001 || task.LinkMode != "relay" ||
		task.Target.TargetStr != "127.0.0.1:18001" || task.ClientLinkRate().Limit() != 42*1024 ||
		task.UploadLimit != 0 || task.DownloadLimit != 0 {
		t.Fatalf("legacy link did not retain the combined relay rate and endpoints: %+v", task.View())
	}
}

func TestPortMappingSharesDirectionalLimitsAndFlow(t *testing.T) {
	parent := &Tunnel{
		Mode: "tcp", Ports: "8000,8002-8003",
		Target: &Target{TargetStr: "[::1]:9000,9002-9003"}, Flow: new(Flow),
	}
	parent.SetRateLimits(32, 48)
	mappings, err := parent.PortMappings()
	if err != nil || len(mappings) != 3 || mappings[2].Target != "[::1]:9003" {
		t.Fatalf("port mappings = %v, %v", mappings, err)
	}
	for _, m := range mappings {
		child := parent.PortListener(m)
		if child.Flow != parent.Flow || child.RateLimiter() != parent.RateLimiter() || child.Route().Target.TargetStr != m.Target {
			t.Fatalf("listener at %d lost target or shared controls", m.Port)
		}
	}
}

func TestRateLimitsPersistenceAndHostSharing(t *testing.T) {
	h := &Host{Id: 1}
	h.SetRateLimits(12, 34)
	a, b := NewTunnelByHost(h, 80), NewTunnelByHost(h, 443)
	if a.RateLimiter() != h.RateLimiter() || b.RateLimiter() != h.RateLimiter() {
		t.Fatal("host TCP paths have separate buckets")
	}
	data, err := json.Marshal(h)
	if err != nil {
		t.Fatal(err)
	}
	var loaded Host
	if err = json.Unmarshal(data, &loaded); err != nil {
		t.Fatal(err)
	}
	if loaded.UploadLimit != 12 || loaded.DownloadLimit != 34 {
		t.Fatalf("config lost: %s", data)
	}
	if loaded.runtimeRate != nil {
		t.Fatal("runtime persisted")
	}
	if loaded.RateLimiter() == h.RateLimiter() {
		t.Fatal("loaded runtime reused")
	}
	h.ClearUploadLimit()
	if h.UploadLimit != 0 || h.DownloadLimit != 34 {
		t.Fatal("clear changed opposite limit")
	}
}
