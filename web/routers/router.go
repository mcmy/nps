package routers

import (
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/djylb/nps/lib/crypt"
	"github.com/djylb/nps/lib/file"
	"github.com/djylb/nps/lib/runenv"
	webapi "github.com/djylb/nps/web/api"
	"github.com/djylb/nps/web/framework"
	webservice "github.com/djylb/nps/web/service"
	"github.com/djylb/nps/web/ui"
	"github.com/djylb/slogx"
	"github.com/gin-gonic/gin"
)

// Init returns the handler of the web manager acting on the store db and on
// runtime, the running server; the login encrypts credentials to identity.
func Init(db *file.DbUtils, identity *crypt.Identity, runtime webservice.Runtime) (http.Handler, error) {
	state := NewState(webapi.NewWithOptions(nil, webapi.Options{Store: db, Identity: identity, Runtime: runtime}))
	cfg := state.CurrentConfig()

	legacy := cfg.Web.LegacyUI()
	if legacy {
		ui.SetRoot(filepath.Join(runenv.GetRunPath(), "web", "views"))
	}
	framework.SetSessionConfigProvider(state.CurrentConfig)
	if err := framework.InitSessionStore(cfg); err != nil {
		return nil, fmt.Errorf("init session store: %w", err)
	}
	if db != nil {
		passkeys, err := webapi.NewPasskeys(db, cfg.Web.InstanceKeyFile)
		if err != nil {
			return nil, fmt.Errorf("init passkeys: %w", err)
		}
		state.App.Passkeys = passkeys
	}

	engine := gin.New()
	// The visitor address comes from webapi.VisitorIP; forwarding headers
	// are not trusted from any peer.
	_ = engine.SetTrustedProxies(nil)
	engine.RedirectTrailingSlash = false
	engine.RedirectFixedPath = false
	engine.HandleMethodNotAllowed = false
	engine.Use(gin.RecoveryWithWriter(slogx.StdLogger(slogx.Module("web"), slog.LevelError).Writer()))
	engine.Use(versionHeaderMiddleware())
	engine.Use(globalFirewallMiddleware(state))
	engine.NoRoute(unknownRouteHandler(cfg.Web.CloseOnNotFound))
	engine.NoMethod(unknownRouteHandler(cfg.Web.CloseOnNotFound))

	basePath := strings.TrimRight(strings.TrimSpace(cfg.Web.BaseURL), "/")
	staticRoot := filepath.Join(runenv.GetRunPath(), "web", "static")
	if legacy {
		engine.Group("", staticCacheMiddleware(), legacyAssetsOnly()).Static(joinBase(basePath, "/static"), staticRoot)
	} else {
		engine.Group("", staticCacheMiddleware()).Static(joinBase(basePath, "/static/console/assets"), filepath.Join(staticRoot, "console", "assets"))
		engine.Group("", staticCacheMiddleware()).Static(joinBase(basePath, "/static/shared"), filepath.Join(staticRoot, "shared"))
	}

	group := engine.Group(basePath)
	group.Use(sessionMiddleware(), requestContextMiddleware(state))
	group.GET("/captcha/new", framework.CaptchaNewHandler(basePath))
	group.GET("/captcha/:id", framework.CaptchaImageHandler())
	registerSessionRoutes(group, state, legacy)
	if state.App.Passkeys != nil {
		registerPasskeyRoutes(group, state)
		if legacy {
			group.GET("/security/passkeys", handle(state.App.PasskeyPage))
		}
	}
	protected := group.Group("")
	protected.Use(protectedRouteMiddleware(state))
	registerProtectedRoutes(protected, state, legacy)
	if legacy {
		if basePath != "" {
			protected.GET("", redirectToIndex(state))
		}
		protected.GET("/", redirectToIndex(state))
	} else {
		registerModernConsole(group, basePath, staticRoot, cfg.Web.HeadCustomCode)
	}

	return engine, nil
}

func unknownRouteHandler(closeOnNotFound bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		if closeOnNotFound && dropConnection(c) {
			c.Abort()
			return
		}
		c.AbortWithStatus(http.StatusNotFound)
	}
}

