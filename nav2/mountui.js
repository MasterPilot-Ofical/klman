"use strict";
// =====================================================================================
// How the board sits on the car: feeds mountcal.js from the rows, keeps what it learned, and shows it (More tab)
// =====================================================================================
const mcal = {
  cal: new MountCal.Cal(), lastSolve: -1e9, saveAt: 0, boot: NaN, wasReady: false, tried: false, recAt: 0, t: NaN,
  clear() { this.cal.reset(); this.lastSolve = -1e9; this.boot = NaN; this.wasReady = false; this.tried = false; },
  row(r) {
    if (rowKind(r) === 2 || !drm.carSetting) return;                       // (compact rows carry no motion)
    const t = v(r, "t_ms") / 1000, nf = v(r, "nav_flags", 0) | 0, live = bt.connected && !replay.on && !demo.on;
    if (!fin(t)) return;
    if (fin(this.t) && t < this.t - 1) this.clear();
    this.t = t;
    if (live && !this.tried) { this.tried = true; this.boot = Date.now() - t * 1000; this.restore(); }
    if (!(nf & NAV.RUNNING) || !(nf & NAV.HOME) || (nf & (NAV.FLIGHT | NAV.GPS_OFF)) || !(lastKnown("sig_h")[0] < 8)) return;
    const g = a => a.map(k => v(r, k)), f = g(["ax", "ay", "az"]), w = g(["gx", "gy", "gz"]).map(x => x * D2R), q = g(["qw", "qx", "qy", "qz"]), ve = g(["vel_e", "vel_n", "vel_u"]);
    if (![...f, ...w, ...q, ...ve].every(fin)) return;
    const was = this.cal.moved;
    if (!this.cal.add(t, f, w, q, ve, !!(nf & NAV.HEAD_GPS), lastKnown("yaw_sig")[0])) return;
    if (this.cal.moved && this.cal.moved !== was) { this.wasReady = false; logMsg(`--- the board seems to have moved (${this.cal.moved}): learning again how it sits ---`); if (live) toast("The board moved: learning again how it sits"); }
    if (t - this.lastSolve < 2 && t >= this.lastSolve) return;
    this.lastSolve = t; const s = this.cal.solve(); if (!s) return;
    if (s.ready && !this.wasReady) { this.wasReady = true; logMsg(`--- learned how the board sits on the car: ${this.words(s)} (after ${Math.round(s.drove)} s of driving) ---`); }
    if (drec.on && performance.now() - this.recAt > 5000) { this.recAt = performance.now(); const d = MountCal.describe(s); drec.phone("mount", [d.axis, d.yaw, s.sigma, d.pitch, d.roll, s.rx, s.rs, s.agree, s.ready ? 1 : 0]); }
    if (live && performance.now() - this.saveAt > 20000) { this.saveAt = performance.now(); this.save(); }
  },
  // kept until the flight computer is switched off: a reload of the page carries on with it
  PACK: m => [m.t, ...m.A, ...m.U, ...m.F, m.al, m.at, m.wd, m.w, m.V, m.vu, m.gr, m.hs || 0, m.ww, m.sd, m.sw].map(x => +x.toFixed(4)),
  UNPACK: a => ({ t: a[0], A: a.slice(1, 4), U: a.slice(4, 7), F: a.slice(7, 10), al: a[10], at: a[11], wd: a[12], w: a[13], V: a[14], vu: a[15], gr: a[16], hs: a[17] || 0, ww: a[18], sd: a[19], sw: a[20] }),
  save() {
    const c = this.cal, r = c.res; if (!r || !fin(this.boot)) return;
    store.set("mcal", { boot: this.boot, t: c.tLast, drove: c.drove, ready: !!(c.res && c.res.ready), s: c.s.slice(-400).map(this.PACK), c: c.c.slice(-200).map(this.PACK) });
    if (r.ready) { const o = store.get("mcalLast", []).filter(x => Math.abs(x.boot - this.boot) > 20000).slice(-4), d = MountCal.describe(r); o.push({ boot: this.boot, at: Date.now(), axis: d.axis, yaw: d.yaw, tilt: d.tilt, rx: r.rReady ? r.rx : null }); store.set("mcalLast", o); }
  },
  restore() {
    const o = store.get("mcal", null); if (!o || !(Math.abs(o.boot - this.boot) < 20000) || this.cal.s.length || !(o.t <= this.t + 1)) return;
    try { this.cal.s = o.s.map(this.UNPACK); this.cal.c = o.c.map(this.UNPACK); this.cal.drove = o.drove; this.cal.since = o.ready ? -1e9 : null; this.cal.solve(); this.wasReady = !!(this.cal.res && this.cal.res.ready); } catch (e) { this.cal.reset(); }
  },
  // ---- in words ----
  side: a => Math.abs(a) < 0.5 ? "straight ahead" : Math.abs(a) > 179.5 ? "straight back" : `${Math.abs(a).toFixed(0)}° to the ${a > 0 ? "left" : "right"} of forward`,
  words(r) { const d = MountCal.describe(r); return `its ${d.axis} arrow points ${this.side(d.yaw)} (± ${r.sigma.toFixed(0)}°), tilted ${d.tilt.toFixed(0)}°`; },
  status() {
    const r = this.cal.res, c = this.cal;
    if (!drm.carSetting) return "Off: More > Dead reckoning is set to a rocket / other.";
    if (r && r.ready) return "The board: " + this.words(r) + ".";
    return (c.moved ? `The board moved (${c.moved}). ` : "") + (c.drove > 0 ? `Learning: ${Math.round(c.drove)} s of driving so far. Speeding up, braking and a few turns teach it.` : "Not learned yet. It learns by itself in the first minute or so of driving, with a GPS fix.");
  },
  about: r => Math.hypot(r.rs, 0.15),        // (how far off it can easily be, m)
  fits(r) { return Math.abs(r.rx - car.boardFwd) <= Math.max(0.25, 1.5 * this.about(r)); },
  distance() {
    const r = this.cal.res, l = x => len(x, units === "ft" ? 1 : 2).join(" "); if (!r || !r.ready) return "";
    return r.rReady ? `From the turns: ${l(Math.abs(r.rx))} ${r.rx < 0 ? "behind" : "ahead of"} the rear wheels (± ${l(this.about(r))}). My car, below, says ${l(car.boardFwd)}${this.fits(r) ? ": they agree." : ". Measure it if you can: a tape measure is better than this."}` : "How far ahead of the rear wheels: not sure yet" + (r.rms < 0.2 ? ", it needs more turns." : ", the board shakes too much.");
  },
  details() {
    const r = this.cal.res, D = [], deg = x => fin(x) ? (x >= 0 ? "+" : "") + x.toFixed(1) + "°" : "--"; if (!r) return "Nothing yet.";
    const d = MountCal.describe(r), yawOf = (fwd, left) => Math.atan2(left[d.axis === "Y" ? 1 : 0], fwd[d.axis === "Y" ? 1 : 0]) * R2D, acc = yawOf(r.accFwd, v3cross(r.up, r.accFwd));
    D.push(`The board's ${d.axis} arrow, + is left of forward:`);
    D.push(`  from the pushes: ${deg(acc)} ± ${Math.hypot(r.sig, 1).toFixed(1)}° (${r.n} moments)`);
    D.push(r.nC >= 8 ? `  from the GPS course: ${deg(MountCal.wrap((d.yaw - r.courseOff) * D2R) * R2D)} ± ${Math.hypot(r.courseSpread, 1.5).toFixed(1)}° (${r.nC} moments), ${r.agree.toFixed(1)}° apart` : `  from the GPS course: needs a straight, steady stretch above ${units === "ft" ? "22 mph" : "36 km/h"}`);
    const L = drm.learner.ready() ? drm.learner.mount() : null;
    D.push(L ? `  without GPS (the purple line's own): ${deg(yawOf(L.fwd, L.right.map(x => -x)))}` : "  without GPS (the purple line's own): still learning");
    D.push(`Its ${d.axis} end up ${deg(d.pitch)}, its ${d.axis === "Y" ? "X" : "Y"} end up ${deg(d.roll)}`);
    D.push(`Pushes felt / expected: ${r.gain.toFixed(2)} (1.00 is right), left over ${r.rms.toFixed(2)} m/s²`);
    D.push(fin(r.rs) ? `Ahead of the rear wheels: ${r.rx.toFixed(2)} ± ${Math.hypot(r.rs, 0.15).toFixed(2)} m` : "Ahead of the rear wheels: no turns yet");
    if (this.cal.moved) D.push("Learned again because " + this.cal.moved);
    const old = store.get("mcalLast", []).filter(x => !(Math.abs(x.boot - this.boot) < 20000)).slice(-3).reverse();
    for (const o of old) D.push(`${new Date(o.at).toLocaleDateString([], { month: "short", day: "numeric" })}: ${o.axis} ${deg(o.yaw)}, tilted ${o.tilt.toFixed(0)}°${o.rx === null ? "" : `, ${o.rx.toFixed(2)} m ahead`}`);
    return D.join("\n");
  },
  show() {                                   // a few times a second while More is open
    $("mcText").textContent = this.status(); $("mcDist").textContent = this.distance(); $("mcMore").textContent = this.details();
    const r = this.cal.res; $("mcUse").style.display = r && r.rReady && !this.fits(r) ? "" : "none";
    this.draw();
  },
  draw() {                                   // the car from above, the board on it with its arrow
    const [p, w, h] = fitCanvas($("mcCar")), r = this.cal.res, k = Math.min((h - 30) / car.length, w / car.width / 2), cx = w / 2, top = 22, W = car.width * k, Lg = car.length * k;
    p.clearRect(0, 0, w, h);
    const rear = top + Lg * 0.5 + car.wheelbase * k / 2;                 // the rear axle (the wheels taken as centred on the car)
    p.fillStyle = "#3a404c"; for (const y of [rear, rear - car.wheelbase * k]) for (const s of [-1, 1]) p.fillRect(cx + s * W / 2 - 4, y - 0.33 * k, 8, 0.66 * k);
    p.fillStyle = "#2b303a"; p.strokeStyle = "#7d8391"; p.lineWidth = 1.5; p.beginPath(); p.moveTo(cx - W / 2, top + Lg * 0.12); p.quadraticCurveTo(cx - W / 2, top, cx, top); p.quadraticCurveTo(cx + W / 2, top, cx + W / 2, top + Lg * 0.12); p.lineTo(cx + W / 2, top + Lg * 0.97); p.quadraticCurveTo(cx + W / 2, top + Lg, cx + W * 0.42, top + Lg); p.lineTo(cx - W * 0.42, top + Lg); p.quadraticCurveTo(cx - W / 2, top + Lg, cx - W / 2, top + Lg * 0.97); p.closePath(); p.fill(); p.stroke();
    p.strokeStyle = "#4b5261"; p.beginPath(); p.moveTo(cx - W * 0.42, top + Lg * 0.3); p.quadraticCurveTo(cx, top + Lg * 0.23, cx + W * 0.42, top + Lg * 0.3); p.stroke();
    p.fillStyle = "#9aa0ad"; p.font = "12px -apple-system, sans-serif"; p.textAlign = "center"; p.fillText("front", cx, 14);
    const bx = cx - car.boardLeft * k, by = rear - car.boardFwd * k;
    if (r && r.ready) {
      const d = MountCal.describe(r), a = d.yaw * D2R, Ln = 0.3 * Lg, ex = bx - Math.sin(a) * Ln, ey = by - Math.cos(a) * Ln;
      p.strokeStyle = p.fillStyle = "#7bd88f"; p.lineWidth = 3; p.beginPath(); p.moveTo(bx, by); p.lineTo(ex, ey); p.stroke();
      p.beginPath(); p.moveTo(ex - Math.sin(a) * 9, ey - Math.cos(a) * 9); p.lineTo(ex + Math.cos(a) * 6, ey - Math.sin(a) * 6); p.lineTo(ex - Math.cos(a) * 6, ey + Math.sin(a) * 6); p.closePath(); p.fill();
      p.textAlign = "left"; p.font = "bold 13px -apple-system, sans-serif"; p.fillText(d.axis, bx - Math.sin(a) * Ln * 0.6 + 9, by - Math.cos(a) * Ln * 0.6);
    }
    p.fillStyle = r && r.ready ? "#7bd88f" : "#9aa0ad"; p.beginPath(); p.arc(bx, by, 5, 0, 7); p.fill();
  },
};
const v3cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
$("mcAgain").addEventListener("click", () => { mcal.cal.reset(); mcal.wasReady = false; store.set("mcal", null); toast("Learning again: drive, speed up, brake, take a few turns"); });
$("mcUse").addEventListener("click", () => { const r = mcal.cal.res; if (!r || !r.rReady) return; car.boardFwd = Math.round(r.rx * 100) / 100; carChanged(); carUi(); toast("My car now has the board " + len(car.boardFwd, 1).join(" ") + " ahead of the rear wheels"); });
$("mcCopy").addEventListener("click", async () => { try { await navigator.clipboard.writeText([mcal.status(), mcal.distance(), mcal.details()].filter(Boolean).join("\n")); toast("Copied"); } catch (e) { toast("Couldn't copy: take a screenshot instead"); } });
addEventListener("pagehide", () => { if (bt.connected) mcal.save(); });
