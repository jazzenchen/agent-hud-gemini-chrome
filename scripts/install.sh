#!/usr/bin/env bash
set -euo pipefail

# Agent HUD for Gemini — Native Messaging Host & Custom Agent Installer (macOS / Linux)

HOST_NAME="app.agenthud.gemini"
AGENT_ID="custom-gemini"
AGENT_NAME="Gemini"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
BRIDGE_JS="${REPO_DIR}/host/bridge.mjs"
LAUNCHER_SH="${REPO_DIR}/host/run-bridge.sh"

NODE_BIN="$(command -v node || true)"
if [[ -z "${NODE_BIN}" ]]; then
  echo "Error: Node.js (>=20) is required but 'node' was not found in PATH." >&2
  exit 1
fi

NODE_MAJOR="$("${NODE_BIN}" -p 'Number(process.versions.node.split(".")[0])')"
if [[ "${NODE_MAJOR}" -lt 20 ]]; then
  echo "Error: Node.js >=20 is required (found $("${NODE_BIN}" -v))." >&2
  exit 1
fi

EXT_ID="${1:-}"
if [[ -z "${EXT_ID}" ]]; then
  echo "Open chrome://extensions, enable Developer Mode, load '${REPO_DIR}/extension', and copy the Extension ID."
  read -r -p "Chrome Extension ID (32 lowercase letters a-p): " EXT_ID
fi

EXT_ID="$(printf '%s' "${EXT_ID}" | tr -d '[:space:]')"
if [[ ! "${EXT_ID}" =~ ^[a-p]{32}$ ]]; then
  echo "Error: Invalid Chrome Extension ID '${EXT_ID}'. Expected 32 lowercase characters [a-p]." >&2
  exit 1
fi

# Generate a launcher with the resolved absolute Node binary path so Chrome's minimal PATH works reliably.
cat > "${LAUNCHER_SH}" <<EOF
#!/usr/bin/env bash
exec "${NODE_BIN}" "${BRIDGE_JS}" "\$@"
EOF
chmod +x "${BRIDGE_JS}" "${LAUNCHER_SH}" "${SCRIPT_DIR}/ctl.mjs"

write_manifest() {
  local target_dir="$1"
  mkdir -p "${target_dir}"
  local manifest_path="${target_dir}/${HOST_NAME}.json"
  cat > "${manifest_path}" <<EOF
{
  "name": "${HOST_NAME}",
  "description": "Agent HUD Native Messaging bridge for Google Gemini Web",
  "path": "${LAUNCHER_SH}",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://${EXT_ID}/"
  ]
}
EOF
  echo "Installed Native Messaging host manifest: ${manifest_path}"
}

OS="$(uname -s)"
if [[ "${OS}" == "Darwin" ]]; then
  write_manifest "${HOME}/Library/Application Support/Google/Chrome/NativeMessagingHosts"
  for browser_root in \
    "${HOME}/Library/Application Support/Google/Chrome Canary" \
    "${HOME}/Library/Application Support/Chromium" \
    "${HOME}/Library/Application Support/BraveSoftware/Brave-Browser" \
    "${HOME}/Library/Application Support/Microsoft Edge" \
    "${HOME}/Library/Application Support/Arc/User Data"
  do
    if [[ -d "${browser_root}" ]]; then
      write_manifest "${browser_root}/NativeMessagingHosts"
    fi
  done
elif [[ "${OS}" == "Linux" ]]; then
  write_manifest "${HOME}/.config/google-chrome/NativeMessagingHosts"
  for browser_root in \
    "${HOME}/.config/chromium" \
    "${HOME}/.config/BraveSoftware/Brave-Browser" \
    "${HOME}/.config/microsoft-edge"
  do
    if [[ -d "${browser_root}" ]]; then
      write_manifest "${browser_root}/NativeMessagingHosts"
    fi
  done
else
  echo "Unsupported OS: ${OS}" >&2
  exit 1
fi

register_custom_agent() {
  local data_dir="$1"
  mkdir -p "${data_dir}"
  local reg_file="${data_dir}/custom-agents.json"
  "${NODE_BIN}" - "${reg_file}" "${AGENT_ID}" "${AGENT_NAME}" <<'NODE'
const fs = require("node:fs");
const [regFile, agentId, agentName] = process.argv.slice(2);
let data = {};
if (fs.existsSync(regFile)) {
  try {
    const raw = fs.readFileSync(regFile, "utf8").trim();
    if (raw) data = JSON.parse(raw);
  } catch (err) {
    console.error(`Warning: Could not parse existing ${regFile}: ${err.message}`);
    process.exit(0);
  }
}
if (typeof data !== "object" || data === null || Array.isArray(data)) {
  console.error(`Warning: Unexpected JSON shape in ${regFile}; skipping.`);
  process.exit(0);
}
if (!(agentId in data)) {
  data[agentId] = agentName;
  fs.writeFileSync(regFile, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  console.log(`Registered '${agentId}' ("${agentName}") in ${regFile}`);
} else {
  console.log(`'${agentId}' already registered in ${regFile}`);
}
NODE
}

# Register custom-gemini in Agent HUD's data directory (matching host-bridge conventions).
REGISTERED=0
if [[ -n "${AGENTHUD_DATA_DIR:-}" ]]; then
  register_custom_agent "${AGENTHUD_DATA_DIR}"
  REGISTERED=1
elif [[ -n "${AGENT_HUD_DATA_DIR:-}" ]]; then
  register_custom_agent "${AGENT_HUD_DATA_DIR}"
  REGISTERED=1
elif [[ "${OS}" == "Darwin" ]]; then
  for dir in \
    "${HOME}/Library/Application Support/app.agenthud.mac" \
    "${HOME}/Library/Application Support/app.agenthud.next" \
    "${HOME}/Library/Application Support/AgentHUD" \
    "${HOME}/Library/Application Support/AgentHUDPrivate"
  do
    if [[ -d "${dir}" ]]; then
      register_custom_agent "${dir}"
      REGISTERED=1
    fi
  done
  if [[ "${REGISTERED}" -eq 0 ]]; then
    register_custom_agent "${HOME}/Library/Application Support/app.agenthud.mac"
  fi
else
  XDG_DATA="${XDG_DATA_HOME:-${HOME}/.local/share}"
  for dir in \
    "${XDG_DATA}/app.agenthud.linux" \
    "${XDG_DATA}/AgentHUD" \
    "${XDG_DATA}/AgentHUDPrivate"
  do
    if [[ -d "${dir}" ]]; then
      register_custom_agent "${dir}"
      REGISTERED=1
    fi
  done
  if [[ "${REGISTERED}" -eq 0 ]]; then
    register_custom_agent "${XDG_DATA}/app.agenthud.linux"
  fi
fi

echo ""
echo "Done! Reload the 'Agent HUD for Gemini' extension in chrome://extensions and click 'Test Ping' in the popup."
