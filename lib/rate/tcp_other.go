//go:build !linux

package rate

import "net"

// Leave receive autotuning enabled on systems that expose only SO_RCVBUF.
func tcpIngress(c net.Conn, _ func() int64) net.Conn { return c }
