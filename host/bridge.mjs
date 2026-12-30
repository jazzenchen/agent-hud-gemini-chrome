#!/usr/bin/env node
/**
 * Agent HUD for Gemini — Chrome Native Messaging Host Bridge
 *
 * Zero-dependency Node.js (>=20) bridge:
 * - Speaks Chrome Native Messaging (4-byte little-endian length-prefixed JSON) on stdin/stdout.
 * - Connects to Agent HUD's Unix domain socket (<data_dir>/custom-bridge.sock) using Protocol v1 NDJSON.
 * - Falls back to `~/.agent-hud/bin/agent-hud hook custom-gemini` for upstream events when socket is offline.
 * - Exposes `~/.agent-hud/bridges/gemini-ctl.sock` for `scripts/ctl.mjs`.
 *
 * IMPORTANT: Never write logs to process.stdout — stdout is exclusively the binary Native Messaging stream.
 */

import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AGENT_ID = "custom-gemini";
const AGENT_NAME = "Gemini";
const EXTENSION_ID = "ghdejplmhbcoealepahhhciofmoohpna";
const PROTOCOL_VERSION = 1;
const MAX_FRAME_BYTES = 1024 * 1024; // 1 MiB Chrome Native Messaging limit

const HOME = os.homedir();
const CTL_SOCK_PATH =
  process.env.GEMINI_CTL_SOCK ||
  path.join(HOME, ".agent-hud", "bridges", "gemini-ctl.sock");
const HOOK_BIN_FALLBACK = path.join(HOME, ".agent-hud", "bin", "agent-hud");

function loadIconDataUrl() {
  try {
    const iconPath = path.resolve(__dirname, "..", "extension", "icons", "icon-48.png");
    const raw = fs.readFileSync(iconPath);
    const dataUrl = `data:image/png;base64,${raw.toString("base64")}`;
    return dataUrl.length <= 32768 ? dataUrl : null;
  } catch {
    return null;
  }
}

const ICON_DATA_URL = loadIconDataUrl();

const HELLO_FRAME = {
  type: "hello",
  agent_id: AGENT_ID,
  name: AGENT_NAME,
  ...(ICON_DATA_URL ? { icon: ICON_DATA_URL } : {}),
  version: PROTOCOL_VERSION,
  browser: "Chrome",
  extension_id: EXTENSION_ID,
  capabilities: {
    send: true,
    start: true,
    interrupt: true,
    focus: true,
    quota: true,
    hud_call: true,
    files: true,
    downloads: true,
  },
};

function log(level, ...args) {
  const ts = new Date().toISOString();
  process.stderr.write(`[${ts}] [gemini-bridge] [${level}] ${args.join(" ")}\n`);
}

function candidateDataDirs() {
  const dirs = [];
  if (process.env.AGENTHUD_DATA_DIR) dirs.push(process.env.AGENTHUD_DATA_DIR);
  if (process.env.AGENT_HUD_DATA_DIR) dirs.push(process.env.AGENT_HUD_DATA_DIR);

  if (process.platform === "darwin") {
    const appSupport = path.join(HOME, "Library", "Application Support");
    dirs.push(
      path.join(appSupport, "app.agenthud.mac"),
      path.join(appSupport, "app.agenthud.next"),
      path.join(appSupport, "AgentHUD"),
      path.join(appSupport, "AgentHUDPrivate"),
    );
  } else {
    const xdgData = process.env.XDG_DATA_HOME || path.join(HOME, ".local", "share");
    dirs.push(
      path.join(xdgData, "app.agenthud.linux"),
      path.join(xdgData, "AgentHUD"),
      path.join(xdgData, "AgentHUDPrivate"),
    );
  }

  return [...new Set(dirs)];
}

