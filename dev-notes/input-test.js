"use strict";

const logEl = document.getElementById("log");
const block = document.getElementById("block");

function log(text, hit) {
  const line = document.createElement("div");
  line.textContent = `${new Date().toLocaleTimeString()}  ${text}`;
  if (hit) line.className = "hit";
  logEl.appendChild(line);
  logEl.scrollTop = logEl.scrollHeight;
}

const mods = (e) =>
  ["ctrlKey", "shiftKey", "altKey", "metaKey"].filter((k) => e[k]).map((k) => k.replace("Key", "")).join("+");

function watchMouse(win, where) {
  for (const type of ["mousedown", "mouseup", "auxclick"]) {
    win.addEventListener(
      type,
      (e) => {
        const nav = e.button === 3 || e.button === 4;
        if (!nav && e.button !== 1) return; // ignore ordinary left/right clicks
        let note = "";
        if (nav && type === "mouseup" && block.checked) {
          e.preventDefault();
          note = " → preventDefault()";
        }
        log(`[${where}] ${type} button ${e.button}${nav ? (e.button === 3 ? " (Back)" : " (Forward)") : ""}${note}`, nav);
      },
      true
    );
  }
}

watchMouse(window, "page");

window.addEventListener(
  "keydown",
  (e) => {
    if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
    const m = mods(e);
    log(`keydown ${m ? m + "+" : ""}${e.key} (code ${e.code})`, !!m);
  },
  true
);

/* History, so Back has somewhere to go */
const histEl = document.getElementById("hist");
const hashEl = document.getElementById("hash");
const showHistory = () => {
  histEl.textContent = String(history.length);
  hashEl.textContent = location.hash || "(none)";
};
let n = 0;
document.getElementById("push").addEventListener("click", () => {
  n += 1;
  location.hash = "step" + n;
});
window.addEventListener("hashchange", () => {
  log(`navigation: now at ${location.hash || "(no hash)"}`);
  showHistory();
});
showHistory();

/* Child frame (srcdoc, so it is a separate document like the Glance iframe) */
const child = document.getElementById("child");
child.srcdoc =
  '<body style="margin:0;display:grid;place-items:center;height:100vh;font:14px Arial;background:#f6f6fa">Press Back / Forward here</body>';
child.addEventListener("load", () => {
  try {
    watchMouse(child.contentWindow, "frame");
  } catch (err) {
    log("frame not reachable: " + err.message);
  }
});

/* Tracking parameters */
const tracked = new URL(location.href);
tracked.search = "?utm_source=test&utm_medium=x&fbclid=abc123";
tracked.hash = "";
document.getElementById("tracked").href = tracked.href;

document.getElementById("read").addEventListener("click", async () => {
  try {
    const text = await navigator.clipboard.readText();
    log(`clipboard: ${text}`, true);
  } catch (err) {
    log("clipboard read refused: " + err.message);
  }
});

document.getElementById("clear").addEventListener("click", () => logEl.replaceChildren());
log(`page loaded: ${location.href}`);