func dropConnection(c *gin.Context) bool {
	if c == nil || c.Writer == nil || c.Writer.Written() {
		return false
	}
	unwrapper, ok := c.Writer.(interface{ Unwrap() http.ResponseWriter })
	if !ok {
		return false
	}
	hijacker, ok := unwrapper.Unwrap().(http.Hijacker)
	if !ok {
		return false
	}
	conn, _, err := hijacker.Hijack()
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}

func legacyAssetsOnly() gin.HandlerFunc {
	return func(c *gin.Context) {
		rel := strings.ToLower(path.Clean(c.Param("filepath")))
		if rel == "/console" || strings.HasPrefix(rel, "/console/") {
			c.AbortWithStatus(http.StatusNotFound)
			return
		}
		c.Next()
	}
}

func registerModernConsole(group *gin.RouterGroup, basePath, staticRoot, customHead string) {
	serve := modernConsoleHandler(basePath, staticRoot, customHead, false)
	group.GET("/console", serve)
	group.GET("/console/", serve)
	if basePath != "" {
		group.GET("", serve)
	}
	group.GET("/", serve)
	group.GET("/ip/register", modernConsoleHandler(basePath, staticRoot, customHead, true))
}

func modernConsoleHandler(basePath, staticRoot, customHead string, ipRegistration bool) gin.HandlerFunc {
	document, err := os.ReadFile(filepath.Join(staticRoot, "console", "index.html"))
	html := ui.RenderConsole(string(document), basePath, customHead)
	if ipRegistration {
		html = strings.Replace(html, `id="root"`, `id="root" data-ip-registration="true"`, 1)
	}
	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		if err != nil {
			c.String(http.StatusServiceUnavailable, "NPS console files are missing")
			return
		}
		c.Data(http.StatusOK, "text/html; charset=utf-8", []byte(html))
	}
}

func registerSessionRoutes(group *gin.RouterGroup, state *State, legacy bool) {
	sessionActions := webapi.SessionActionCatalog(state.App)
	registerSessionSupportRoutes(group, state)
	registerSessionControllerRoutes(group, state, "login", sessionActions)
	registerSessionControllerRoutes(group, state, "auth", sessionActions)
	if legacy {
		registerDirectPageCatalog(group, state, "login", webapi.SessionPageSpecs())
		group.GET("/login/out", handle(state.App.LogoutRedirect))
		group.GET("/ip/register", handle(state.App.IPRegisterPage))
	}
	group.POST("/ip/register", handle(state.App.IPRegister))
	for _, prefix := range []string{"/auth", "/api"} {
		registerPageCatalog(group, prefix, state, webapi.SessionPageSpecs(), legacy)
	}
}

func registerSessionSupportRoutes(group *gin.RouterGroup, state *State) {
	cfg := state.CurrentConfig()
	api := group.Group("/api/v1")
	api.GET("/captcha/new", framework.CaptchaNewHandler(joinBase(cfg.Web.BaseURL, "/api/v1")))
	api.GET("/captcha/:id", framework.CaptchaImageHandler())
	registerIPRegistrationOptions(api, state, joinBase(cfg.Web.BaseURL, "/"))
}

func registerProtectedRoutes(group *gin.RouterGroup, state *State, legacy bool) {
	actions := webapi.ProtectedActionCatalog(state.App)
	for _, controller := range []string{"index", "client", "global", "live"} {
		registerProtectedControllerRoutes(group, state, controller, actions, legacy)
	}
	apiApp := state.App
	for _, prefix := range []string{"/auth", "/api"} {
		registerPageCatalog(group, prefix, state, webapi.ProtectedPageSpecs(), legacy)
		group.GET(prefix+"/page", pageModel(apiApp, "index", "index"))
		if legacy {
			group.GET(prefix+"/render", renderPage(apiApp, "index", "index"))
		}
	}
	if legacy {
		registerManagementShellRoutes(group, state)
	}
}

func registerManagementShellRoutes(group *gin.RouterGroup, state *State) {
	apiApp := state.App
	group.GET("/app", handle(apiApp.ManagementShell))
	group.GET("/app/*path", handle(apiApp.ManagementShell))
}

func redirectToIndex(state *State) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Redirect(http.StatusFound, joinBase(state.BaseURL(), "/index/index"))
	}
}

