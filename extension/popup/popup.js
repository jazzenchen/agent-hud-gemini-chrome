/**
 * Agent HUD for Gemini — Popup UI Script
 * Uses async/await exclusively; no inline scripts or handlers.
 */

const els = {
  statusPill: document.getElementById("status-pill"),
  nativeStatus: document.getElementById("native-status"),
  bridgeStatus: document.getElementById("bridge-status"),
  socketPath: document.getElementById("socket-path"),
  errorBanner: document.getElementById("error-banner"),
  quotaAge: document.getElementById("quota-age"),
  quotaCurrent: document.getElementById("quota-current"),
  quotaWeek: document.getElementById("quota-week"),
  tabCount: document.getElementById("tab-count"),
  tabList: document.getElementById("tab-list"),
  btnInjectContext: document.getElementById("btn-inject-context"),
  btnSyncQuota: document.getElementById("btn-sync-quota"),
  btnFocusTab: document.getElementById("btn-focus-tab"),
  btnPing: document.getElementById("btn-ping"),
  feedback: document.getElementById("action-feedback"),
};

function setFeedback(text) {
  els.feedback.textContent = text || "";
}

function renderState(state) {
  if (!state) return;

  if (!state.nativeConnected) {
    els.statusPill.textContent = "Disconnected";
    els.statusPill.className = "pill pill-muted";
  } else if (state.bridgeConnected && state.enabled === false) {
    els.statusPill.textContent = "Pending Enable";
    els.statusPill.className = "pill pill-warn";
  } else if (state.bridgeConnected) {
    els.statusPill.textContent = "Connected";
    els.statusPill.className = "pill pill-ok";
  } else {
    els.statusPill.textContent = "Hook Fallback";
    els.statusPill.className = "pill pill-warn";
  }

  els.nativeStatus.textContent = state.nativeConnected
    ? state.nativeHost || "Connected"
    : "Offline";
  els.bridgeStatus.textContent = state.bridgeConnected
    ? state.enabled === false
      ? "Enable in Agent HUD Settings"
      : "Active"
    : state.nativeConnected
      ? "Fallback (CLI Hook)"
      : "Offline";
  els.socketPath.textContent = state.socketPath || "—";
  els.socketPath.title = state.socketPath || "";

  if (state.lastError) {
    els.errorBanner.textContent = state.lastError;
    els.errorBanner.classList.remove("hidden");
  } else if (state.bridgeConnected && state.enabled === false) {
    els.errorBanner.textContent =
      "Discovered by Agent HUD! Open Agent HUD → Settings → Experimental → Custom agents and click Enable.";
    els.errorBanner.classList.remove("hidden");
  } else {
    els.errorBanner.textContent = "";
    els.errorBanner.classList.add("hidden");
  }

  // Quota
  const q = state.lastQuota;
  if (q && typeof q.current === "number" && typeof q.week === "number") {
    els.quotaCurrent.textContent = `${q.current}%`;
    els.quotaWeek.textContent = `${q.week}%`;
    els.quotaAge.textContent =
      typeof q.age === "number"
        ? q.age === 0
          ? "just now"
          : `${q.age}m ago`
        : "synced";
  } else {
    els.quotaCurrent.textContent = "—";
    els.quotaWeek.textContent = "—";
    els.quotaAge.textContent = "not synced";
  }

  // Tabs
  const tabs = Object.values(state.tabs || {}).sort(
    (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0),
  );
  els.tabCount.textContent = String(tabs.length);
  els.tabList.replaceChildren();

  if (tabs.length === 0) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "No open Gemini tabs detected.";
    els.tabList.appendChild(empty);
    return;
  }

  for (const tab of tabs) {
    const li = document.createElement("li");
    li.className = "tab-item";

    const meta = document.createElement("div");
    meta.className = "tab-meta";

    const title = document.createElement("div");
    title.className = "tab-title";
    title.textContent = tab.title || "Gemini";

    const sub = document.createElement("div");
    sub.className = "tab-sub";
    const statusLabel = tab.streaming
      ? "Streaming"
      : tab.pageType === "usage"
        ? "Usage"
        : "Idle";
    sub.textContent = `${statusLabel} · ${tab.sessionId || "new chat"}`;

    meta.appendChild(title);
    meta.appendChild(sub);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-small";
    btn.textContent = "Focus";
    btn.addEventListener("click", async () => {
      const res = await chrome.runtime.sendMessage({
        type: "popup:focus_tab",
        tabId: tab.tabId,
      });
      setFeedback(res?.ok ? "Focused Gemini tab." : res?.error || "Focus failed.");
    });

    li.appendChild(meta);
    li.appendChild(btn);
    els.tabList.appendChild(li);
  }
}