function resolveBridgeSocketPath() {
  if (process.env.AGENT_HUD_BRIDGE_SOCK) {
    return process.env.AGENT_HUD_BRIDGE_SOCK;
  }
  const dirs = candidateDataDirs();
  // Prefer an existing custom-bridge.sock
  for (const dir of dirs) {
    const sock = path.join(dir, "custom-bridge.sock");
    if (fs.existsSync(sock)) return sock;
  }
  // Otherwise prefer an existing data directory
  for (const dir of dirs) {
    if (fs.existsSync(dir)) return path.join(dir, "custom-bridge.sock");
  }
  return path.join(dirs[0], "custom-bridge.sock");
}

// --- Native Messaging Framing (stdout / stdin) ---

function writeNativeMessage(obj) {
  const json = JSON.stringify(obj);
  const body = Buffer.from(json, "utf8");
  if (body.length > MAX_FRAME_BYTES) {
    log("warn", `Dropping oversized native message (${body.length} bytes)`);
    return false;
  }
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  try {
    process.stdout.write(Buffer.concat([header, body]));
    return true;
  } catch (err) {
    log("error", "stdout write failed:", err?.message || String(err));
    return false;
  }
}

function startNativeStdinReader(onMessage, onClose) {
  let buffer = Buffer.alloc(0);

  process.stdin.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const msgLen = buffer.readUInt32LE(0);
      if (msgLen === 0 || msgLen > MAX_FRAME_BYTES) {
        log("error", `Invalid native message length: ${msgLen}`);
        process.exit(1);
      }
      if (buffer.length < 4 + msgLen) break;

      const body = buffer.subarray(4, 4 + msgLen).toString("utf8");
      buffer = buffer.subarray(4 + msgLen);

      try {
        const parsed = JSON.parse(body);
        onMessage(parsed);
      } catch (err) {
        log("warn", "Failed to parse native message JSON:", err?.message || String(err));
      }
    }
  });

  process.stdin.on("end", () => {
    onClose();
  });

  process.stdin.on("error", (err) => {
    log("warn", "stdin error:", err?.message || String(err));
    onClose();
  });
}

// --- Fallback CLI Hook ---

function forwardEventViaHookCli(event) {
  const bin = fs.existsSync(HOOK_BIN_FALLBACK) ? HOOK_BIN_FALLBACK : "agent-hud";
  try {
    const child = spawn(bin, ["hook", AGENT_ID], {
      stdio: ["pipe", "ignore", "ignore"],
    });
    child.on("error", (err) => {
      log("debug", `Fallback hook CLI (${bin}) unavailable:`, err.message);
    });
    child.stdin.end(JSON.stringify(event));
  } catch (err) {
    log("debug", "Fallback hook CLI spawn failed:", err?.message || String(err));
  }
}

// --- Agent HUD Unix Socket Client ---

let hudSocket = null;
let hudConnected = false;
let hudSocketPath = resolveBridgeSocketPath();
let hudReconnectTimer = null;
let hudReconnectDelayMs = 1000;
let lastQuota = null;

// Pending control requests initiated by scripts/ctl.mjs: Map<cmdId, { resolve, timer }>
const pendingCtlCommands = new Map();

function notifyExtensionBridgeStatus(error = null) {
  writeNativeMessage({
    type: "bridge_status",
    bridge_connected: hudConnected,
    socket_path: hudSocketPath,
    ...(error ? { error } : {}),
  });
}

function sendToHud(obj) {
  if (!hudConnected || !hudSocket || hudSocket.destroyed) {
    return false;
  }
  try {
    hudSocket.write(`${JSON.stringify(obj)}\n`);
    return true;
  } catch (err) {
    log("warn", "Failed writing to Agent HUD socket:", err?.message || String(err));
    return false;
  }
}

function scheduleHudReconnect() {
  if (hudReconnectTimer) return;
  const delay = hudReconnectDelayMs;
  hudReconnectDelayMs = Math.min(hudReconnectDelayMs * 1.5, 10000);
  hudReconnectTimer = setTimeout(() => {
    hudReconnectTimer = null;
    connectToHud();
  }, delay);
  hudReconnectTimer.unref?.();
}

