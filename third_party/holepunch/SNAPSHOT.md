# holepunch snapshot

The root module replaces github.com/djylb/holepunch with this checkout-relative
snapshot. Its baseline is upstream 183511c7b0af9de73fc7e7f3fce58247dbbbd74b
(v0.0.0-20261206062914-183511c7b0af). The original license and module metadata
are included. The upstream test harness and standalone modules are exercised
in the upstream source checkout.

Local changes preserve LAN interface prefixes and an optional primary
wildcard bind flag in authenticated reports. In bounded mode with two
verified public primary sockets, the coordinator matches private addresses
by mutual on-link containment before applying target limits. The observed
public IPs can differ. Prefixes stay at the coordinator. A client checks
cross-exit targets against its own interfaces and the OS route and uses
the existing authenticated Direct stage on its primary socket.

Verified-only and LAN-observed sessions keep their previous criteria.
Reports without masks retain the shared-exit heuristic. An older report
without a wildcard flag contributes the primary address alone unless it
also reports overlay addresses, which required a wildcard bind.

The root module exercises the snapshot with `go test ./client -run TestMultiNICPair`.
