# 客户端互联

管理员可以让客户端 A 开放一个监听端口，将收到的连接转发到客户端 B 的 `127.0.0.1` 端口。例如，在 A 的 `127.0.0.1:13306` 监听 TCP，转发到 B 的 `127.0.0.1:3306`。旧版界面从「客户端互联」打开规则列表。新版控制台在「隧道」中选择「客户端互联」模式筛选或新增。

两端需要支持客户端互联的 NPC，使用登记客户端的各自密钥和加密核心协议。每个客户端 ID 在同一时间应只有一个在线节点。离线时可先保存规则，双方上线后 NPS 向 A 下发监听配置，并在 A 确认绑定后显示「监听中」。两端任一离线时撤销监听和数据通路，重连后重新下发。同一个客户端的监听地址、端口和协议避免重叠。可侦测的转发环路会拒绝启用。

| 连接方式 | 行为 |
| --- | --- |
| 自动 | 首先通过 NPS 中转，同时尝试建立直连。直连建立后优先使用它，直连丢失时可恢复中转。 |
| 仅中转 | 只通过 NPS 中转。 |
| 仅直连 | 等待 P2P 直连。打洞失败时连接失败。 |

中转通过 Secret/P2P 的 PIPE。规则的「中转双向合计上限」由 TCP、UDP、所有连接和两个方向共享，可与独立的上行和下行限额同时生效。两端客户端各自与其普通转发共享客户端额度，服务端全局额度对同一份中转字节只计一次。额度单位为 KiB/s，零表示不限。中转按 PIPE 上转发的字节计量，包含其中的加密会话开销。直连单独统计并绕过中转限速。监听在局域网或通配地址时，能访问该监听端口的主机可以使用这条规则。

## Client links

An administrator can publish a TCP, UDP or TCP/UDP listener on NPC A and forward to a port on NPC B's `127.0.0.1`. For example, listen for TCP at `127.0.0.1:13306` on A and forward to `127.0.0.1:3306` on B. Open **Client links** in the classic UI, or choose **Client links** in the modern console's **Tunnels** filter or create form.

Each endpoint needs an upgraded NPC, its own registered client key and an encrypted core session. Use one connected node per client ID. You can save a rule while either endpoint is offline. NPS sends the rule once both endpoints are available and shows the listener state after A acknowledges the bind. Disconnecting either endpoint revokes the listener and its data path. Reconnecting provisions a fresh lease. The server rejects overlapping client listeners and detectable forwarding cycles.

| Mode | Behavior |
| --- | --- |
| Automatic | Starts over the NPS relay and attempts a direct connection in the background. Prefers direct when available and can restore relay when direct is lost. |
| Relay only | Uses only the NPS relay. |
| Direct only | Requires a direct P2P path. Connections fail if punching fails. |

Relayed traffic uses the Secret/P2P PIPE. A rule's **Combined relay rate limit** covers TCP, UDP, all connections and both directions. It works alongside separate upload and download limits. Each endpoint shares its client budget with its ordinary forwarding, and the server's global budget charges the same relay bytes once. Limits use KiB/s, with zero meaning unlimited. Relay counters measure forwarded PIPE bytes, including encrypted session overhead. Direct bytes are metered separately and bypass relay limits. A wildcard or LAN listener lets any host that can reach that socket use the link.