function connectToHud() {
  if (hudSocket && !hudSocket.destroyed) return;

  hudSocketPath = resolveBridgeSocketPath();
  const sock = net.createConnection(hudSocketPath);
  hudSocket = sock;

  let lineBuf = "";

  sock.on("connect", () => {
    hudConnected = true;
    hudReconnectDelayMs = 1000;
    log("info", `Connected to Agent HUD bridge at ${hudSocketPath}`);
    sendToHud(HELLO_FRAME);
    notifyExtensionBridgeStatus();
  });

  sock.on("data", (chunk) => {
    lineBuf += chunk.toString("utf8");
    let idx = lineBuf.indexOf("\n");
    while (idx !== -1) {
      const line = lineBuf.slice(0, idx).trim();
      lineBuf = lineBuf.slice(idx + 1);
      if (line) {
        try {
          const msg = JSON.parse(line);
          handleHudMessage(msg);
        } catch (err) {
          log("warn", "Invalid NDJSON from Agent HUD:", err?.message || String(err));
        }
      }
      idx = lineBuf.indexOf("\n");
    }
  });

  sock.on("error", (err) => {
    log("debug", `Agent HUD socket error (${hudSocketPath}): ${err.message}`);
  });

  sock.on("close", () => {
    const wasConnected = hudConnected;
    hudConnected = false;
    if (hudSocket === sock) {
      hudSocket = null;
    }
    if (wasConnected) {
      log("info", "Disconnected from Agent HUD bridge");
      notifyExtensionBridgeStatus("Agent HUD bridge disconnected");
    }
    scheduleHudReconnect();
  });
}

function handleHudMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "command" || msg.type === "hud_result" || msg.type === "hello_ack") {
    writeNativeMessage(msg);
  }
}

// --- Handle Upstream Messages from Chrome Extension ---

function handleExtensionMessage(msg) {
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "ping") {
    writeNativeMessage({
      type: "pong",
      id: msg.id || null,
      ok: true,
      bridge_connected: hudConnected,
      socket_path: hudSocketPath,
      ctl_socket_path: CTL_SOCK_PATH,
      ts: Date.now(),
    });
    return;
  }

  if (msg.type === "event" && msg.event && typeof msg.event === "object") {
    if (!sendToHud({ type: "event", event: msg.event })) {
      forwardEventViaHookCli(msg.event);
    }
    return;
  }

  if (msg.type === "quota" && msg.quota && typeof msg.quota === "object") {
    lastQuota = msg.quota;
    sendToHud({
      type: "quota",
      provider: msg.provider || "gemini",
      quota: msg.quota,
    });
    return;
  }

  if (msg.type === "hud_call") {
    if (!sendToHud(msg)) {
      writeNativeMessage({
        type: "hud_result",
        id: msg.id || null,
        ok: false,
        error: "Agent HUD bridge socket is not connected",
      });
    }
    return;
  }

  if (msg.type === "command_result") {
    const pending = msg.id ? pendingCtlCommands.get(msg.id) : null;
    if (pending) {
      clearTimeout(pending.timer);
      pendingCtlCommands.delete(msg.id);
      pending.resolve(msg);
      return;
    }
    sendToHud(msg);
  }
}

// --- Local Control Socket (~/.agent-hud/bridges/gemini-ctl.sock) ---

let ctlServer = null;

