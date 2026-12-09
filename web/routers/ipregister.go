package routers

import (
	"log/slog"
	"net/http"
	"path/filepath"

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

// InitIPRegister returns the handler of the registration page on its own
// listener and behind bridge://ipreg: the page at / and /ip/register, its
// static files and captcha, behind the global access lists.
func InitIPRegister(db *file.DbUtils, identity *crypt.Identity, runtime webservice.Runtime) http.Handler {
	state := NewState(webapi.NewWithOptions(nil, webapi.Options{Store: db, Identity: identity, Runtime: runtime}))
	cfg := state.CurrentConfig()
	engine := gin.New()
	// The visitor address comes from webapi.VisitorIP; forwarding headers
	// are not trusted from any peer.
	_ = engine.SetTrustedProxies(nil)
	engine.Use(gin.RecoveryWithWriter(slogx.StdLogger(slogx.Module("web"), slog.LevelError).Writer()))
	engine.Use(versionHeaderMiddleware())
	engine.Use(globalFirewallMiddleware(state))
	staticRoot := filepath.Join(runenv.GetRunPath(), "web", "static")
	if cfg.Web.LegacyUI() {
		ui.SetRoot(filepath.Join(runenv.GetRunPath(), "web", "views"))
		engine.Group("", staticCacheMiddleware(), legacyAssetsOnly()).Static("/static", staticRoot)
		engine.GET("/", handle(state.App.StandaloneIPRegisterPage))
		engine.GET("/ip/register", handle(state.App.StandaloneIPRegisterPage))
	} else {
		engine.Group("", staticCacheMiddleware()).Static("/static/console/assets", filepath.Join(staticRoot, "console", "assets"))
		engine.Group("", staticCacheMiddleware()).Static("/static/shared", filepath.Join(staticRoot, "shared"))
		serve := modernConsoleHandler("", staticRoot, cfg.Web.HeadCustomCode, true)
		engine.GET("/", serve)
		engine.GET("/ip/register", serve)
		registerIPRegistrationOptions(engine.Group("/api/v1"), state, "")
	}
	engine.POST("/ip/register", handle(state.App.IPRegister))
	engine.GET("/captcha/new", framework.CaptchaNewHandler(""))
	engine.GET("/captcha/:id", framework.CaptchaImageHandler())
	return engine
}

func registerIPRegistrationOptions(group *gin.RouterGroup, state *State, loginURL string) {
	group.GET("/ip/register/options", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		cfg := state.CurrentConfig()
		c.JSON(http.StatusOK, gin.H{
			"open_captcha": cfg.Feature.OpenCaptcha, "login_url": loginURL,
			"ip": webapi.VisitorIP(newAPIContext(c), cfg),
		})
	})
}
