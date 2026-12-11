package routers

import (
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/djylb/nps/lib/file"
	"github.com/djylb/nps/lib/model"
	"github.com/djylb/nps/lib/runenv"
	"github.com/djylb/nps/lib/servercfg"
	"github.com/djylb/nps/lib/version"
	"github.com/djylb/nps/server"
	webapi "github.com/djylb/nps/web/api"
	webservice "github.com/djylb/nps/web/service"
	"github.com/gin-gonic/gin"
)

type requestParamFixture struct {
	db      *file.DbUtils
	handler http.Handler
	cookies []*http.Cookie
	clientA *model.Client
	clientB *model.Client
	clientC *model.Client
	hostOfB *model.Host
}

func newRequestParamFixture(t *testing.T) *requestParamFixture {
	t.Helper()
	oldConfPath := runenv.ConfPath
	runenv.ConfPath = testRepoRoot(t)
	t.Cleanup(func() { runenv.ConfPath = oldConfPath })

	db := resetTestDB(t)
	webservice.SharedLoginPolicy().RemoveAllBans()
	configPath := writeTestConfig(t, "nps.conf", strings.Join([]string{
		"web_username=admin",
		"web_password=secret",
		"web_base_url=",
		"allow_user_login=true",
		"open_captcha=false",
		"secure_mode=false",
	}, "\n")+"\n")
	if err := servercfg.Load(configPath); err != nil {
		t.Fatalf("Load() error = %v", err)
	}

	f := &requestParamFixture{db: db}
	f.clientA = createTestClient(t, db, 101, "operator", "op-secret")
	f.clientB = createTestClient(t, db, 102, "operator-b", "op-secret-b")
	f.clientC = createTestClient(t, db, 103, "other", "other-secret")
	createTestTunnel(t, db, 201, f.clientA, 19081)
	createTestTunnel(t, db, 203, f.clientC, 19083)
	f.hostOfB = createTestHost(t, db, 301, f.clientB, "b.example.test")
	createTestHost(t, db, 302, f.clientC, "c.example.test")

	gin.SetMode(gin.TestMode)
	handler, err := Init(db, testIdentity(), nil)
	if err != nil {
		t.Fatal(err)
	}
	f.handler = handler
	f.cookies = sessionCookiesFromIdentity(t, servercfg.Current(), (&webservice.SessionIdentity{
		Version:       webservice.SessionIdentityVersion,
		Authenticated: true,
		Kind:          "user",
		Provider:      "test",
		SubjectID:     "user:operator",
		Username:      "operator",
		ClientIDs:     []int{f.clientA.Id, f.clientB.Id},
		Roles:         []string{"user"},
	}).Normalize())
	return f
}

func performJSONRequest(handler http.Handler, path string, cookies []*http.Cookie, payload map[string]any) *httptest.ResponseRecorder {
	body, _ := json.Marshal(payload)
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(string(body)))
	req.Header.Set("Content-Type", "application/json")
	for _, cookie := range cookies {
		req.AddCookie(cookie)
	}
	resp := httptest.NewRecorder()
	handler.ServeHTTP(resp, req)
	return resp
}

func TestRequestIntTrimsSpace(t *testing.T) {
	f := newRequestParamFixture(t)

	resp := performFormRequest(f.handler, http.MethodPost, "/api/v1/index/getonetunnel", f.cookies, map[string]string{"id": " 201 "})
	if resp.Code != http.StatusOK || !strings.Contains(resp.Body.String(), "\"code\":1") || !strings.Contains(resp.Body.String(), "\"Id\":201") {
		t.Fatalf("padded id: status=%d body=%s", resp.Code, resp.Body.String())
	}

	resp = performJSONRequest(f.handler, "/api/v1/index/getonetunnel", f.cookies, map[string]any{"id": " 201"})
	if resp.Code != http.StatusOK || !strings.Contains(resp.Body.String(), "\"Id\":201") {
		t.Fatalf("padded json id: status=%d body=%s", resp.Code, resp.Body.String())
	}

	for _, id := range []string{" 203", "203 ", "\t203"} {
		resp = performFormRequest(f.handler, http.MethodPost, "/api/v1/index/getonetunnel", f.cookies, map[string]string{"id": id})
		if resp.Code != http.StatusForbidden {
			t.Fatalf("id %q status = %d, want 403", id, resp.Code)
		}
	}

	for _, path := range []string{"/api/v1/index/getonetunnel", "/api/v1/index/gethost", "/api/v1/client/getclient"} {
		resp = performFormRequest(f.handler, http.MethodPost, path, f.cookies, map[string]string{"id": "1x"})
		if resp.Code != http.StatusForbidden {
			t.Fatalf("%s with malformed id status = %d, want 403", path, resp.Code)
		}
	}

	resp = performFormRequest(f.handler, http.MethodGet, "/auth/page/index/edit?id=%20203", f.cookies, nil)
	if resp.Code != http.StatusForbidden {
		t.Fatalf("edit page with padded id status = %d, want 403", resp.Code)
	}

	resp = performFormRequest(f.handler, http.MethodPost, "/api/v1/index/hostlist", f.cookies, map[string]string{"client_id": "1x"})
	if resp.Code != http.StatusForbidden {
		t.Fatalf("hostlist with malformed client_id status = %d, want 403", resp.Code)
	}
}