async function refreshStatus() {
  try {
    const res = await chrome.runtime.sendMessage({ type: "popup:get_status" });
    if (res?.state) {
      renderState(res.state);
    }
  } catch (err) {
    setFeedback(err?.message || String(err));
  }
}

els.btnInjectContext.addEventListener("click", async () => {
  els.btnInjectContext.disabled = true;
  setFeedback("Fetching Agent HUD sessions…");
  try {
    const res = await chrome.runtime.sendMessage({ type: "popup:inject_hud_context" });
    if (!res?.ok) {
      setFeedback(res?.error || "Could not fetch Agent HUD sessions.");
      return;
    }
    if (res.injected) {
      setFeedback("Injected Agent HUD context into Gemini composer.");
    } else if (res.text) {
      try {
        await navigator.clipboard.writeText(res.text);
        setFeedback("Copied Agent HUD context to clipboard (no Gemini chat tab open).");
      } catch {
        setFeedback(res.injectError || "Fetched context, but no Gemini chat tab was ready.");
      }
    }
  } catch (err) {
    setFeedback(err?.message || String(err));
  } finally {
    els.btnInjectContext.disabled = false;
  }
});

els.btnSyncQuota.addEventListener("click", async () => {
  els.btnSyncQuota.disabled = true;
  setFeedback("Reading https://gemini.google.com/usage…");
  try {
    const res = await chrome.runtime.sendMessage({ type: "popup:sync_quota" });
    if (res?.state) renderState(res.state);
    setFeedback(
      res?.ok
        ? `Quota synced (${res.quota.current}% / ${res.quota.week}%).`
        : res?.error || "Quota sync failed.",
    );
  } catch (err) {
    setFeedback(err?.message || String(err));
  } finally {
    els.btnSyncQuota.disabled = false;
  }
});

els.btnFocusTab.addEventListener("click", async () => {
  setFeedback("Focusing Gemini tab…");
  try {
    const res = await chrome.runtime.sendMessage({ type: "popup:focus_tab" });
    setFeedback(res?.ok ? "Focused active Gemini tab." : res?.error || "No Gemini tab found.");
  } catch (err) {
    setFeedback(err?.message || String(err));
  }
});

els.btnPing.addEventListener("click", async () => {
  els.btnPing.disabled = true;
  setFeedback("Pinging Agent HUD bridge…");
  try {
    const res = await chrome.runtime.sendMessage({ type: "popup:ping" });
    if (res?.state) renderState(res.state);
    if (res?.ok) {
      if (res.pong?.bridgeConnected && res.pong?.enabled === false) {
        setFeedback("Connected! Click Enable in Agent HUD Settings → Custom agents.");
      } else if (res.pong?.bridgeConnected) {
        setFeedback("Pong! Connected to Agent HUD bridge.");
      } else {
        setFeedback("Pong! Native host alive (Agent HUD socket offline, hook fallback active).");
      }
    } else {
      setFeedback(res?.error || "Native host did not respond.");
    }
  } catch (err) {
    setFeedback(err?.message || String(err));
  } finally {
    els.btnPing.disabled = false;
  }
});

void refreshStatus();
