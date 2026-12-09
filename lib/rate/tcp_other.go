//go:build !linux

package rate

import (
	"net"

	"github.com/djylb/byterate"
)

// Leave receive autotuning enabled on systems that expose only SO_RCVBUF.
func tcpIngress(c net.Conn, _ *byterate.Group, _ bool) net.Conn { return c }
