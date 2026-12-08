package routers

import (
	"net/http"

	"github.com/gin-gonic/gin"
)

func registerPasskeyRoutes(group *gin.RouterGroup, state *State) {
	const maxPasskeyBody = 128 << 10
	for _, action := range []string{"login/begin", "login/finish", "register/begin", "register/finish", "list", "delete"} {
		var handlers []gin.HandlerFunc
		if action == "login/begin" || action == "login/finish" {
			handlers = append(handlers, loginACLMiddleware(state))
		}
		handlers = append(handlers, func(c *gin.Context) {
			c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxPasskeyBody)
			state.App.HandlePasskey(newAPIContext(c), c.Request, action)
		})
		group.POST("/api/v1/auth/passkeys/"+action, handlers...)
	}
}