func renderPage(apiApp *webapi.App, controller, action string) gin.HandlerFunc {
	return func(c *gin.Context) {
		apiApp.RenderPage(newAPIContext(c), controller, action)
	}
}

func renderControllerPage(apiApp *webapi.App, controller, defaultAction string) gin.HandlerFunc {
	return func(c *gin.Context) {
		apiApp.RenderControllerPage(newAPIContext(c), controller, defaultAction)
	}
}

func pageModel(apiApp *webapi.App, controller, action string) gin.HandlerFunc {
	return func(c *gin.Context) {
		apiApp.PageModel(newAPIContext(c), controller, action)
	}
}

func pageModelController(apiApp *webapi.App, controller, defaultAction string) gin.HandlerFunc {
	return func(c *gin.Context) {
		apiApp.PageModelController(newAPIContext(c), controller, defaultAction)
	}
}

func handle(fn webapi.Handler) gin.HandlerFunc {
	return func(c *gin.Context) {
		fn(newAPIContext(c))
	}
}

func registerPageCatalog(group *gin.RouterGroup, prefix string, state *State, specs []webapi.PageSpec, legacy bool) {
	for _, spec := range state.AvailablePageSpecs(specs) {
		registerPageSpec(group, prefix, state, spec, legacy)
	}
}

func registerDirectPageCatalog(group *gin.RouterGroup, state *State, controller string, specs []webapi.PageSpec) {
	apiApp := state.App
	for _, spec := range state.AvailablePageSpecs(specs) {
		if spec.Controller != controller {
			continue
		}
		handlers := appendPageHandler(pageCatalogMiddlewares(state, spec), renderPage(apiApp, spec.Controller, spec.Action))
		group.GET("/"+spec.Controller+"/"+spec.Action, handlers...)
	}
}

func registerPageSpec(group *gin.RouterGroup, prefix string, state *State, spec webapi.PageSpec, legacy bool) {
	apiApp := state.App
	modelHandlers := appendPageHandler(pageCatalogMiddlewares(state, spec), pageModel(apiApp, spec.Controller, spec.Action))
	renderHandlers := appendPageHandler(pageCatalogMiddlewares(state, spec), renderPage(apiApp, spec.Controller, spec.Action))

	group.GET(prefix+"/page/"+spec.Controller+"/"+spec.Action, modelHandlers...)
	if legacy {
		group.GET(prefix+"/render/"+spec.Controller+"/"+spec.Action, renderHandlers...)
	}

	if !spec.IncludeControllerRoot {
		return
	}

	rootModelHandlers := appendPageHandler(pageCatalogMiddlewares(state, spec), pageModelController(apiApp, spec.Controller, spec.Action))
	rootRenderHandlers := appendPageHandler(pageCatalogMiddlewares(state, spec), renderControllerPage(apiApp, spec.Controller, spec.Action))
	group.GET(prefix+"/page/"+spec.Controller, rootModelHandlers...)
	if legacy {
		group.GET(prefix+"/render/"+spec.Controller, rootRenderHandlers...)
	}
}

func pageCatalogMiddlewares(state *State, spec webapi.PageSpec) []gin.HandlerFunc {
	middlewares := make([]gin.HandlerFunc, 0, 2)
	if spec.Permission != "" {
		middlewares = append(middlewares, permissionMiddleware(state, spec.Permission))
	}
	switch spec.Ownership {
	case webapi.PageOwnershipClient:
		middlewares = append(middlewares, clientOwnershipMiddleware(state))
	case webapi.PageOwnershipTunnel:
		middlewares = append(middlewares, tunnelOwnershipMiddleware(state))
	case webapi.PageOwnershipHost:
		middlewares = append(middlewares, hostOwnershipMiddleware(state))
	}
	return middlewares
}

func appendPageHandler(middlewares []gin.HandlerFunc, handler gin.HandlerFunc) []gin.HandlerFunc {
	handlers := make([]gin.HandlerFunc, 0, len(middlewares)+1)
	handlers = append(handlers, middlewares...)
	handlers = append(handlers, handler)
	return handlers
}

func joinBase(base, suffix string) string {
	base = strings.TrimRight(strings.TrimSpace(base), "/")
	if base == "" {
		return suffix
	}
	return base + suffix
}
