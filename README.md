# Agent HUD for Gemini (Chrome Extension + Native Messaging Bridge)

将 Google Gemini 网页版 (`https://gemini.google.com/*`) 接入 Agent HUD 标准 `custom-gemini` 插件系统的 Manifest V3 Chrome 扩展与本地 Native Messaging 桥接器（**完全无端口 / Port-Free**，通过 Chrome Native Messaging + Unix Domain Socket 双向通信）。

A production-ready Manifest V3 Chrome extension and zero-dependency Node.js Native Messaging host that connects Google Gemini Web (`https://gemini.google.com/*`) to Agent HUD's standard `custom-gemini` custom agent bridge without opening any TCP/HTTP ports.

---

## 架构 / Architecture

```text
Gemini Web Tab (https://gemini.google.com/*)
  └─ extension/content/gemini-adapter.js  (DOM observer + Quill composer + /usage parser)
       ↕ chrome.runtime messaging
  └─ extension/background.js              (MV3 service worker, chrome.storage.session, chrome.alarms)
       ↕ Chrome Native Messaging (stdin/stdout, 4-byte LE length-prefixed JSON)
  └─ host/bridge.mjs                      (Zero-dependency Node.js >=20)
       ├─→ <agent-hud-data-dir>/custom-bridge.sock   (Protocol v1 NDJSON bidirectional bridge)
       ├─→ fallback: ~/.agent-hud/bin/agent-hud hook custom-gemini (upstream events when socket offline)
       └─→ ~/.agent-hud/bridges/gemini-ctl.sock      (local CLI testing via scripts/ctl.mjs)
```

---

## 快速安装 / Quick Install

### 1. 加载 Chrome 扩展 / Load the Chrome Extension

1. 打开 `chrome://extensions` 并开启右上角 **开发者模式 (Developer mode)**。
2. 点击 **加载已解压的扩展程序 (Load unpacked)**，选择本仓库下的 `extension/` 目录。
3. 复制扩展卡片上显示的 **Extension ID**（32 位 `a-p` 小写字母）。

### 2. 安装 Native Messaging Host 并注册 `custom-gemini` / Install Host & Register

需要 Node.js >= 20：

```bash
./scripts/install.sh <YOUR_CHROME_EXTENSION_ID>
```

脚本会自动完成：
- 生成 `host/run-bridge.sh`（固定当前 `node` 绝对路径，避免 Chrome 精简 `PATH` 导致找不到 `node`）。
- 写入 `app.agenthud.gemini.json` 到 Chrome（以及本机已安装的 Chromium / Canary / Brave / Edge / Arc）的 `NativeMessagingHosts` 目录。
- 在 Agent HUD 数据目录的 `custom-agents.json` 中注册 `"custom-gemini": "Gemini"`（不覆盖已有项）。

### 3. 验证连接 / Verify

1. 在 `chrome://extensions` 点击本扩展的刷新图标。
2. 打开或刷新任意 `https://gemini.google.com/app` 标签页。
3. 点击浏览器工具栏上的 **Agent HUD for Gemini** 图标，点击 **Test Ping** 与 **Sync Quota**。

---

## 命令行调试 / CLI Testing (`scripts/ctl.mjs`)

无需 Agent HUD 桌面端运行，也可直接通过本地控制套接字测试双向控制：

```bash
# 查看桥接状态 / Check bridge & Agent HUD socket status
node scripts/ctl.mjs status

# 发送消息到当前或指定会话 / Send a message
node scripts/ctl.mjs send "Summarize this repo" --session <conversation_id>

# 打开新对话并发送初始提示 / Start a new Gemini session
node scripts/ctl.mjs start "Hello Gemini"

# 中断当前流式回复 / Interrupt active streaming response
node scripts/ctl.mjs interrupt

# 聚焦 Gemini 标签页 / Focus Gemini tab
node scripts/ctl.mjs focus

# 读取 https://gemini.google.com/usage 用量 / Sync Gemini Web quota
node scripts/ctl.mjs quota
```

---

## 协议说明 / Protocol v1

通信格式为每行一个 UTF-8 JSON 对象（NDJSON），运行在 `<data_dir>/custom-bridge.sock` 上（按顺序探测 `AGENT_HUD_BRIDGE_SOCK`、`AGENTHUD_DATA_DIR`、`AGENT_HUD_DATA_DIR`、macOS `~/Library/Application Support/{app.agenthud.mac,app.agenthud.next,AgentHUD,AgentHUDPrivate}`、Linux `${XDG_DATA_HOME:-~/.local/share}/{app.agenthud.linux,AgentHUD,AgentHUDPrivate}`）。

- **Handshake (Upstream)**:
  ```json
  {"type":"hello","agent_id":"custom-gemini","name":"Gemini","version":1,"capabilities":{"send":true,"start":true,"interrupt":true,"focus":true,"quota":true}}
  ```
- **Events (Upstream)**:
  `{"type":"event","event":{"type":"session.created"|"session.turn.started"|"session.turn.completed"|"session.waiting"|"session.ended","session_id":"...","turn_id":"...","title":"...","prompt":"...","message":"..."}}`
- **Quota (Upstream)**:
  `{"type":"quota","provider":"gemini","quota":{"current":12,"week":35,"reset":1767090000000,"weekReset":1767600000000,"age":0,"observed_at":"..."}}`
- **Commands (Downstream)**:
  `{"type":"command","id":"cmd-1","action":"send_message"|"start_session"|"interrupt"|"focus"|"sync_quota","session_id":"...","text":"...","title":"..."}`
- **Command Result (Upstream)**:
  `{"type":"command_result","id":"cmd-1","ok":true,"session_id":"..."}`

---

## 开发与校验 / Development Checks

```bash
npm run check
```
