# Muse Cockpit

**Muse Cockpit** 是专为 **官方 Muse Windows 电脑桌面端（`Muse.Root` 原生客户端，非网页套壳）** 打造的多账号沙箱隔离、独立代理路由、1:1 原生窗口内嵌操控与 **AI Agent（MCP）批量调度总控台**。

官方 Windows 桌面端具备完整的本地交互、内置远程浏览器与桌面端原生本地节点（`Muse.Node` / `Computer Use`）能力，但原生客户端限制了单实例运行、默认跟随系统全局网络、且缺乏供外部 AI 工具批量调度的结构化接口。Muse Cockpit 在**不修改系统全局代理、无需开启 Windows 开发者模式、无需安装任何额外运行环境**的前提下，实现了多账号原生桌面端进程级隔离并行，并通过标准 **Model Context Protocol (MCP)** 将全部窗口编排、协议登录、代理解析、对话收发、本地文件直传与电脑操控权限完整开放给本机所有主流 AI 客户端与 CLI 工具。

- **作者 X (Twitter)**：[@zhanx888](https://x.com/zhanx888)
- **作者 Telegram**：[@zhanx888](https://t.me/zhanx888)
- **Telegram 频道**：[点击订阅频道](https://t.me/+qy1p4ZKVVv5kMTI1)（https://t.me/+qy1p4ZKVVv5kMTI1）
- **Telegram 交流群**：[点击加入交流群](https://t.me/+lHmFwetfHvkzMDE1)（https://t.me/+lHmFwetfHvkzMDE1）

---

## 核心特性概览

- **真·原生桌面端进程级多开**：直接驱动官方 `Muse.Root` 桌面端内核，每个实例拥有完全独立的本地数据目录、DPAPI 加密凭证沙箱、WebView2 实例与独立调试/控制通道，多账号并行互不干扰。
- **零环境依赖，开箱即用**：内置自包含多开运行时、Windows App Runtime（免装微软商店框架包）与多协议代理核心（`xray` + `sing-box`）。无需提前安装官方 Muse 客户端、无需安装 .NET、无需手动配置代理核心。
- **两阶段后台协议直登**：支持优先加密密码直登，遇到二次验证（2FA）或免密账号自动回退 6 位邮箱验证码；在独立临时沙箱完成 Win32 `NCryptUnprotectSecret` 令牌解密验真后再原子落盘，失败零污染。
- **全协议免选择代理隔离与防泄漏**：单条或批量粘贴即可自动握手识别 `IP:端口:账号:密码`、`HTTP/HTTPS`、`SOCKS5/4`、`SS`、`VLESS (Reality/Vision)`、`VMess`、`Trojan`、`Hysteria2`、`TUIC` 及 Base64 订阅；同时绑定 WebView2 与 C# 原生 `HttpClient` / `Muse.Node` 代理通道，启动前强制校验真实公网出口 IP，未连通自动阻断启动。
- **多窗口 16:9 实时预览群发 + 1:1 零延迟原生内嵌**：多选账号同屏展示进程内极速内存抓帧画面与最新回复摘要，支持一键群发消息与批量发文件；单选账号即 1:1 满尺寸无边框嵌入原生桌面窗口，基于 `alpha=0` 分层透明热交换链常驻与 Win32 `SetWinEventHook` 1000Hz 锁相跟随，切换零黑屏、零缩放抖动、拖动主窗口零延迟刚体同步。
- **人工 / 拖拽 / MCP 本地文件与文件夹直传**：支持单窗口或多窗口批量选择本地文件、直接上传整个本地文件夹（后台自动打包 `.zip`）或拖拽文件直传；上传后的文件在 Muse 对话沙箱与 Muse 内置浏览器中立即可用。
- **原生本地电脑操控（Computer Use）Agent 权限独立管控**：支持按实例动态开启或隔离官方桌面端的本地电脑操控、本地文件系统读写与本地脚本执行权限。
- **深度 MCP 生态集成（4 个结构化资源 + 39 个模块化工具）**：毫秒级自动识别本机已安装的 17 款主流 AI 工具并一键无损写入配置，支持同步盯盘回传、权限审批弹窗秒级拦截唤醒与多窗口异步事件监听。

---

## 快速开始（免配置运行）

### 方式一：独立便携免装版（推荐普通用户，零依赖）
从 Releases 下载 `MuseCockpit-Windows-x64-Portable.zip` 并解压，直接双击 **`MuseCockpit.exe`** 即可启动（无需安装 Node.js、无需安装官方客户端）。

### 方式二：克隆源码仓库直接运行
仓库已在 `resources/bundled-assets/` 目录中内置离线运行库分块（无需配置 Git LFS，普通克隆即可完整拉取）：
1. 直接双击仓库根目录下的 **`一键启动.bat`**（首次启动约 `1.6 秒` 自动完成内置运行库离线解压并拉起桌面控制台）；
2. 或通过命令行启动：
   ```bash
   npm install
   npm start
   ```
3. 如需自行打包独立便携目录，可执行：`npm run build:portable`。

---

## MCP（Model Context Protocol）与 AI Agent 深度协同架构

MCP 是 Muse Cockpit 最核心的自动化底座。通过将所有原生 Muse 桌面端实例抽象为**纯结构化 JSON 状态资源**与**39 个原子化控制工具**，任何支持 MCP 的本地 AI（如 Antigravity、Claude Code、Codex、Cursor 等）都能像资深操作员一样同时调度十几个不同代理环境的 Muse 桌面端并行工作，彻底告别低效脆弱的“全屏截图 + OCR 猜坐标”方案。

![5. AI 连接](./docs/screenshots/05-ai-connect.png)

### 1. 双协议本地 MCP 网关（Streamable HTTP + Stdio）
控制台启动后会自动在本地回环地址开启双通道 MCP 服务：
- **Streamable HTTP 通道**：默认监听 `http://127.0.0.1:18990/mcp`（若端口被外部程序占用会自动顺延避让并写入 `gateway-port.json`），适合支持 HTTP MCP 的客户端及多 Agent 并发接入。
- **零依赖 Stdio 通道**：入口为 `src/mcp/stdio-server.js`（便携版提供 `muse-cockpit-mcp.cmd`，在未安装 Node.js 的机器上自动通过 `ELECTRON_RUN_AS_NODE=1` 驱动）。当 GUI 控制台在线时，Stdio 请求会自动桥接至 GUI 网关，使外部 AI 的每一步操作都实时呈现在控制台「操作日志」面板中；当 GUI 未打开时，Stdio 服务也能独立无头接管所有实例操作。

### 2. 毫秒级自动识别本机 17 款 AI 工具与无损一键接入
「AI 连接」模块采用纯内存环境变量与配置树探测（**0 子进程派生**，全量冷扫描仅 `~50ms`，热刷新仅 `~3ms`），自动识别电脑上已安装的 **17 款主流 AI 客户端与 CLI**：

| 类别 | 支持自动识别与一键配置写入的 AI 工具 |
| :--- | :--- |
| **桌面 AI IDE / 编辑器** | `Antigravity`、`Cursor`、`Windsurf`、`VS Code (GitHub Copilot MCP)`、`Trae`、`Qoder`、`Kiro`、`ZCode` |
| **终端 AI Agent CLI** | `Claude Code`、`OpenAI Codex`、`Gemini CLI`、`OpenCode` |
| **桌面客户端与独立插件** | `Claude Desktop`、`WorkBuddy`、`Cherry Studio`、`Cline`、`Roo Code` |

- **自适应多格式无损合并**：自动适配不同工具的专有配置规范（如标准 `mcpServers` JSON、VS Code 的 `servers` 结构、ZCode 的嵌套 `mcp.servers`、OpenCode 的 `type: "local"` 数组命令，以及 **OpenAI Codex 的 `config.toml` `[mcp_servers.muse-cockpit]` 区块**）。
- **自动备份与一键还原**：每次修改第三方 AI 工具配置文件前，自动将原文件按时间戳备份至 `%USERPROFILE%\.muse-cockpit\agent-config-backups\`；点击「断开」仅精准移除 `muse-cockpit` 节点，绝不破坏用户的其他 MCP 服务配置。

### 3. 纯结构化状态感知（4 个 MCP Resources）
外部 AI 连接后无需盲猜状态，可直接读取以下 4 个结构化 JSON 资源（或调用 `muse_get_console_state`）：
- `cockpit://state`：一次性返回控制台 5 大业务域的完整实时快照（实例列表、登录态、代理连通性、就绪对话会话、最近审计日志与工具速查表）。
- `cockpit://accounts`：所有账号实例的 DPAPI 凭证验真状态（`signed_in` / `saved_ready` / `welcome_sign_in`）、`vmId`、窗口模式（`hidden` / `embedded` / `desktop`）、代理绑定、公网出口 IP 与本地电脑 Agent 权限标记。
- `cockpit://proxies`：代理路由池内所有线路的自动识别协议类型、健康度、出口国家/地区与实测延迟。
- `cockpit://guide`：面向 AI 模型的最佳调用工作流映射表。

### 4. 智能盯盘、审批弹窗拦截与零轮询多实例事件唤醒（`muse_wait_events`）
针对 Muse 执行长耗时任务（尤其是驱动内置远程浏览器进行多步网页交互、上传文件、执行脚本）的真实场景，MCP 控制器内置了完整的状态机：
- **长任务防提前截断**：精准识别 Muse 文本流式输出、内置浏览器活跃执行态（`browser_working`）与后台预热唤醒，不会在 Muse 刚回复一句“正在打开浏览器处理...”的过渡语时就过早截断返回，而是持续跟踪直至任务真正落定并输出最终结果。
- **权限审批卡片秒级透传（`approval_required`）**：当 Muse 在执行敏感动作（如向外部站点上传文件、执行终端操作）暂停并弹出审批卡片（如 `允许一次`、`始终允许上传到此站点`、`批准`）时，MCP 工具**不会傻等至超时**，而是在 1 秒内立即返回：
  ```json
  {
    "ok": true,
    "id": "desktop-us-1",
    "status": "approval_required",
    "requiresAction": true,
    "pendingButtons": ["允许一次", "始终允许上传到此站点"],
    "partialReply": "..."
  }
  ```
  主控 AI 只需紧接着调用一次 `muse_click_button({ instance_id: "desktop-us-1", button_text: "始终允许上传到此站点" })` 即可远程放行，随后继续等待完成。
- **多窗口并发零轮询唤醒**：主控 AI 可以 `wait_for_reply: false` 向 5 个或 10 个 Muse 实例同时派发不同任务或上传不同文件，然后仅调用一次 `muse_wait_events({ instance_ids: [...], mode: "any" | "all" })`。网关在后台以纯本地轻量探针统一监听，任一窗口（`any`）或全部窗口（`all`）完成任务或遇到审批按钮时立即唤醒主控 AI，实现 **0 Token 轮询消耗**。

### 5. 全部 39 个模块化 MCP 工具完整清单

#### （1）全局状态与多开运行时（3 个）
| 工具名称 | 功能说明 |
| :--- | :--- |
| `muse_get_console_state` | **推荐首选调用**。一次性获取所有账号、协议登录流、代理池、就绪会话与最近操作日志的完整 JSON 状态。 |
| `muse_runtime_status` | 查询内置或本机 Muse 桌面端多开运行时、WinAppSDK 与桥接内核（`bridgeVer`）就绪状态。 |
| `muse_build_runtime` | 从内置离线包或官方安装包构建/刷新免开发者模式的多开桌面运行时。 |

#### （2）账号沙箱、多开生命周期与窗口编排（10 个）
| 工具名称 | 功能说明 |
| :--- | :--- |
| `muse_list_instances` | 按筛选条件（`all` / `saved_login` / `running`）列出实例详细状态、出口 IP 与本地权限标记。 |
| `muse_create_instance` | 创建拥有独立本地数据目录与专属代理绑定的新 Muse 桌面端账号实例。 |
| `muse_update_instance` | 修改指定实例的显示名称、账号邮箱备注或绑定的代理线路。 |
| `muse_set_default_account` | 将指定已登录实例设为默认主账号（可选立即拉起窗口）。 |
| `muse_delete_instance` | 停止并删除指定账号实例（可选是否清理其本地独立沙箱目录）。 |
| `muse_launch_instance` | 先校验绑定代理的真实出口 IP（不通则阻断防泄漏），通过后启动原生 Muse 桌面端（支持后台静默或弹出独立窗口）。 |
| `muse_stop_instance` | 安全停止指定运行中的 Muse 桌面端实例。 |
| `muse_window_display` | 切换原生窗口显示形态：`popup`（弹出桌面）、`hide`（收回后台热备）、`hide_all`、`tile_side_by_side`、`tile_grid`。 |
| `muse_tile_windows` | 将所有运行中的原生 Muse 桌面窗口自动左右双屏并排或四宫格居中平铺。 |
| `muse_focus_window` | 唤醒并将指定 Muse 原生桌面窗口置顶激活。 |

#### （3）原生本地电脑操控与文件 Agent 权限管控（2 个）
| 工具名称 | 功能说明 |
| :--- | :--- |
| `muse_set_local_agent` | 按实例开启或关闭官方桌面端原生 **本地电脑操控（Computer Use）、本地文件读写与脚本执行 Agent 权限**（落盘持久化并向运行窗口实时热推送，开启时自动解除后台未聚焦挂起限制）。 |
| `muse_get_local_agent` | 查询指定实例当前的本地电脑操控、文件读写与脚本权限状态。 |

#### （4）后台无头协议登录与快照管理（7 个）
| 工具名称 | 功能说明 |
| :--- | :--- |
| `muse_protocol_login` | **智能两阶段协议直登**：提供密码时优先走加密协议直登；若触发二次验证或未填密码，自动发送邮箱验证码并返回 `flowId`。 |
| `muse_protocol_send_otp` | 后台纯协议向目标邮箱请求发送 6 位登录验证码，返回 `flowId`。 |
| `muse_protocol_confirm_otp` | 提交 `flow_id` 与 6 位 `otp_code`，在隔离沙箱完成 DPAPI 凭证落盘与解密验真后自动入库并可选直接启动。 |
| `muse_native_auth` | 驱动运行中窗口的原生 WinUI 登录流动作（`start_login` / `submit_email` / `submit_otp` / `use_password` / `submit_password`）。 |
| `muse_list_snapshots` | 查看已显式备份的账号登录凭证快照列表。 |
| `muse_save_snapshot` | 从已登录实例提取加密凭证保存为命名快照备份。 |
| `muse_apply_snapshot` | 将已保存的登录态快照一键还原至目标实例沙箱。 |

#### （5）全格式代理网络与出口验真（7 个）
| 工具名称 | 功能说明 |
| :--- | :--- |
| `muse_proxy_list` | 列出代理路由池内全部线路、自动识别出的协议类型、出口国家与延迟。 |
| `muse_proxy_import` | 单条或批量导入任意格式代理（`ip:port:user:pass` / `HTTP` / `SOCKS5` / `SS` / `VLESS` / `VMess` / `Trojan` / `Hy2` / `TUIC` / 订阅），自动识别协议并测速验真。 |
| `muse_proxy_update` | 修改已有代理线路的名称、主机、端口、账号密码或原始链接。 |
| `muse_proxy_test` | 测试单条或并发测试全部代理线路的连通性、真实公网出口 IP 与毫秒级延迟。 |
| `muse_proxy_delete` | 从代理池移除指定线路。 |
| `muse_check_proxy` | 实时复测指定账号实例当前绑定线路的真实出口 IP。 |
| `muse_manage_proxies` | 聚合式代理池管理接口（支持 `list` / `add` / `import_batch` / `test` / `update` / `delete`）。 |

#### （6）对话群控、本地文件/文件夹直传、事件唤醒与底层输入（10 个）
| 工具名称 | 功能说明 |
| :--- | :--- |
| `muse_send_message` | 向指定实例发送消息或复杂多步任务（自动跳过远程浏览器 `1×1` 隐形框、自动重试网络抖动、自动盯盘返回完整回复或审批提醒）。 |
| `muse_broadcast_message` | 向多个或全部运行中的 Muse 实例并发群发指令并汇总各自回复。 |
| `muse_upload_files` | **本地文件 / 文件夹内核级直传**：支持传入一个或多个本地文件路径（若传入本地文件夹路径则自动打包为 `.zip`），通过特权 CDP `DOM.setFileInputFiles` 零弹窗直接上传至单个（`instance_id`）或多个（`instance_ids`）Muse 实例并附带指令；上传后在 Muse 对话与内置浏览器中均可直接使用。 |
| `muse_wait_events` | **零轮询异步事件监听器**：并发派发异步长任务后调用一次，任一（`any`）或全部（`all`）目标窗口完成任务或弹出确认按钮时秒级唤醒返回。 |
| `muse_read_conversation` | 读取指定实例的结构化历史对话轮次（`[{ role, text }]`）、当前可见操作按钮与待审批按钮。 |
| `muse_new_chat` | 在指定实例中一键开启全新对话或新旁聊线程。 |
| `muse_click_button` | 按按钮文本标签精准点击 Muse 界面内的交互或审批按钮（如 `允许一次`、`始终允许上传到此站点`、`完成`、`重试`）。 |
| `muse_get_session` | 实时探测运行中实例的输入框挂载状态、生成中状态与云端 `vm_id` 会话健康度。 |
| `muse_screenshot` | 对指定实例执行进程内 `PrintWindow` 高速无遮挡抓图（即使窗口处于后台静默隐藏态也能抓出完整高清 PNG）。 |
| `muse_remote_input` | 向指定实例派发底层归一化坐标鼠标点击、双击、滚轮、按键或文本输入事件。 |

### 6. 典型外部 AI 自动化调度流程示例

当你在 Claude Code、Codex、Cursor 或 Antigravity 中连接 Muse Cockpit 后，只需用自然语言下达目标，主控 AI 即可自动编排如下闭环：
1. **全局盘点**：调用 `muse_get_console_state` 确认 `1号-美国`（`US` 独立出口）与 `2号-日本`（`JP` 独立出口）均在线且登录态有效；
2. **并发投递文件与长任务**：调用 `muse_upload_files` 将本地构建产物、截图或代码目录直接并发上传至多个 Muse 实例，并以 `wait_for_reply: false` 异步下发各自的任务指令；
3. **零轮询值守与自动过审**：调用 `muse_wait_events({ mode: "any" })`；若某窗口弹出浏览器上传或动作审批卡片，主控 AI 被即时唤醒并调用 `muse_click_button` 点击允许；
4. **结果汇总**：再次调用 `muse_wait_events({ mode: "all" })` 收集所有实例的最终执行结果并生成汇总报告。

---

## 六大核心控制台模块详解

### 1. 账号与多开
统一管理所有隔离的官方 Muse 桌面端账号环境。顶部实时统计全部账号、已验真登录账号、运行中窗口与代理线路数；每张实例卡片清晰展示绑定邮箱、实测出口 IP 与国家/地区、代理协议以及**本地电脑 Agent 权限状态**（支持在「纯云端沙箱隔离」与「开启本地文件读写 / 电脑操控权限」之间一键切换）；支持一键全部后台静默启动、弹出独立桌面窗口、双屏并排与一键收回后台。

![1. 账号与多开](./docs/screenshots/01-accounts.png)

### 2. 后台协议登录
无需逐个弹出窗口手工点按登录。填写邮箱与密码后优先执行加密协议直登；若账号开启了双重验证或未设置密码，系统自动无缝回退触发邮箱 6 位验证码流程。底层通过两阶段独立临时沙箱完成令牌协商与 Win32 DPAPI 解密校验，确认包含有效会话凭证后才原子写入正式实例目录，杜绝半成品脏数据。

![2. 后台协议登录](./docs/screenshots/02-protocol-login.png)

### 3. 全格式代理网络
彻底省去手工区分协议与拆解链接的繁琐步骤。无论是单条添加还是多行批量粘贴，解析器均自动识别 `IP:端口`、`IP:端口:账号:密码`、`HTTP/HTTPS`、`SOCKS5/SOCKS4`、`Shadowsocks (SS)`、`VLESS (Reality / XTLS-Vision)`、`VMess`、`Trojan`、`Hysteria2`、`TUIC` 以及 Base64 订阅内容，在本地自动构建独立免密转发端口并并发测速校验真实出口 IP。

![3. 代理网络](./docs/screenshots/03-proxy-network.png)

### 4. 批量对话与 1:1 原生内嵌操控
- **多选同屏 16:9 实时预览与批量群发/传文件**：勾选两个及以上账号时，下方并排展示各窗口的高清 16:9 实时画面卡片与最新指令/回复摘要；中部群发栏支持一键群发文字、多选上传本地文件、整个文件夹自动打包上传以及直接将文件拖入栏内批量下发。
- **单选 1:1 零延迟原生内嵌**：单选任意账号或点击预览画面，即将真正的官方 Muse 桌面端窗口 1:1 无边框嵌入工作区，顶部工具栏支持快捷上传本地文件/文件夹、拖拽直传与实时切换本地电脑权限；底层采用主显示器原位分层透明热备与内核级窗口位置钩子，切换瞬间亮屏无黑框，拖动控制台窗口严丝合缝零滞后。

![4. 批量对话](./docs/screenshots/04-batch-chat.png)

### 5. AI 连接
打开即以毫秒级速度扫描本机已安装的 17 款 AI 客户端与命令行工具，支持单款一键连接/断开、「一键连接全部已装 AI」以及一键复制标准 Stdio / Streamable HTTP 配置片段与命令行注册指令。

![5. AI 连接](./docs/screenshots/05-ai-connect.png)

### 6. 双层操作日志
兼顾直观可读性与工程可调试性：外层以通俗直白的简体中文记录每一次界面手动点击与外部 AI MCP 调用的具体动作及耗时；点击右侧「技术详情」即可展开查看通道来源（`ui` / `http-mcp` / `stdio-mcp`）以及自动脱敏后的完整 JSON 请求参数与响应载荷，支持按账号、登录、代理、对话与错误分类筛选。

![6. 操作日志](./docs/screenshots/06-operation-logs.png)

---

## 目录结构

```text
muse-cockpit/
├── 一键启动.bat                    # 源码克隆后双击即可自动初始化内置组件并启动桌面控制台
├── docs/screenshots/              # 六大核心模块界面预览截图
├── resources/
│   └── bundled-assets/            # <=20MB 离线内置运行库与多协议代理核心分块（首次启动自动静默解压）
├── src/
│   ├── native/MuseHost.cs         # C# 原生宿主(v27)、热交换链无边框内嵌、WinEventHook 刚体跟随、代理绑定与无头协议引擎
│   ├── core/
│   │   ├── bundled-assets.js      # 离线分块资源校验与首次自动解压器
│   │   ├── runtime-builder.js     # 免框架自包含多开运行时构建与 ECMA-335 补丁引擎
│   │   ├── protocol-auth.js       # 两阶段隔离沙箱协议登录引擎（密码直登 + 自动验证码回退）
│   │   ├── proxy-relay.js         # 全协议自动握手识别与本地隔离代理转发池（xray + sing-box）
│   │   ├── instance-manager.js    # 多实例生命周期、单飞内嵌状态机与原生本地电脑 Agent 权限控制器
│   │   ├── chat-controller.js     # 对话群控、CDP 本地文件/文件夹直传、远程浏览器长任务跟踪与零轮询唤醒引擎
│   │   ├── gateway-server.js      # 本地自动端口避让 HTTP / Streamable MCP 网关
│   │   ├── client-injector.js     # 17 款本机 AI 工具毫秒级自动识别与无损配置注入器
│   │   └── audit-logger.js        # 双层简体中文摘要与脱敏 JSON 技术审计日志器
│   ├── mcp/                       # 4 个结构化资源 + 39 个模块化 MCP 工具分发器与 Stdio 服务
│   ├── main/                      # Electron 主进程（多 DPI 坐标映射、文件选择器与拖拽路径桥接）
│   ├── renderer/                  # 原生暗色控制台前端界面
│   └── cli/                       # 命令行控制入口
└── scripts/
    ├── build-portable.js          # 一键构建自带完整运行环境的 Windows x64 独立便携版
    └── pack-bundled-assets.js     # 生成 <=20MB 免 Git LFS 离线运行库分块包
```

---

## 数据安全与开源许可

- **本地数据完全隔离**：所有账号沙箱目录、加密登录凭证、代理节点配置与操作日志均仅保存在用户本机 `%USERPROFILE%\.muse-cockpit\` 目录下，与项目代码完全分离，不经过任何第三方服务器。
- **开源协议**：本项目基于 [MIT License](./LICENSE) 开源。

---

## 社区与交流

问题反馈、功能建议与使用交流：

- **X (Twitter)**：[@zhanx888](https://x.com/zhanx888)
- **Telegram**：[@zhanx888](https://t.me/zhanx888)
- **Telegram 频道**：[点击订阅频道](https://t.me/+qy1p4ZKVVv5kMTI1)
- **Telegram 交流群**：[点击加入交流群](https://t.me/+lHmFwetfHvkzMDE1)
