#!/usr/bin/env node
/**
 * Agent HUD for Gemini — Local Control CLI
 *
 * Talks to `host/bridge.mjs` over `~/.agent-hud/bridges/gemini-ctl.sock`
 * to inspect status or dispatch commands directly to the live Chrome extension.
 *
 * Usage:
 *   node scripts/ctl.mjs status
 *   node scripts/ctl.mjs send "Hello Gemini" [--session <id>]
 *   node scripts/ctl.mjs start ["Initial prompt"] [--title "My chat"]
 *   node scripts/ctl.mjs interrupt [--session <id>]
 *   node scripts/ctl.mjs focus [--session <id>]
 *   node scripts/ctl.mjs quota
 */

import net from "node:net";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

const CTL_SOCK_PATH =
  process.env.GEMINI_CTL_SOCK ||
  path.join(os.homedir(), ".agent-hud", "bridges", "gemini-ctl.sock");

function printUsage() {
  console.error(`Usage:
  ctl.mjs status
  ctl.mjs send <text> [--session <id>]
  ctl.mjs start [text] [--title <title>]
  ctl.mjs interrupt [--session <id>]
  ctl.mjs focus [--session <id>]
  ctl.mjs quota`);
}

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const flags = {};
  const positional = [];

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--session" && i + 1 < rest.length) {
      flags.session = rest[++i];
    } else if (arg === "--title" && i + 1 < rest.length) {
      flags.title = rest[++i];
    } else if (arg === "-h" || arg === "--help") {
      flags.help = true;
    } else {
      positional.push(arg);
    }
  }

  return { cmd, flags, positional };
}

function sendCtlRequest(payload) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(CTL_SOCK_PATH);
    let data = "";

    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error("Control request timed out"));
    }, 25000);

    sock.on("connect", () => {
      sock.write(`${JSON.stringify(payload)}\n`);
    });

    sock.on("data", (chunk) => {
      data += chunk.toString("utf8");
      const nl = data.indexOf("\n");
      if (nl !== -1) {
        clearTimeout(timer);
        const line = data.slice(0, nl).trim();
        sock.end();
        try {
          resolve(JSON.parse(line));
        } catch (err) {
          reject(new Error(`Invalid response JSON: ${err.message}`));
        }
      }
    });

    sock.on("error", (err) => {
      clearTimeout(timer);
      reject(
        new Error(
          `Could not connect to ${CTL_SOCK_PATH}: ${err.message}. Is Chrome running with the Agent HUD for Gemini extension loaded?`,
        ),
      );
    });
  });
}

async function main() {
  const { cmd, flags, positional } = parseArgs(process.argv.slice(2));
  if (!cmd || flags.help) {
    printUsage();
    process.exit(cmd ? 0 : 1);
  }

  let payload;
  switch (cmd) {
    case "status":
      payload = { type: "status" };
      break;
    case "send": {
      const text = positional.join(" ").trim();
      if (!text) {
        console.error("Error: send requires message text.");
        printUsage();
        process.exit(1);
      }
      payload = {
        type: "command",
        id: `ctl-${crypto.randomUUID()}`,
        action: "send_message",
        text,
        ...(flags.session ? { session_id: flags.session } : {}),
      };
      break;
    }
    case "start": {
      const text = positional.join(" ").trim();
      payload = {
        type: "command",
        id: `ctl-${crypto.randomUUID()}`,
        action: "start_session",
        ...(text ? { text } : {}),
        ...(flags.title ? { title: flags.title } : {}),
      };
      break;
    }
    case "interrupt":
      payload = {
        type: "command",
        id: `ctl-${crypto.randomUUID()}`,
        action: "interrupt",
        ...(flags.session ? { session_id: flags.session } : {}),
      };
      break;
    case "focus":
      payload = {
        type: "command",
        id: `ctl-${crypto.randomUUID()}`,
        action: "focus",
        ...(flags.session ? { session_id: flags.session } : {}),
      };
      break;
    case "quota":
      payload = {
        type: "command",
        id: `ctl-${crypto.randomUUID()}`,
        action: "sync_quota",
      };
      break;
    default:
      console.error(`Unknown command: ${cmd}`);
      printUsage();
      process.exit(1);
  }

  try {
    const res = await sendCtlRequest(payload);
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok === false ? 1 : 0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

void main();
