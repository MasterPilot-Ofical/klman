"use strict";
// Which version this page is, and whether the site has a newer one. (A page left open in the browser stays on the old one:
// it never changes by itself, and it is never reloaded without a tap. The Windows program looks at the same site, and a new
// version is a download there.)
const DESKTOP = !!window.desktop, UPDATE_PAGE = DESKTOP ? "https://masterpilot-ofical.github.io/klman/nav2.html" : location.pathname;
const update = {
  v: +((/[?&]v=(\d+)/.exec((document.currentScript || {}).src || "") || [])[1] || 0), newer: 0, at: -1e9,
  async check() {                            // asks only the site this page came from
    if (!(DESKTOP || /^https?:$/.test(location.protocol)) || performance.now() - this.at < 60000) return; this.at = performance.now();
    try {
      const r = await fetch(UPDATE_PAGE + "?check=" + Date.now(), { cache: "no-store" }); if (!r.ok) return;
      const m = /nav2\/update\.js\?v=(\d+)/.exec(await r.text()); if (m && +m[1] > this.v) { this.newer = +m[1]; this.show(); }
    } catch (e) { /* no signal: try again later */ }
  },
  show() {
    $("verText").textContent = `Version ${this.v}` + (this.newer ? `. Version ${this.newer} is out.` : ""); $("verBtn").style.display = this.newer ? "" : "none";
    const sp = S.latest ? Math.hypot(lastKnown("vel_e")[0], lastKnown("vel_n")[0]) : 0;
    $("newVer").style.display = this.newer && !drec.on && !(sp > 1) && currentView !== "drive" ? "flex" : "none";      // (never while driving or recording, nor over the Drive view)
  },
  async go() {
    if (DESKTOP) { window.open("https://github.com/MasterPilot-Ofical/klman/releases/latest"); return; }
    if ((bt.connected || drec.on) && !await ask("Load the new version?", "The page reloads: it disconnects" + (drec.on ? " and the recording stops" : "") + ". Do this only while parked.", "Load it")) return;
    location.replace(location.pathname + "?v=" + this.newer);
  },
};
for (const b of ["verBtn", "newVerBtn"]) $(b).addEventListener("click", () => update.go());
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") update.check(); });
setInterval(() => { if (!update.newer) update.check(); }, 60000);
update.show(); update.check();
