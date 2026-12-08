"use strict";

/* ------------------------------------------------------------------ *
 * Settings and logging
 * ------------------------------------------------------------------ */

const DEFAULTS = {
  copyEnabled: true,
  copyShortcut: "Ctrl+Shift+C",
  glanceEnabled: true,
  glanceModifier: "alt",
  glanceSize: 85,
  backCloses: true,
  mediaEnabled: true,
  sessionAccess: true,
  showReleaseNotes: true,
};

// Console output is visible in about:debugging -> This Firefox -> Make it Zen -> Inspect.
// Set to false before publishing.
const DEBUG = false;
const log = (...args) => {
  if (DEBUG) console.debug("[zenify]", ...args);
};

const getSettings = () => browser.storage.sync.get(DEFAULTS);

/* ------------------------------------------------------------------ *
 * Copy tab URL (+ toast at the top of the page)
 * ------------------------------------------------------------------ */

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (_) {
    // Fall through to the legacy path.
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;opacity:0;pointer-events:none;";
    document.documentElement.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch (_) {
    return false;
  }
}

// Serialized and executed inside the page: must not reference anything outside.
function injectedToast(text, duration) {
  const ID = "zenify-toast-host";
  const old = document.getElementById(ID);
  if (old) old.remove();

  const host = document.createElement("div");
  host.id = ID;
  host.style.cssText =
    "all:initial;position:fixed;top:0;left:0;right:0;z-index:2147483647;pointer-events:none;";
  const root = host.attachShadow({ mode: "closed" });

  const style = document.createElement("style");
  style.textContent = `
    .pill {
      position: fixed; top: 14px; left: 50%;
      transform: translate(-50%, -18px); opacity: 0;
      display: flex; align-items: center; gap: 8px;
      padding: 9px 16px; border-radius: 999px;
      background: rgba(28, 28, 30, .92); color: #fff;
      font: 500 13px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;
      box-shadow: 0 8px 28px rgba(0, 0, 0, .28);
      transition: opacity .18s ease, transform .22s cubic-bezier(.2, .8, .2, 1);
    }
    .pill.in { opacity: 1; transform: translate(-50%, 0); }
    .ck { font-weight: 700; }
    @media (prefers-reduced-motion: reduce) { .pill { transition: none; } }
  `;

  const pill = document.createElement("div");
  pill.className = "pill";
  const ck = document.createElement("span");
  ck.className = "ck";
  ck.textContent = "✓";
  const label = document.createElement("span");
  label.textContent = text;
  pill.append(ck, label);

  root.append(style, pill);
  document.documentElement.appendChild(host);

  requestAnimationFrame(() => requestAnimationFrame(() => pill.classList.add("in")));
  setTimeout(() => {
    pill.classList.remove("in");
    setTimeout(() => host.remove(), 260);
  }, duration);
}

async function flashBadge(tabId, text, color) {
  try {
    await browser.browserAction.setBadgeBackgroundColor({ color, tabId });
    await browser.browserAction.setBadgeText({ text, tabId });
    setTimeout(() => browser.browserAction.setBadgeText({ text: null, tabId }).catch(() => {}), 1500);
  } catch (_) {
    // Tab may be gone; nothing to do.
  }
}

// One toast per key press: the page and the command can both report the same press.
const TOAST_DEDUPE_MS = 800;
const lastToastAt = new Map(); // tabId -> time

async function showCopiedToast(tabId) {
  const now = Date.now();
  if (now - (lastToastAt.get(tabId) || 0) < TOAST_DEDUPE_MS) return;
  lastToastAt.set(tabId, now);
  try {
    await browser.tabs.executeScript(tabId, {
      code: `(${injectedToast.toString()})(${JSON.stringify(browser.i18n.getMessage("toastCopied"))}, 1600);`,
    });
  } catch (_) {
    // Restricted page (about:, addons.mozilla.org, PDF viewer, new tab...).
    flashBadge(tabId, "✓", "#2e7d32");
  }
}

