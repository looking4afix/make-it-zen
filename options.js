"use strict";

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

const $ = (id) => document.getElementById(id);

for (const el of document.querySelectorAll("[data-i18n]")) {
  el.textContent = browser.i18n.getMessage(el.dataset.i18n);
}

async function load() {
  const s = await browser.storage.sync.get(DEFAULTS);
  $("copyEnabled").checked = !!s.copyEnabled;
  $("copyShortcut").value = s.copyShortcut;
  $("glanceEnabled").checked = !!s.glanceEnabled;
  $("backCloses").checked = !!s.backCloses;
  $("mediaEnabled").checked = !!s.mediaEnabled;
  $("sessionAccess").checked = !!s.sessionAccess;
  $("showReleaseNotes").checked = !!s.showReleaseNotes;
  $("glanceModifier").value = s.glanceModifier;
  $("glanceSize").value = s.glanceSize;
  $("sizeOut").textContent = `${s.glanceSize}%`;
}

function save() {
  const size = Number($("glanceSize").value);
  $("sizeOut").textContent = `${size}%`;
  return browser.storage.sync.set({
    copyEnabled: $("copyEnabled").checked,
    copyShortcut: $("copyShortcut").value,
    glanceEnabled: $("glanceEnabled").checked,
    glanceModifier: $("glanceModifier").value,
    glanceSize: size,
    backCloses: $("backCloses").checked,
    mediaEnabled: $("mediaEnabled").checked,
    sessionAccess: $("sessionAccess").checked,
    showReleaseNotes: $("showReleaseNotes").checked,
  });
}

for (const id of ["copyEnabled", "glanceEnabled", "glanceModifier", "glanceSize", "backCloses", "mediaEnabled", "sessionAccess", "showReleaseNotes"]) {
  $(id).addEventListener("input", save);
  $(id).addEventListener("change", save);
}

/* Shortcut field: click it and press the keys Firefox's "Copy Tab URL" uses (about:keyboard).
   Same format as glance.js (shortcutOf): "Ctrl+Shift+C". Backspace/Delete restores the default. */
const MODIFIER_KEYS = ["Control", "Shift", "Alt", "Meta", "OS", "AltGraph"];

function shortcutOf(e) {
  let key = e.key;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (key.length === 1) key = key.toUpperCase();
  const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Meta"].filter(Boolean);
  return [...mods, key].join("+");
}

$("copyShortcut").addEventListener("keydown", (e) => {
  if (e.key === "Tab") return;
  e.preventDefault();
  const field = $("copyShortcut");
  if (e.key === "Escape") {
    field.blur();
    return;
  }
  if ((e.key === "Backspace" || e.key === "Delete") && !e.ctrlKey && !e.altKey && !e.metaKey) {
    field.value = DEFAULTS.copyShortcut;
  } else if (MODIFIER_KEYS.includes(e.key)) {
    return;
  } else if (!e.ctrlKey && !e.altKey && !e.metaKey && !/^F\d{1,2}$/.test(e.key)) {
    return; // a plain letter would fire while typing in pages
  } else {
    field.value = shortcutOf(e);
  }
  save();
});

load();
