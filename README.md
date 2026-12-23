# Muse Cockpit

官方 **Muse Windows 电脑桌面端（`Muse.Root`）** 多开隔离、后台协议直登、全格式代理路由、1:1 原生窗口内嵌群控与本地 AI Agent（MCP）一键连接总控台。

- **作者 X (Twitter)**：[@zhanx888](https://x.com/zhanx888)
- **作者 Telegram**：[@zhanx888](https://t.me/zhanx888)
- **Telegram 频道**：[点击订阅频道](https://t.me/+qy1p4ZKVVv5kMTI1)（https://t.me/+qy1p4ZKVVv5kMTI1）
- **Telegram 交流群**：[点击加入交流群](https://t.me/+lHmFwetfHvkzMDE1)（https://t.me/+lHmFwetfHvkzMDE1）

---

## 为什么做桌面端而不是网页端？

官方 Windows 桌面端拥有完整的本地交互与内置浏览器体验，但原生只能单开、默认走系统全局网络、也无法被外部 AI 批量调度。**Muse Cockpit** 在不改系统全局代理、不开系统开发者模式的前提下，实现多账号原生桌面端隔离并行，并向本机各类 AI 工具开放标准 MCP 控制协议。

## 开箱即用（自带完整运行内核 · 零环境配置）

项目已内置 **Muse 桌面多开运行时、Windows App Runtime 自包含运行库与多协议代理内核（`xray` + `sing-box`）**，拿到手即可直接运行，**无需提前安装官方 Muse 客户端、无需装 .NET、无需单独下载代理内核、无需开启系统开发者模式**：

1. **普通用户（便携免装版）**：在 Releases 下载便携压缩包解压，直接双击 **`MuseCockpit.exe`** 即可使用（无需安装 Node.js）。
2. **源码运行**：克隆仓库后直接双击根目录 **`一键启动.bat`**（仓库已内置 `<=40MB` 离线运行库分块，普通 `git clone` 直接拉取，无需 Git LFS，首次启动自动离线解压）。

---

## 六大核心功能与界面预览

### 1. 账号与多开
驱动真正的官方 Muse Windows 桌面端（非网页套壳），每个账号拥有独立本地数据目录与独立进程沙箱；支持一键全部后台静默启动、弹出独立窗口、左右双屏并排及一键收回后台。

![1. 账号与多开](./docs/screenshots/01-accounts.png)

### 2. 后台协议登录
输入邮箱与密码优先走加密协议直登；若触发二次验证或未设密码，自动回退发送 6 位邮箱验证码。采用两阶段隔离沙箱验真，验证通过后原子落盘，失败零残留。

![2. 后台协议登录](./docs/screenshots/02-protocol-login.png)

### 3. 全格式代理网络
单条添加与批量导入均免手选协议，自动识别 `IP:端口`、`IP:端口:账号:密码` 以及 `HTTP / HTTPS / SOCKS5 / SS / VLESS (Reality/Vision) / VMess / Trojan / Hysteria2 / TUIC` 节点与订阅链接。每个窗口独立绑定出口并校验真实公网 IP，代理未通自动拦截启动，防止暴露本地 IP。

![3. 代理网络](./docs/screenshots/03-proxy-network.png)

### 4. 批量对话与 1:1 原生内嵌操控
- **多窗口同屏预览与群发**：勾选多个账号即可并排查看 16:9 实时画面卡片、最新指令与回复摘要，支持一键批量群发消息；
- **1:1 零延迟原生内嵌**：单选或点击任意画面即 1:1 无边框嵌入原生 Muse 桌面窗口，切换零黑屏、零缩放抖动，拖动主窗口实时同步跟随。

![4. 批量对话](./docs/screenshots/04-batch-chat.png)

### 5. AI 连接（自动识别本机 Agent 一键接入 MCP）
毫秒级自动识别电脑上已安装的 **17 款主流 AI 客户端与 CLI**（`Antigravity`、`Claude Code`、`OpenAI Codex`、`ZCode`、`WorkBuddy`、`Cursor`、`Windsurf`、`Claude Desktop`、`VS Code`、`Cline`、`Roo Code`、`Trae`、`Qoder`、`Kiro`、`Gemini CLI`、`OpenCode`、`Cherry Studio`）。点击「一键连接」即可自动无损写入 MCP 配置（原配置自动备份），通过 4 个结构化资源与 36 个 MCP 工具让本地 AI 并行指挥多个 Muse 窗口。

![5. AI 连接](./docs/screenshots/05-ai-connect.png)

### 6. 双层操作日志
外层以中文清晰记录每次手动操作与外部 AI 调用动作；点开「技术详情」即可查看通信协议、耗时与脱敏后的请求/响应 JSON。

![6. 操作日志](./docs/screenshots/06-operation-logs.png)

---

## 数据安全与开源协议

- 所有本地账号目录、登录态、代理节点与日志仅保存在用户本机 `%USERPROFILE%\.muse-cockpit\`，不经过任何第三方服务器。
- 开源协议：**MIT License**

## 联系与社区交流

- **X (Twitter)**：[@zhanx888](https://x.com/zhanx888)
- **Telegram**：[@zhanx888](https://t.me/zhanx888)
- **Telegram 频道**：https://t.me/+qy1p4ZKVVv5kMTI1
- **Telegram 交流群**：https://t.me/+lHmFwetfHvkzMDE1
