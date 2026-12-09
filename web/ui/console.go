package ui

import (
	"html"
	"strings"

	"github.com/djylb/nps/lib/version"
)

// RenderConsole expands the deployment path in the bundled console document.
func RenderConsole(document, baseURL, headCustomCode string) string {
	base := html.EscapeString(baseURL)
	return strings.NewReplacer(
		"__NPS_BASE__", base,
		"__NPS_VERSION__", html.EscapeString(version.VERSION),
		"/static/console/", base+"/static/console/",
		"</head>", headCustomCode+"</head>",
	).Replace(document)
}
