# 管理界面功能对照

`web_ui=modern` 是默认值，`web_ui=legacy` 恢复旧版。重载配置后，管理监听和单独的 IP 登记监听一起切换。新版在管理根路径和 `/console` 提供 React 界面，旧版提供原有页面和资源。带 `web_base_url` 时管理路径加此前缀。独立 IP 登记监听和 `bridge://ipreg` 不加管理前缀。

两种模式的业务请求使用当前 NPS 的会话和权限校验。旧版样式、语言包、脚本、渲染端点和新版构建产物分别按模式提供。PoW 运算、WebAuthn 浏览器操作、安装命令计算和标识图属于共用资源，放在 `web/static/shared`。发布包和镜像包含两套界面。

## 用户操作

| 旧版入口和操作 | 新版入口和请求 | 条件和证据 |
| --- | --- | --- |
| 登录，用户名密码、客户端验证密钥、TOTP、验证码、PoW、首次设置提示、退出 | 登录页和右上角退出。密码及注册提交用现有 RSA 登录负载、登录随机数及时间戳协议。使用 `/api/v1/login/verify`、`/api/v1/login/logout` 和共用 PoW worker | 共用认证、来源 ACL 和封禁规则。浏览器跑通密码和强制 PoW。TOTP、验证码和验证密钥组合由既有服务测试覆盖，未逐一在浏览器执行 |
| 用户自注册、IP 登记，预填密钥、验证码、时长、结果状态 | 登录页「没有账号？立即注册」和「登记访问 IP」，独立登记页由同一套选中 UI 渲染。调用 `login/register`、`ip/register` | 注册入口遵守 `allow_user_register`，登录遵守 `allow_user_login`，登记时长由服务端限制。浏览器检查两种登记页和旧版注册 |
| 登录或绑定 Passkey，查看、移除和退出 | 两种模式的登录页及「安全密钥」，共用 `/api/v1/auth/passkeys/*` | 仅当前有效会话账户可绑定、列表、删除。虚拟认证器在两种配置间双向使用同一凭据。Go 测试覆盖来源、RP ID、用户验证、跨会话、重放、移除和持久化 |
| 管理仪表盘的桥接端口、客户端和隧道规模、流量、运行时间、系统采样、暂停及刷新 | 「运行概览」，使用 `/auth/page/index/index` 的 JSON。普通用户显示连接信息，管理员显示运行指标 | 系统采样遵守 `system_info_display`。浏览器经过两种角色的登录后首页 |
| 仪表盘的流量整形状态、重载、更新服务端 | 「运行概览」的流量整形面板和操作栏，调用 `index/reloadshaping`、`index/updateserver` | 管理员和相应服务端配置条件。未执行在线更新或外部下载 |
| 客户端列表，搜索、排序、分页、列显隐、实时状态、查看详情、运行连接、跨到隧道和域名、Ping | 「客户端」列表和详情，调用 `client/list`、`client/getclient`、`client/pingclient`。通过客户端 ID 进入对应的隧道和域名列表 | 用户只见作用域内客户端。浏览器检查创建、列表、编辑；无真实在线客户端，连接状态、Ping 和远程升级未在浏览器核验 |
| 客户端新增、编辑、删除、启停、断开、升级、清流量和各类配额 | 「客户端」工具栏、行操作和详情。调用原 `client/add`、`edit`、`del`、`changestatus`、`kick`、`update`、`clear` | 创建和编辑表单覆盖原模板设置，包括压缩、加密、整形、上下行调度、连接配置、ACL、登记密钥、时间和流量限制、Web 登录和 TOTP。各业务权限由服务端判定。浏览器检查新增和编辑，字段映射由 `test:fields` 检查 |
| 客户端连接命令、Secret 隧道访客命令、二维码和 TOTP 二维码 | 列表「连接命令」进入原生编辑器，JSON 页面模型提供启动参数，保存走 `client/savelaunch` 或 `index/savelaunch`。客户端二维码走 `client/qr` | 保留连接路径、载体、排序、传输选项、访问绑定、多路调度、命名和单行、多行、JSONC、Base64 输出。浏览器检查 NPC 镜像默认值及覆盖。系统端 Docker 命令在两套界面的「安装命令」，默认 `ghcr.io/mcmy/nps-server`。NPC 默认 `ghcr.io/mcmy/nps-client` |
| TCP、UDP、混合代理、旧 HTTP/SOCKS5 代理、Secret/P2P、HTTP 代理入口、虚拟服务及按客户端查看 | 「隧道」模式、客户端过滤、列表和详情，调用 `index/gettunnel` 和 `index/getonetunnel` | 管理员默认显示 TCP，指定客户端后可查询该客户端全部模式。只读虚拟服务走现有运行时列表。浏览器创建 TCP 隧道并验证列表 |
| 隧道新增、编辑、另存、启停、批处理、删除、清流量、清限制及混合代理开关 | 「隧道」工具栏、行操作、原生表单和详情。调用 `index/add`、`edit`、`start`、`stop`、`del`、`clear` | 现有端口范围、所有权、本地代理、连接数、方向速率、代理协议、目标 ACL 和健康检查由服务端校验。浏览器通过 TCP 新增，未逐模式操作 |
| 域名列表、搜索、客户端范围、在线和启用过滤、排序、分页、详情及批量操作 | 「域名代理」工具栏和行操作，通过 `index/hostlist`、`gethost`、`starthost`、`stophost`、`clearhost`、`delhost` | 浏览器通过新增后列表与路由测试。连接状态筛选需要实际在线客户端才能观察状态变化 |
| 域名新增、编辑、另存，TLS、证书、头改写、路径及继承、健康检查、ACL、配额 | 「域名代理」原生表单，调用 `index/addhost` 和 `index/edithost`。证书复用 `index/certsuggestion`，路径预览 `index/hostpreview` | 表单映射检查覆盖共有字段。新版提供站点、目录、精确路径、正则及原始规则和改写模板。版本之间共用路由解析与保存规则。浏览器通过一条 HTTP 域名创建，未发起证书申请 |
| 域名命中试验、站点顺序、候选原因、匹配捕获、改写、正则移动和继承排除 | 「路由命中测试」和行「路由」，调用 `index/hostmatch`、`hostmove`、`hostexclude` | 其他账户条目仍由后端隐藏详情。浏览器执行命中测试，移动和排除由现有 Go 测试覆盖 |
| 全局黑白名单、优先级、全局速率和最大连接数、配置重载、Geo 数据、配置导入导出 | 「全局设置」，读取 `/auth/page/global/index` JSON，调用 `global/save`、`reload`、`updategeo`、`export`、`import` | 管理权限。浏览器执行保存和下载，重载和导入有 Go 测试，未下载或刷新在线 Geo 数据 |
| 封禁记录和搜索，单条、全部解除、清理过期 | 「封禁列表」，调用 `global/banlist`、`unban`、`unbanall`、`banclean` | 仅管理权限；保留原接口测试 |
| 中英文，主题，菜单，重置页面偏好、帮助 | 工具栏和页面列选择。帮助内提供 NPS 安装命令和文档链接 | 浏览器执行两种命令生成器操作。新版与旧版各自保留界面控制和资源 |

## 复核命令

```bash
npm ci --prefix web/console
npm run build --prefix web/console
npm run test:fields --prefix web/console
go build -o /tmp/nps-console-test ./cmd/nps
CHROME_PATH=/path/to/chrome npm run test:browser --prefix web/console -- /tmp/nps-console-test
go test ./... -count=1 -timeout 400s
go test ./web/... ./lib/file ./server -race -count=1 -timeout 500s
GOOS=windows go vet ./...
```

浏览器测试在临时目录使用本机回环地址及 Chromium 虚拟认证器，关闭远程服务端更新。切换配置时使用同一份临时数据库和实例密钥，浏览器断言未选中界面的入口与资源不可访问，并记录资源请求。真实系统凭据提供方、实体 FIDO2 密钥、独立 TLS 反向代理、移动浏览器、实际发布和运行中的在线升级不在这次浏览器验收范围内。

在 macOS arm64、Go 1.27.4 和本机 Chrome 上运行了 TypeScript 构建、字段映射、浏览器测试、全量 Go 测试、Web/存储/服务端竞态测试以及本机和 Windows 目标的 Go vet。归档目录检查列出了新版 HTML 和 JS/CSS、旧版登录模板、共用的 Passkey、PoW 和命令生成资源。