/*
 * Copy URL has two paths for the same key (Ctrl+Shift+C by default):
 *  - Firefox 161+ has its own "Copy Tab URL" shortcut (about:keyboard; 162+ also removes
 *    tracking parameters). When it is set to the same key it takes priority and this
 *    command never runs. The page still sees the key press, so glance.js reports it
 *    ("copy-key") and the toast is shown here. Extensions cannot read about:keyboard, so
 *    the key is the `copyShortcut` setting.
 *  - Legacy: when Firefox has no shortcut on that key, this command copies the URL itself.
 * The key report waits COPY_KEY_WAIT_MS so the command's own toast wins when both happen.
 */
const COPY_KEY_WAIT_MS = 250;

browser.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "copy-url") return;
  const settings = await getSettings();
  if (!settings.copyEnabled) return;

  if (!tab) [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url) return;

  const ok = await copyText(tab.url);
  if (!ok) {
    flashBadge(tab.id, "!", "#c62828");
    return;
  }
  await showCopiedToast(tab.id);
});

async function onCopyKey(tab) {
  const settings = await getSettings();
  if (!settings.copyEnabled) return;
  const pressedAt = Date.now();
  await new Promise((r) => setTimeout(r, COPY_KEY_WAIT_MS));
  if ((lastToastAt.get(tab.id) || 0) >= pressedAt - TOAST_DEDUPE_MS) return;
  await showCopiedToast(tab.id);
}

/* ------------------------------------------------------------------ *
 * Glance: per-tab state (kept in memory: the background page is persistent)
 *
 *   { open, at, pending, frames: { [frameId]: lastUrl } }
 * ------------------------------------------------------------------ */

// Same get/set/remove shape as browser.storage.session, backed by a plain object.
const sessionData = {};
const session = {
  async get(keys) {
    const out = {};
    for (const k of typeof keys === "string" ? [keys] : Object.keys(keys || {})) {
      if (k in sessionData) out[k] = JSON.parse(JSON.stringify(sessionData[k]));
    }
    return out;
  },
  async set(obj) {
    for (const [k, v] of Object.entries(obj)) sessionData[k] = JSON.parse(JSON.stringify(v));
  },
  async remove(k) {
    delete sessionData[k];
  },
};
const stateKey = (tabId) => `glance:${tabId}`;
const STALE_MS = 60 * 60 * 1000;
const FRESH_MS = 15 * 1000;

const emptyState = () => ({ open: false, at: 0, pending: null, frames: {} });

async function getState(tabId) {
  const k = stateKey(tabId);
  const o = await session.get(k);
  const st = o[k] || emptyState();
  if (st.open && Date.now() - st.at > STALE_MS) return emptyState();
  return st;
}
const setState = (tabId, st) => session.set({ [stateKey(tabId)]: st });
const clearState = (tabId) => session.remove(stateKey(tabId));

const stripHash = (u) => String(u).split("#")[0];
const sameUrl = (a, b) => !!a && !!b && stripHash(a) === stripHash(b);

function hostOf(u) {
  try {
    return new URL(u).hostname;
  } catch (_) {
    return "";
  }
}

function isHttpUrl(u) {
  try {
    return /^https?:$/.test(new URL(u).protocol);
  } catch (_) {
    return false;
  }
}

const sendToTop = (tabId, message) =>
  browser.tabs.sendMessage(tabId, message, { frameId: 0 }).catch(() => {});

// Drops the headers that forbid framing: X-Frame-Options, and any CSP that carries
// frame-ancestors (Firefox merges an extension-rewritten CSP with the original one and
// enforces the stricter result, so the whole header has to go; CSPs without
// frame-ancestors are left alone).
function stripFraming(headers) {
  const removed = [];
  const responseHeaders = [];
  for (const h of headers || []) {
    const name = h.name.toLowerCase();
    if (name === "x-frame-options") {
      removed.push(name);
      continue;
    }
    if (
      (name === "content-security-policy" || name === "content-security-policy-report-only") &&
      /(^|;)\s*frame-ancestors\b/i.test(h.value || "")
    ) {
      removed.push(`${name}(frame-ancestors)`);
      continue;
    }
    responseHeaders.push(h);
  }
  return { responseHeaders, removed };
}