function dispatchCtlCommand(cmd, timeoutMs = 20000) {
  const effectiveTimeout =
    typeof cmd.timeout_ms === "number" && cmd.timeout_ms > 0
      ? cmd.timeout_ms + 5000
      : cmd.require_reply
        ? 125000
        : timeoutMs;
  return new Promise((resolve) => {
    const id = cmd.id || `ctl-${crypto.randomUUID()}`;
    const frame = {
      type: "command",
      id,
      action: cmd.action,
      ...(cmd.session_id ? { session_id: cmd.session_id } : {}),
      ...(typeof cmd.text === "string" ? { text: cmd.text } : {}),
      ...(typeof cmd.title === "string" ? { title: cmd.title } : {}),
      ...(cmd.require_reply ? { require_reply: true } : {}),
      ...(typeof cmd.timeout_ms === "number" ? { timeout_ms: cmd.timeout_ms } : {}),
    };

    const timer = setTimeout(() => {
      pendingCtlCommands.delete(id);
      resolve({
        type: "command_result",
        id,
        ok: false,
        error: "Timed out waiting for Chrome extension response",
      });
    }, effectiveTimeout);

    pendingCtlCommands.set(id, { resolve, timer });

    const written = writeNativeMessage(frame);
    if (!written) {
      clearTimeout(timer);
      pendingCtlCommands.delete(id);
      resolve({
        type: "command_result",
        id,
        ok: false,
        error: "Failed writing command to Chrome extension",
      });
    }
  });
}

function startCtlServer() {
  const ctlDir = path.dirname(CTL_SOCK_PATH);
  fs.mkdirSync(ctlDir, { recursive: true, mode: 0o700 });

  try {
    if (fs.existsSync(CTL_SOCK_PATH)) {
      fs.unlinkSync(CTL_SOCK_PATH);
    }
  } catch (err) {
    log("warn", "Could not remove stale control socket:", err?.message || String(err));
  }

  ctlServer = net.createServer((client) => {
    let buf = "";
    client.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let idx = buf.indexOf("\n");
      while (idx !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) {
          void handleCtlLine(client, line);
        }
        idx = buf.indexOf("\n");
      }
    });
    client.on("error", () => {
      // ignore client disconnects
    });
  });

  ctlServer.on("error", (err) => {
    log("warn", `Control socket error (${CTL_SOCK_PATH}): ${err.message}`);
  });

  ctlServer.listen(CTL_SOCK_PATH, () => {
    try {
      fs.chmodSync(CTL_SOCK_PATH, 0o600);
    } catch {
      // ignore chmod errors
    }
    log("info", `Control socket listening on ${CTL_SOCK_PATH}`);
  });
}

async function handleCtlLine(client, line) {
  let req;
  try {
    req = JSON.parse(line);
  } catch (err) {
    client.end(`${JSON.stringify({ ok: false, error: `Invalid JSON: ${err.message}` })}\n`);
    return;
  }

  if (req.type === "status") {
    const status = {
      ok: true,
      agent_id: AGENT_ID,
      name: AGENT_NAME,
      protocol_version: PROTOCOL_VERSION,
      hud_bridge_connected: hudConnected,
      hud_socket_path: hudSocketPath,
      ctl_socket_path: CTL_SOCK_PATH,
      last_quota: lastQuota,
    };
    client.end(`${JSON.stringify(status)}\n`);
    return;
  }

  if (req.type === "command") {
    const result = await dispatchCtlCommand(req);
    client.end(`${JSON.stringify(result)}\n`);
    return;
  }

  client.end(`${JSON.stringify({ ok: false, error: `Unknown control request type: ${String(req.type)}` })}\n`);
}

// --- Lifecycle & Cleanup ---

function cleanupAndExit(code = 0) {
  if (hudReconnectTimer) {
    clearTimeout(hudReconnectTimer);
    hudReconnectTimer = null;
  }
  if (hudSocket && !hudSocket.destroyed) {
    hudSocket.destroy();
  }
  if (ctlServer) {
    try {
      ctlServer.close();
    } catch {
      // ignore
    }
  }
  try {
    if (fs.existsSync(CTL_SOCK_PATH)) {
      fs.unlinkSync(CTL_SOCK_PATH);
    }
  } catch {
    // ignore
  }
  process.exit(code);
}

process.on("SIGINT", () => cleanupAndExit(0));
process.on("SIGTERM", () => cleanupAndExit(0));

startCtlServer();
connectToHud();
startNativeStdinReader(handleExtensionMessage, () => cleanupAndExit(0));