func TestManagedClientLinkRequiresAdmin(t *testing.T) {
	f := newRequestParamFixture(t)
	const id = 215
	task := &model.Tunnel{Id: id, Client: f.clientA, LinkClientID: f.clientB.Id, Mode: model.ModeClientLink,
		ServerIp: "127.0.0.1", Port: 19090, LinkTargetPort: 19091, LinkMode: "relay", LinkProtocol: "tcp"}
	if err := f.db.NewTask(task); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/api/v1/index/getonetunnel", "/api/v1/index/edit", "/api/v1/index/start", "/api/v1/index/del"} {
		resp := performFormRequest(f.handler, http.MethodPost, path, f.cookies, map[string]string{"id": strconv.Itoa(id)})
		if resp.Code != http.StatusForbidden {
			t.Errorf("%s = %d %s", path, resp.Code, resp.Body.String())
		}
	}
	resp := performFormRequest(f.handler, http.MethodPost, "/api/v1/index/add", f.cookies, map[string]string{
		"type": model.ModeClientLink, "client_id": strconv.Itoa(f.clientA.Id), "link_client_id": strconv.Itoa(f.clientB.Id),
		"port": "19100", "link_target_port": "19101", "link_listen_ip": "127.0.0.1", "link_protocol": "tcp", "link_mode": "relay",
	})
	if !strings.Contains(resp.Body.String(), "forbidden") {
		t.Fatalf("non-admin create = %d %s", resp.Code, resp.Body.String())
	}

	adminCookies := sessionCookiesFromIdentity(t, servercfg.Current(), (&webservice.SessionIdentity{
		Authenticated: true, IsAdmin: true, Username: "admin", Roles: []string{"admin"},
	}).Normalize())
	for _, path := range []string{"/index/del", "/api/v1/index/del"} {
		req := httptest.NewRequest(http.MethodPost, path+"?id="+strconv.Itoa(id), nil)
		req.Header.Set("Origin", "https://unrelated.example")
		for _, cookie := range adminCookies {
			req.AddCookie(cookie)
		}
		resp := httptest.NewRecorder()
		f.handler.ServeHTTP(resp, req)
		if resp.Code != http.StatusForbidden {
			t.Fatalf("cross-origin admin request to %s = %d %s", path, resp.Code, resp.Body.String())
		}
	}
	if stored, err := f.db.GetTask(id); err != nil || stored != task {
		t.Fatalf("denied mutation changed the managed rule: %v", err)
	}
}

func TestListClientLinksByRoleAndMode(t *testing.T) {
	f := newRequestParamFixture(t)
	const id = 215
	task := &model.Tunnel{Id: id, Client: f.clientA, LinkClientID: f.clientB.Id, Mode: model.ModeClientLink,
		ServerIp: "127.0.0.1", Port: 19090, LinkTargetPort: 19091, LinkMode: "relay", LinkProtocol: "tcp", Target: &model.Target{}}
	if err := f.db.NewTask(task); err != nil {
		t.Fatal(err)
	}
	identity := testIdentity()
	runtime := server.New(f.db, server.Config{Identity: identity})
	t.Cleanup(func() { _ = runtime.Close() })
	handler, err := Init(f.db, identity, runtime)
	if err != nil {
		t.Fatal(err)
	}
	admin := sessionCookiesFromIdentity(t, servercfg.Current(), (&webservice.SessionIdentity{
		Authenticated: true, IsAdmin: true, Username: "admin", Roles: []string{"admin"},
	}).Normalize())
	for _, tc := range []struct {
		name              string
		cookies           []*http.Cookie
		mode, offset      string
		wantID, wantTotal int
	}{
		{"admin all first page", admin, "all", "0", 201, 2},
		{"admin all second page", admin, "all", "1", id, 2},
		{"admin client links", admin, model.ModeClientLink, "0", id, 1},
		{"user all first page", f.cookies, "all", "0", 201, 1},
		{"user all second page", f.cookies, "all", "1", 0, 1},
		{"user client links", f.cookies, model.ModeClientLink, "0", 0, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			resp := performFormRequest(handler, http.MethodPost, "/api/v1/index/gettunnel", tc.cookies, map[string]string{
				"type": tc.mode, "client_id": strconv.Itoa(f.clientA.Id), "offset": tc.offset, "limit": "1", "sort": "Id", "order": "asc",
			})
			var table struct {
				Rows  []struct{ Id int }
				Total int
			}
			if err := json.Unmarshal(resp.Body.Bytes(), &table); err != nil || resp.Code != http.StatusOK {
				t.Fatalf("list response: HTTP %d, %s (%v)", resp.Code, resp.Body.String(), err)
			}
			if table.Total != tc.wantTotal || tc.wantID == 0 && len(table.Rows) != 0 ||
				tc.wantID != 0 && (len(table.Rows) != 1 || table.Rows[0].Id != tc.wantID) {
				t.Fatalf("got %+v, want row ID %d and total %d", table, tc.wantID, tc.wantTotal)
			}
		})
	}
}