async function onHeadersReceived(details) {
  if (details.tabId < 0) {
    if (!glanceWantsBackground(details.url)) return {};
    const { responseHeaders, removed } = stripFraming(details.responseHeaders);
    log("glance (service worker) frame", details.url, "removed:", removed);
    return removed.length ? { responseHeaders } : {};
  }

  const st = await getState(details.tabId);
  if (!st.open) return {};

  const frameKey = String(details.frameId);
  let isGlance = frameKey in st.frames;
  let dirty = false;

  if (!isGlance && st.pending && details.parentFrameId === 0) {
    const exact = sameUrl(details.url, st.pending);
    const sameHostSoon =
      Date.now() - st.at < FRESH_MS && hostOf(details.url) === hostOf(st.pending);
    if (exact || sameHostSoon) {
      isGlance = true;
      st.pending = null;
      dirty = true;
    }
  }

  if (!isGlance) {
    log("sub_frame NOT matched", details.url, "pending:", st.pending, "frames:", Object.keys(st.frames));
    return {};
  }

  if (st.frames[frameKey] !== details.url) {
    st.frames[frameKey] = details.url;
    dirty = true;
    const isRedirect = details.statusCode >= 300 && details.statusCode < 400;
    if (!isRedirect) sendToTop(details.tabId, { type: "glance-url", url: details.url });
  }
  if (dirty) await setState(details.tabId, st);

  const { responseHeaders, removed } = stripFraming(details.responseHeaders);
  log("glance frame", details.frameId, details.url, "status", details.statusCode, "removed:", removed);
  return { responseHeaders };
}

browser.webRequest.onHeadersReceived.addListener(
  onHeadersReceived,
  { urls: ["<all_urls>"], types: ["sub_frame"] },
  ["blocking", "responseHeaders"]
);

/*
 * Sites with a service worker (YouTube, ...) answer the iframe's navigation through it:
 * the response then comes from a fetch the worker makes itself, which has no tab
 * (tabId -1). Those responses are matched by the host the open Glance is loading.
 */
function glanceWantsBackground(url) {
  const host = hostOf(url);
  if (!host) return false;
  const now = Date.now();
  for (const [k, st] of Object.entries(sessionData)) {
    if (!k.startsWith("glance:") || !st || !st.open) continue;
    if (now - st.at > 2 * FRESH_MS) continue; // refreshed by every link followed inside Glance
    const urls = [st.pending, ...Object.values(st.frames || {})];
    if (urls.some((u) => u && hostOf(u) === host)) return true;
  }
  return false;
}

// A network-level failure of the Glance frame (framing refused, DNS, TLS...).
async function onErrorOccurred(details) {
  if (details.tabId < 0 || details.parentFrameId !== 0) return;
  const err = details.error || "";
  if (/NS_BINDING_ABORTED|NS_ERROR_ABORT/i.test(err)) return;

  const st = await getState(details.tabId);
  if (!st.open) return;

  const known =
    String(details.frameId) in st.frames ||
    sameUrl(details.url, st.pending) ||
    (st.pending && Date.now() - st.at < 2 * FRESH_MS);
  log("sub_frame error", details.url, err, "glance:", !!known);
  if (!known) return;

  sendToTop(details.tabId, {
    type: "glance-blocked",
    url: st.frames[String(details.frameId)] || st.pending || details.url,
  });
}

browser.webRequest.onErrorOccurred.addListener(onErrorOccurred, {
  urls: ["<all_urls>"],
  types: ["sub_frame"],
});

/* ------------------------------------------------------------------ *
 * Media players (shown in the sidebar)
 *
 * Content scripts push snapshots; the map is mirrored to the in-memory session so
 * it survives the background page being suspended.
 * ------------------------------------------------------------------ */

const players = new Map();
const playersReady = session
  .get("players")
  .then((o) => {
    for (const p of o.players || []) players.set(p.key, p);
  })
  .catch(() => {});

let saveTimer = null;
function savePlayers() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => session.set({ players: [...players.values()] }).catch(() => {}), 300);
}

