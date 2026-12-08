package routers

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/djylb/nps/lib/runenv"
	"github.com/djylb/nps/lib/servercfg"
)

func TestConsoleEntrypointAndAssets(t *testing.T) {
	db := resetTestDB(t)
	oldPath := runenv.ConfPath
	runenv.ConfPath = testRepoRoot(t)
	t.Cleanup(func() { runenv.ConfPath = oldPath })

	for _, prefix := range []string{"", "/manage"} {
		configPath := writeTestConfig(t, "nps.conf", "web_username=admin\nweb_password=secret\nweb_base_url="+prefix+"\n")
		if err := servercfg.Load(configPath); err != nil {
			t.Fatal(err)
		}
		handler := mustInit(t, db)
		get := func(suffix string) *httptest.ResponseRecorder {
			res := httptest.NewRecorder()
			handler.ServeHTTP(res, httptest.NewRequest(http.MethodGet, prefix+suffix, nil))
			return res
		}
		for _, route := range []string{"/", "/console"} {
			res := get(route)
			html := res.Body.String()
			if res.Code != 200 || !strings.Contains(html, `name="nps-base-url" content="`+prefix+`"`) || res.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("GET %s%s: status %d, body %s", prefix, route, res.Code, html)
			}
			assets := regexp.MustCompile(`/static/console/assets/[^"]+\.(?:js|css)`).FindAllString(html, -1)
			if len(assets) != 2 {
				t.Fatalf("expected JS and CSS, got %v", assets)
			}
			for _, asset := range assets {
				if !strings.Contains(html, `"`+prefix+asset+`"`) || get(asset).Code != 200 {
					t.Fatalf("missing prefixed asset %s%s", prefix, asset)
				}
			}
		}
		for _, path := range []string{"/login/index", "/index/index", "/auth/render/login", "/static/css/style.css", "/static/js/language.js"} {
			if get(path).Code != http.StatusNotFound {
				t.Fatalf("modern console exposed the legacy route %s", path)
			}
		}
		if get("/ip/register").Code != http.StatusOK || get("/static/shared/passkeys.js").Code != http.StatusOK {
			t.Fatal("shared Passkey and IP registration assets should be reachable")
		}
	}

	// Missing modern files fail closed without exposing the legacy interface.
	runenv.ConfPath = t.TempDir()
	if err := os.MkdirAll(filepath.Join(runenv.ConfPath, "conf"), 0700); err != nil {
		t.Fatal(err)
	}
	config := writeTestConfig(t, "nps.conf", "web_username=admin\nweb_password=secret\n")
	if err := servercfg.Load(config); err != nil {
		t.Fatal(err)
	}
	res := httptest.NewRecorder()
	mustInit(t, db).ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/", nil))
	if res.Code != http.StatusServiceUnavailable || res.Header().Get("Location") != "" {
		t.Fatalf("root without assets: %d %s", res.Code, res.Header().Get("Location"))
	}
}