func TestEditHostClientSelection(t *testing.T) {
	f := newRequestParamFixture(t)
	base := map[string]any{
		"id":     f.hostOfB.Id,
		"host":   f.hostOfB.Host,
		"target": "127.0.0.1:80",
	}
	with := func(extra map[string]any) map[string]any {
		payload := make(map[string]any, len(base)+len(extra))
		maps.Copy(payload, base)
		maps.Copy(payload, extra)
		return payload
	}
	ownerOf := func() int {
		host, err := f.db.GetHostById(f.hostOfB.Id)
		if err != nil {
			t.Fatalf("GetHostById() error = %v", err)
		}
		return host.Client.Id
	}

	resp := performJSONRequest(f.handler, "/api/v1/index/edithost", f.cookies, with(map[string]any{"client_id": f.clientC.Id}))
	if resp.Code != http.StatusForbidden {
		t.Fatalf("json client_id outside scope status = %d, want 403", resp.Code)
	}
	resp = performFormRequest(f.handler, http.MethodPost, "/api/v1/index/edithost", f.cookies, map[string]string{
		"id": "301", "host": f.hostOfB.Host, "target": "127.0.0.1:80", "client_id": "103",
	})
	if resp.Code != http.StatusForbidden {
		t.Fatalf("form client_id outside scope status = %d, want 403", resp.Code)
	}
	if got := ownerOf(); got != f.clientB.Id {
		t.Fatalf("host client = %d, want %d", got, f.clientB.Id)
	}

	resp = performJSONRequest(f.handler, "/api/v1/index/edithost", f.cookies, with(nil))
	if resp.Code != http.StatusOK || !strings.Contains(resp.Body.String(), "\"status\":1") {
		t.Fatalf("edit without client_id: status=%d body=%s", resp.Code, resp.Body.String())
	}
	if got := ownerOf(); got != f.clientB.Id {
		t.Fatalf("host client after edit without client_id = %d, want %d", got, f.clientB.Id)
	}

	resp = performJSONRequest(f.handler, "/api/v1/index/edithost", f.cookies, with(map[string]any{"client_id": f.clientA.Id}))
	if resp.Code != http.StatusOK || !strings.Contains(resp.Body.String(), "\"status\":1") {
		t.Fatalf("edit to own client: status=%d body=%s", resp.Code, resp.Body.String())
	}
	if got := ownerOf(); got != f.clientA.Id {
		t.Fatalf("host client after move = %d, want %d", got, f.clientA.Id)
	}

	f.clientB.MaxTunnelNum = 1
	createTestHost(t, f.db, 304, f.clientB, "b2.example.test")
	resp = performJSONRequest(f.handler, "/api/v1/index/edithost", f.cookies, with(map[string]any{"client_id": f.clientB.Id}))
	if !strings.Contains(resp.Body.String(), "\"status\":0") {
		t.Fatalf("edit to client at limit should fail, status=%d body=%s", resp.Code, resp.Body.String())
	}
	if got := ownerOf(); got != f.clientA.Id {
		t.Fatalf("host client after limited move = %d, want %d", got, f.clientA.Id)
	}
}

// The service restarts tunnels after editing; keep this test independent of
// listeners so that it exercises the real request and persistence paths.
type virtualClientEditRuntime struct{ webservice.Runtime }

func (virtualClientEditRuntime) ReplaceTunnel(_, _ *model.Tunnel, commit func() error) error {
	return commit()
}

