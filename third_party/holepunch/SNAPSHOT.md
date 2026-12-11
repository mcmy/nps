# holepunch snapshot

The root module replaces github.com/djylb/holepunch with this checkout-relative
snapshot. Its baseline is upstream 183511c7b0af9de73fc7e7f3fce58247dbbbd74b
(v0.0.0-20261206062914-183511c7b0af). The original license and module metadata
are included. The upstream test harness and standalone modules are exercised
in the upstream source checkout.

Local changes preserve LAN interface prefixes in authenticated probe reports
and add P2P coordination diagnostics. Only the bounded-target planner may use
the new prefixes when both peers share an observed public address. The
verified-target-only and LAN-observed paths retain their original admission
rules. Old reports without prefixes retain the original subnet heuristic.
