package ui

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/djylb/nps/lib/model"
)

func renderView(t *testing.T, tpl string, data map[string]any) string {
	t.Helper()
	SetRoot(filepath.Join("..", "views"))
	out, err := RenderToString(&Page{Template: tpl, Data: data})
	if err != nil {
		t.Fatalf("render %s: %v", tpl, err)
	}
	return out
}

func TestManagedClientLinkClassicForms(t *testing.T) {
	task := &model.Tunnel{Id: 19, Mode: model.ModeClientLink, Client: &model.Client{Id: 1, Cnf: &model.Config{}},
		Target: &model.Target{}, Flow: &model.Flow{}, LinkClientID: 2, ServerIp: "127.0.0.1",
		Port: 18000, LinkTargetPort: 18001, LinkProtocol: "udp", LinkMode: "direct"}
	for _, form := range []string{"index/add.html", "index/edit.html"} {
		for _, enabled := range []bool{false, true} {
			data := map[string]any{"t": task, "isAdmin": true, "name": model.ModeClientLink, "type": model.ModeClientLink, "allow_rate_limit": enabled}
			page := renderView(t, form, data)
			for _, key := range []string{"client_id", "link_listen_ip", "link_client_id", "link_target_port", "link_protocol", "link_mode"} {
				if !strings.Contains(page, `name="`+key+`"`) {
					t.Errorf("%s allow_rate_limit=%v: missing %s", form, enabled, key)
				}
			}
			for _, key := range []string{"link_rate_limit", "upload_limit", "download_limit"} {
				if strings.Contains(page, `name="`+key+`"`) != enabled {
					t.Errorf("%s allow_rate_limit=%v: unexpected visibility for %s", form, enabled, key)
				}
			}
		}
	}
}

// Without a shaping source the client pages carry nothing about shaping;
// with one they show it as before.
func TestClientPagesShapingOnlyWhenConfigured(t *testing.T) {
	client := &model.Client{Cnf: &model.Config{Shaping: true}, Flow: &model.Flow{}}
	for _, tc := range []struct {
		tpl    string
		marker string // present only with a shaping source
	}{
		{"client/add.html", `name="shaping"`},
		{"client/edit.html", `name="shaping"`},
		{"client/list.html", "var shapingEnabled = true;"},
	} {
		for _, on := range []bool{false, true} {
			out := renderView(t, tc.tpl, map[string]any{"shaping_enabled": on, "c": client, "isAdmin": true, "allow_time_limit": true, "link_urls": map[string]string{}})
			if has := strings.Contains(out, tc.marker); has != on {
				t.Errorf("%s shaping_enabled=%v: contains %q = %v", tc.tpl, on, tc.marker, has)
			}
			if !on && strings.Contains(out, "advanced_shaping") {
				t.Errorf("%s shaping_enabled=false: still has the shaping field", tc.tpl)
			}
		}
	}
}

// The edit pages show the time limit in the datetime-local format of the add
// pages, and empty when there is none.
func TestEditPagesTimeLimitInput(t *testing.T) {
	set := time.Date(2030, 1, 2, 3, 4, 5, 0, time.Local)
	for _, tc := range []struct {
		tpl, key string
		obj      any
	}{
		{"index/edit.html", "t", &model.Tunnel{}},
		{"index/hedit.html", "h", &model.Host{}},
		{"client/edit.html", "c", &model.Client{Cnf: &model.Config{}}},
	} {
		for _, limit := range []time.Time{{}, set} {
			flow := &model.Flow{TimeLimit: limit}
			switch o := tc.obj.(type) {
			case *model.Tunnel:
				o.Flow, o.Target, o.Client = flow, &model.Target{}, &model.Client{Cnf: &model.Config{}}
			case *model.Host:
				o.Flow, o.Target, o.Client = flow, &model.Target{}, &model.Client{Cnf: &model.Config{}}
			case *model.Client:
				o.Flow = flow
			}
			out := renderView(t, tc.tpl, map[string]any{tc.key: tc.obj, "allow_time_limit": true, "isAdmin": true})
			want := ""
			if !limit.IsZero() {
				want = "2030-01-02T03:04"
			}
			if !strings.Contains(out, `type="datetime-local" data-default="" value="`+want+`"`) || strings.Contains(out, "0001-01-01") {
				t.Errorf("%s limit=%v: time_limit input is not a datetime-local with value %q", tc.tpl, limit, want)
			}
		}
	}
}