const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const httpsUrl = (v) => {
  try {
    const u = new URL(v);
    return u.protocol === "https:" ? u.href : "";
  } catch (_) {
    return "";
  }
};
const iconUrl = (v) => {
  if (typeof v !== "string") return "";
  if (/^data:image\//i.test(v)) return v.length <= 20000 ? v : "";
  return v.length <= 600 ? httpsUrl(v) : "";
};
const playerKey = (tabId, frameId, id) => `${tabId}:${frameId}:${id}`;
const notifySidebar = (msg) => browser.runtime.sendMessage(msg).catch(() => {});

async function updateBadge() {
  const playing = [...players.values()].some((p) => !p.paused);
  try {
    await browser.browserAction.setBadgeText({ text: playing ? "\u266a" : "" });
    if (playing) await browser.browserAction.setBadgeBackgroundColor({ color: "#5b4bdb" });
  } catch (_) {
    // ignore
  }
}

async function mediaUpdate(raw, tab, frameId) {
  await playersReady;
  if (!raw || typeof raw !== "object" || raw.id === undefined) return;
  const id = str(String(raw.id), 16);
  const key = playerKey(tab.id, frameId, id);

  if (raw.removed) {
    const prev = players.get(key);
    if (players.delete(key) && !(prev && prev.dismissed)) notifySidebar({ type: "media-push", removed: key });
  } else {
    const player = {
      key,
      tabId: tab.id,
      frameId,
      id,
      title: str(raw.title, 200),
      artist: str(raw.artist, 200),
      artwork: httpsUrl(raw.artwork),
      site: hostOf(tab.url),
      favicon: iconUrl(tab.favIconUrl),
      paused: !!raw.paused,
      currentTime: num(raw.currentTime),
      duration: num(raw.duration),
      rate: num(raw.rate) || 1,
      volume: Math.min(1, Math.max(0, num(raw.volume))),
      muted: !!raw.muted,
      isVideo: !!raw.isVideo,
      hasPrev: !!raw.hasPrev,
      hasNext: !!raw.hasNext,
      at: Date.now(),
    };
    keepDismissed(players.get(key), player);
    players.set(key, player);
    if (!player.dismissed) notifySidebar({ type: "media-push", player });
  }
  savePlayers();
  updateBadge();
}

/*
 * Closing a card (✕ in the sidebar) pauses the media and hides the card until that
 * media plays again. While the pause is on its way the player is "pending": updates
 * that still say playing are the old state, not the user pressing play. Once a paused
 * update arrives it is "hidden", and the next playing update brings the card back.
 * A page that refuses the scripted pause (live streams...) gets its card back after
 * PAUSE_GRACE_MS, so nothing keeps playing without a card.
 */
const PAUSE_GRACE_MS = 3000;

function keepDismissed(prev, player) {
  if (!prev || !prev.dismissed) return;
  if (player.paused) {
    player.dismissed = "hidden";
    player.dismissedAt = prev.dismissedAt;
  } else if (prev.dismissed === "pending" && Date.now() - prev.dismissedAt < PAUSE_GRACE_MS) {
    player.dismissed = "pending";
    player.dismissedAt = prev.dismissedAt;
  }
}

function dismissPlayer(p) {
  p.dismissed = p.paused ? "hidden" : "pending";
  p.dismissedAt = Date.now();
  notifySidebar({ type: "media-push", removed: p.key });
  savePlayers();
}

function dropPlayers(tabId, frameId) {
  let changed = false;
  for (const [key, p] of players) {
    if (p.tabId === tabId && (frameId === undefined || p.frameId === frameId)) {
      players.delete(key);
      if (!p.dismissed) notifySidebar({ type: "media-push", removed: key });
      changed = true;
    }
  }
  if (changed) {
    savePlayers();
    updateBadge();
  }
}

async function mediaList() {
  await playersReady;
  for (const tabId of new Set([...players.values()].map((p) => p.tabId))) {
    browser.tabs.sendMessage(tabId, { type: "media-resync" }).catch(() => {});
  }
  return { players: [...players.values()].filter((p) => !p.dismissed) };
}

const MEDIA_ACTIONS = ["play", "pause", "seek", "volume", "mute", "prev", "next", "focus", "dismiss"];

async function mediaControl(msg) {
  await playersReady;
  const p = players.get(msg.key);
  if (!p || !MEDIA_ACTIONS.includes(msg.action)) return { ok: false };
  if (msg.action === "focus") {
    await browser.tabs.update(p.tabId, { active: true });
    try {
      const t = await browser.tabs.get(p.tabId);
      await browser.windows.update(t.windowId, { focused: true });
    } catch (_) {
      // ignore
    }
    return { ok: true };
  }
  if (msg.action === "dismiss") {
    const wasPlaying = !p.paused;
    dismissPlayer(p);
    if (!wasPlaying) return { ok: true };
  }
  const action = msg.action === "dismiss" ? "pause" : msg.action;
  await browser.tabs
    .sendMessage(p.tabId, { type: "media-cmd", id: p.id, action, value: msg.value }, { frameId: p.frameId })
    .catch(() => {});
  return { ok: true };
}

browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") dropPlayers(tabId);
}, { properties: ["status"] });

