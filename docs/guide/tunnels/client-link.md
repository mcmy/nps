# 客户端互联

管理员可以让客户端 A 开放一个监听端口，将收到的连接转发到客户端 B 的 `127.0.0.1` 端口。例如，在 A 的 `127.0.0.1:13306` 监听 TCP，转发到 B 的 `127.0.0.1:3306`。旧版界面从「客户端互联」打开规则列表。新版控制台在「隧道」中选择「客户端互联」模式筛选或新增。

两端需要支持客户端互联的 NPC，使用登记客户端的各自密钥和加密核心协议。每个客户端 ID 在同一时间应只有一个在线节点。离线时可先保存规则，双方上线后 NPS 向 A 下发监听配置，并在 A 确认绑定后显示「监听中」。两端任一离线时撤销监听和数据通路，重连后重新下发。同一个客户端的监听地址、端口和协议避免重叠。可侦测的转发环路会拒绝启用。

| 连接方式 | 行为 |
| --- | --- |
| 自动 | 授权后并行建立中转和直连，先用就绪的通路。直连成功后优先使用，丢失时可恢复中转。 |
| 仅中转 | 只通过 NPS 中转。 |
| 仅直连 | 等待 P2P 直连。打洞失败时连接失败。 |

自动模式下，双方可用接口的真实掩码相互覆盖时，即使公网出口不同，也可以尝试局域网直连。双方需要先完成服务端 UDP 观测和身份验证。NPS 只下发匹配的私网端点，NPC 使用同一监听端口试探并校验对端身份。指定来源地址时只使用对应的绑定。VPN 策略、无线隔离、防火墙或禁用 UDP 仍可能阻断直连。

切换在同一个加密会话中完成。现有 TCP 流可以继续传输，新流共用当前通路。UDP 保留关联，切换中在途的数据报仍可能丢失或乱序。切网后客户端重新验证通路，失败时退避重试。已撤销的监听或结束的会话需要重新建立。

建议先升级 NPS，再升级双方 NPC。排查时临时开启 debug 级别，按 `session_id` 关联三端。查看客户端 `interface report`、服务端 `udp4_lan_match` 和 `*_lan_planned`，再检查客户端 `LAN probe`、`authenticated contact`、`pinned_quic` 及 `p2p link path`。计划下发只代表允许探测，直连还需要鉴权成功并加入会话。

中转通过 Secret/P2P 的 PIPE。规则的「中转双向合计上限」由 TCP、UDP、所有连接和两个方向共享，可与独立的上行和下行限额同时生效。两端客户端各自与其普通转发共享客户端额度，服务端全局额度对同一份中转字节只计一次。额度单位为 KiB/s，零表示不限。中转按 PIPE 上转发的字节计量，包含其中的加密会话开销。直连单独统计并绕过中转限速。监听在局域网或通配地址时，能访问该监听端口的主机可以使用这条规则。

## Client links

An administrator can publish a TCP, UDP or TCP/UDP listener on NPC A and forward to a port on NPC B's `127.0.0.1`. For example, listen for TCP at `127.0.0.1:13306` on A and forward to `127.0.0.1:3306` on B. Open **Client links** in the classic UI, or choose **Client links** in the modern console's **Tunnels** filter or create form.

Each endpoint needs an upgraded NPC, its own registered client key and an encrypted core session. Use one connected node per client ID. You can save a rule while either endpoint is offline. NPS sends the rule once both endpoints are available and shows the listener state after A acknowledges the bind. Disconnecting either endpoint revokes the listener and its data path. Reconnecting provisions a fresh lease. The server rejects overlapping client listeners and detectable forwarding cycles.

| Mode | Behavior |
| --- | --- |
| Automatic | Starts direct and relay setup together after authorization. Uses the first available path, prefers direct once available and restores relay if direct fails. |
| Relay only | Uses only the NPS relay. |
| Direct only | Requires a direct P2P path. Connections fail if punching fails. |

Upgrade NPS first, then both NPCs. Different public exits can still share a LAN. The coordinator checks both interface masks and the observed primary sockets. A wildcard socket can receive on multiple interfaces. An explicit bind limits candidates to its address. VPN policy, wireless isolation and firewalls may still block UDP.

Existing TCP streams and new streams share the nested session as it changes paths. UDP associations can survive the switch, but packets in flight may be lost or reordered. Revocation or session termination requires a fresh connection. For diagnostics, enable debug logging temporarily and compare the interface reports, `udp4_lan_match`, planned targets, authenticated contact and pinned QUIC result.

Relayed traffic uses the Secret/P2P PIPE. A rule's **Combined relay rate limit** covers TCP, UDP, all connections and both directions. It works alongside separate upload and download limits. Each endpoint shares its client budget with its ordinary forwarding, and the server's global budget charges the same relay bytes once. Limits use KiB/s, with zero meaning unlimited. Relay counters measure forwarded PIPE bytes, including encrypted session overhead. Direct bytes are metered separately and bypass relay limits. A wildcard or LAN listener lets any host that can reach that socket use the link.