func TestEditResourceVirtualClientSelection(t *testing.T) {
	for _, resource := range []string{"tunnel", "host"} {
		t.Run(resource, func(t *testing.T) {
			f := newRequestParamFixture(t)
			createTestClient(t, f.db, -1, "", "")
			createTestClient(t, f.db, -2, "", "")
			state := NewState(webapi.NewWithOptions(nil, webapi.Options{Store: f.db}))
			backend := webservice.NewBackend(f.db, nil)
			backend.Runtime = virtualClientEditRuntime{backend.Runtime}
			state.App.Services.Index = webservice.DefaultIndexService{Backend: backend}
			engine := gin.New()
			group := engine.Group("")
			group.Use(sessionMiddleware(), requestContextMiddleware(state), protectedRouteMiddleware(state))
			registerProtectedControllerRoutes(group, state, "index", webapi.ProtectedActionCatalog(state.App), true)
			adminCookies := sessionCookiesFromIdentity(t, servercfg.Current(), (&webservice.SessionIdentity{
				Authenticated: true, IsAdmin: true, Username: "admin", Roles: []string{"admin"},
			}).Normalize())
			action, id := "edit", 201
			if resource == "host" {
				action, id = "edithost", 301
			}
			payload := map[string]any{"id": id, "target": "127.0.0.1:80"}
			if resource == "host" {
				payload["host"] = f.hostOfB.Host
			}
			owner := func() int {
				if resource == "host" {
					h, err := f.db.GetHostById(id)
					if err != nil {
						t.Fatal(err)
					}
					return h.Client.Id
				}
				task, err := f.db.GetTask(id)
				if err != nil {
					t.Fatal(err)
				}
				return task.Client.Id
			}
			original := owner()
			payload["client_id"] = -1
			denied := performJSONRequest(engine, "/api/v1/index/"+action, f.cookies, payload)
			if denied.Code != http.StatusForbidden || owner() != original {
				t.Fatalf("non-admin virtual client move: status=%d owner=%d body=%s", denied.Code, owner(), denied.Body.String())
			}
			resp := performJSONRequest(engine, "/api/v1/index/"+action, adminCookies, payload)
			if resp.Code != http.StatusOK || !strings.Contains(resp.Body.String(), `"status":1`) || owner() != -1 {
				t.Fatalf("admin virtual client move: status=%d owner=%d body=%s", resp.Code, owner(), resp.Body.String())
			}
			for _, unset := range []bool{true, false} {
				delete(payload, "client_id")
				if !unset {
					payload["client_id"] = 0
				}
				resp = performJSONRequest(engine, "/api/v1/index/"+action, adminCookies, payload)
				if !strings.Contains(resp.Body.String(), `"status":1`) || owner() != -1 {
					t.Fatalf("unset client changed virtual owner: owner=%d body=%s", owner(), resp.Body.String())
				}
			}
			payload["client_id"] = -999
			resp = performJSONRequest(engine, "/api/v1/index/"+action, adminCookies, payload)
			if !strings.Contains(resp.Body.String(), `"status":0`) || owner() != -1 {
				t.Fatalf("missing virtual client accepted: owner=%d body=%s", owner(), resp.Body.String())
			}
			form := map[string]string{"id": strconv.Itoa(id), "target": "127.0.0.1:80", "client_id": "-2"}
			if resource == "host" {
				form["host"] = f.hostOfB.Host
			}
			resp = performFormRequest(engine, http.MethodPost, "/index/"+action, adminCookies, form)
			if !strings.Contains(resp.Body.String(), `"status":1`) || owner() != -2 {
				t.Fatalf("form virtual client move: owner=%d body=%s", owner(), resp.Body.String())
			}
			payload["client_id"] = f.clientA.Id
			resp = performJSONRequest(engine, "/api/v1/index/"+action, adminCookies, payload)
			if !strings.Contains(resp.Body.String(), `"status":1`) || owner() != f.clientA.Id {
				t.Fatalf("move back to regular client: owner=%d body=%s", owner(), resp.Body.String())
			}
		})
	}
}

func TestVersionAndStaticCacheHeaders(t *testing.T) {
	gin.SetMode(gin.TestMode)
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.js"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	engine := gin.New()
	engine.Use(versionHeaderMiddleware())
	engine.Group("", staticCacheMiddleware()).Static("/static", dir)
	for target, want := range map[string]string{
		"/static/a.js?v=abc": "public, max-age=31536000, immutable",
		"/static/a.js":       "no-cache",
	} {
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, target, nil))
		if got := rec.Header().Get("Cache-Control"); got != want {
			t.Errorf("%s: Cache-Control %q, want %q", target, got, want)
		}
		if rec.Header().Get(versionHeaderName) != version.VERSION {
			t.Errorf("%s: version header %q", target, rec.Header().Get(versionHeaderName))
		}
	}
}
