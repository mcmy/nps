package model

import (
	"fmt"
	"net"
	"strconv"
	"strings"
)

// PortMapping is one listener of a saved multi-port tunnel.
type PortMapping struct {
	Port   int
	Target string
}

const maxPortMappings = 256

// PortMappings accepts the paired ranges stored by earlier versions. Each
// configured segment maps to one of the same size, in order.
func (t *Tunnel) PortMappings() ([]PortMapping, error) {
	if (t.Mode != "tcp" && t.Mode != "udp") || !strings.ContainsAny(t.Ports, ",-") {
		return nil, nil
	}
	if t.Target == nil {
		return nil, fmt.Errorf("missing target for port range %q", t.Ports)
	}
	targets := strings.TrimSpace(t.Target.TargetStr)
	host := ""
	if strings.Contains(targets, ":") {
		var err error
		host, targets, err = net.SplitHostPort(targets)
		if err != nil {
			return nil, fmt.Errorf("port range target: %w", err)
		}
	}
	ports, targetPorts := strings.Split(t.Ports, ","), strings.Split(targets, ",")
	if len(ports) != len(targetPorts) || len(ports) > maxPortMappings {
		return nil, fmt.Errorf("port range and target must have the same number of segments")
	}
	mappings := make([]PortMapping, 0, len(ports))
	seen := make(map[int]bool)
	for i, spec := range ports {
		start, end, ranged, err := portSegment(spec)
		if err != nil {
			return nil, err
		}
		startTarget, endTarget, targetRanged, err := portSegment(targetPorts[i])
		if err != nil {
			return nil, err
		}
		if ranged != targetRanged || end-start != endTarget-startTarget {
			return nil, fmt.Errorf("port range and target sizes differ in segment %d", i+1)
		}
		if len(mappings)+end-start+1 > maxPortMappings {
			return nil, fmt.Errorf("a tunnel can map at most %d ports", maxPortMappings)
		}
		for p := start; p <= end; p++ {
			if seen[p] {
				return nil, fmt.Errorf("port %d occurs more than once in the tunnel range", p)
			}
			seen[p] = true
			target := strconv.Itoa(startTarget + p - start)
			if host != "" {
				target = net.JoinHostPort(host, target)
			}
			mappings = append(mappings, PortMapping{p, target})
		}
	}
	return mappings, nil
}

func portSegment(spec string) (start, end int, ranged bool, err error) {
	first, last, ranged := strings.Cut(spec, "-")
	start, err = strconv.Atoi(strings.TrimSpace(first))
	if err != nil || start < 1 || start > 65535 {
		return 0, 0, false, fmt.Errorf("invalid port segment %q", spec)
	}
	end = start
	if ranged {
		end, err = strconv.Atoi(strings.TrimSpace(last))
		if err != nil || end < start || end > 65535 {
			return 0, 0, false, fmt.Errorf("invalid port segment %q", spec)
		}
	}
	return start, end, ranged, nil
}

// PortListener gives a mapped listener its address while sharing the parent
// task's quota, limits and accounting.
func (t *Tunnel) PortListener(mapping PortMapping) *Tunnel {
	child := t.Clone()
	child.Port = mapping.Port
	child.Ports = ""
	child.Routes = nil
	child.Target = &Target{
		TargetStr: mapping.Target, LocalProxy: t.Target.LocalProxy,
		ProxyProtocol: t.Target.ProxyProtocol, ProxyProtocolEach: t.Target.ProxyProtocolEach,
	}
	child.SharePortControls(t)
	return child
}

// SharePortControls attaches a mapped listener to the accepted parent task.
// Call before starting the listener.
func (t *Tunnel) SharePortControls(parent *Tunnel) {
	t.Flow = parent.Flow
	t.RateLimits = parent.shared()
}