browser.tabs.onRemoved.addListener((tabId) => {
  clearState(tabId);
  dropPlayers(tabId);
});

/* ------------------------------------------------------------------ *
 * What's new: opened once after every update (never on a fresh install)
 * ------------------------------------------------------------------ */

browser.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason !== "update") return;
  const s = await getSettings().catch(() => DEFAULTS);
  if (!s.showReleaseNotes) return;
  browser.tabs.create({ url: browser.runtime.getURL("release-notes.html"), active: false });
});

/* ------------------------------------------------------------------ *
 * Messages from the content scripts
 * ------------------------------------------------------------------ */

async function handleMessage(msg, sender) {
  const tab = sender.tab;
  log("message", msg && msg.type, "tab", tab && tab.id);

  if (msg.type === "debug") {
    log(tab ? `content tab ${tab.id}` : "extension page", msg.where, ...(msg.args || []));
    return undefined;
  }

  // From the sidebar page (an extension page, so no tab).
  if (!tab) {
    if (msg.type === "media-list") return mediaList();
    if (msg.type === "media-control") return mediaControl(msg);
    return undefined;
  }

  switch (msg.type) {
    case "media-update": {
      await mediaUpdate(msg.player, tab, sender.frameId || 0);
      return undefined;
    }

    case "media-clear": {
      dropPlayers(tab.id, sender.frameId || 0);
      return undefined;
    }

    case "copy-key": {
      await onCopyKey(tab);
      return undefined;
    }

    case "glance-register": {
      if (!isHttpUrl(msg.url)) return { ok: false };
      await setState(tab.id, { open: true, at: Date.now(), pending: msg.url, frames: {} });
      log("glance registered", tab.id, msg.url);
      return { ok: true };
    }

    case "glance-close": {
      await clearState(tab.id);
      return { ok: true };
    }

    case "glance-nav": {
      // A link followed inside the Glance frame: tell the top frame (see glance.js).
      if (!isHttpUrl(msg.url)) return undefined;
      const st = await getState(tab.id);
      if (st.open) await setState(tab.id, { ...st, pending: msg.url, at: Date.now() });
      await sendToTop(tab.id, { type: "glance-nav", url: msg.url });
      return undefined;
    }

    case "glance-escape": {
      // Relayed from the (named) Glance frame when it has keyboard/mouse focus.
      await sendToTop(tab.id, { type: "glance-close-request" });
      return { ok: true };
    }

    case "glance-expand": {
      const st = await getState(tab.id);
      const known = Object.values(st.frames);
      const url = known.length ? known[known.length - 1] : msg.url;
      if (!isHttpUrl(url)) {
        log("glance-expand refused", url);
        return { ok: false };
      }
      log("glance-expand opening", url);
      await browser.tabs.create({
        url,
        active: true,
        openerTabId: tab.id,
        index: tab.index + 1,
      });
      await clearState(tab.id);
      return { ok: true };
    }

    case "opener-check": {
      // Only tabs that were opened from another tab (link, window.open...) qualify.
      if (typeof tab.openerTabId !== "number") return { eligible: false };
      try {
        await browser.tabs.get(tab.openerTabId);
        return { eligible: true };
      } catch (_) {
        return { eligible: false };
      }
    }

    case "back-close": {
      // Back pressed on the first page of a tab opened from another one.
      const openerId = tab.openerTabId;
      log("back-close", `tab ${tab.id} openerTabId=${openerId}`);
      if (typeof openerId !== "number") return { ok: false };
      try {
        await browser.tabs.update(openerId, { active: true });
      } catch (_) {
        return { ok: false };
      }
      await browser.tabs.remove(tab.id);
      return { ok: true };
    }

    default:
      return undefined;
  }
}

browser.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || typeof msg.type !== "string") return undefined;
  return handleMessage(msg, sender);
});
