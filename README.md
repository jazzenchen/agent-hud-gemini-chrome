# Agent HUD for Gemini (Chrome Extension + Native Messaging Bridge)

将 Google Gemini 网页版 (`https://gemini.google.com/*`) **零配置**接入 Agent HUD 标准 `custom-gemini` 插件系统的 Manifest V3 Chrome 扩展（**完全无端口 / Port-Free**，无需运行终端脚本或安装 Node.js）。

A zero-config Manifest V3 Chrome extension that connects Google Gemini Web (`https://gemini.google.com/*`) to Agent HUD's built-in `app.agenthud.bridge` (`custom-gemini`) without opening any TCP/HTTP ports, running terminal installers, or requiring Node.js.

- **Fixed Extension ID**: `ghdejplmhbcoealepahhhciofmoohpna`

---

## 快速安装（零配置推荐）/ Quick Install (Zero-Config)

1. 打开 `chrome://extensions` 并开启右上角 **开发者模式 (Developer mode)**。
2. 点击 **加载已解压的扩展程序 (Load unpacked)**，选择本仓库下的 `extension/` 目录（`manifest.json` 内置固定公钥，扩展 ID 自动固定为 `ghdejplmhbcoealepahhhciofmoohpna`）。
3. 扩展会自动连接 Agent HUD 内置的 `app.agenthud.bridge` 并上报自身信息。
4. 打开 **Agent HUD → Settings → Experimental → Custom agents**，在发现的浏览器扩展列表中点击 **Enable** 即可完成授权！
5. 打开或刷新任意 `https://gemini.google.com/app` 标签页，即可在 Agent HUD 中查看会话、双向发送消息与同步用量。

---

## 架构 / Architecture

```text
Gemini Web Tab (https://gemini.google.com/*)
  └─ extension/content/gemini-adapter.js  (DOM observer + Quill composer + /usage parser)
       ↕ chrome.runtime messaging
  └─ extension/background.js              (MV3 service worker, chrome.storage.session, chrome.alarms)
       ↕ Chrome Native Messaging (stdin/stdout, 4-byte LE length-prefixed JSON)
  ├─→ [Primary / Zero-Config] app.agenthud.bridge (Agent HUD built-in native relay)
  │     └─→ <agent-hud-data-dir>/custom-bridge.sock (Protocol v1 NDJSON)
  └─→ [Fallback / Standalone] app.agenthud.gemini (host/bridge.mjs, Node.js >=20)
        ├─→ <agent-hud-data-dir>/custom-bridge.sock
        ├─→ fallback: ~/.agent-hud/bin/agent-hud hook custom-gemini
        └─→ ~/.agent-hud/bridges/gemini-ctl.sock (local CLI testing via scripts/ctl.mjs)
```

---

## 独立桥接模式（可选 / Legacy Fallback）

如果你希望在无内置 `app.agenthud.bridge` 的旧版 Agent HUD 或无桌面端环境下使用命令行调试（`scripts/ctl.mjs`），可以安装独立 Node.js (>=20) 桥接器：

```bash
./scripts/install.sh ghdejplmhbcoealepahhhciofmoohpna
```

脚本会自动生成 `host/run-bridge.sh`、写入 `app.agenthud.gemini.json` 到 Chrome `NativeMessagingHosts` 目录，并在 `custom-agents.json` 中注册 `"custom-gemini": "Gemini"`。

### 命令行调试 / CLI Testing (`scripts/ctl.mjs`)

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

- **Handshake (Upstream)**:
  ```json
  {"type":"hello","agent_id":"custom-gemini","name":"Gemini","version":1,"browser":"Chrome","extension_id":"ghdejplmhbcoealepahhhciofmoohpna","capabilities":{"send":true,"start":true,"interrupt":true,"focus":true,"quota":true}}
  ```
- **Handshake Ack (Downstream)**:
  ```json
  {"type":"hello_ack","ok":true,"enabled":true}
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
