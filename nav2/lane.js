"use strict";
// ---------------------------------------------------------------- the car's own lane, from the camera
// Small copies of the camera picture go to the lane finder (roadeye.js, in a worker). What comes back: where the lane
// runs, how sure that is, and how the camera sits. drawDrive() takes its path from here.
const LANE_BACK = 0.045;                   // s: how long before its time stamp a picture was taken, if the browser doesn't say
const lane = {
  res: null, resAt: 0, use: 0, busy: 0, gap: 66, sent: 0, frameT: 0, started: null, worker: null, job: null, err: "", ms: 0, grab: 0, pics: [], drawn: [], first: true, moved: 0,
  size: ON_PHONE ? 640 : 800,              // the picture's long side, px (a computer has the power for more)
  saved() { const s = store.get("laneCal", null), o = this.shape(); return s && s.o === o && s.cam === cam.name ? s : null; },
  shape() { const v = $("camVideo"); return v.videoWidth >= v.videoHeight ? "wide" : "tall"; },
  // what the finder starts from: what was learned last time with this camera, else the tilt sensor and the sliders
  start() {
    const s = this.saved(), t = cam.tiltNow() && cam.slow;
    if (s && !(t && Math.abs(s.pitch - cam.slow.p) > 0.1)) return { pitch: s.pitch, yaw: s.yaw, height: s.height, known: true };
    return { pitch: (t ? cam.slow.p : 0) + cal.pitch * D2R, yaw: cal.yaw * D2R, height: cal.height };
  },
  reset(forget) { this.res = null; this.use = 0; this.first = true; this.ref = null; if (forget) store.set("laneCal", null); },
  // ---- pictures in
  loop() {                                 // once per camera picture (or per screen refresh, where the browser can't say)
    const vid = $("camVideo"); if (this.started === cam.stream) return; const me = this.started = cam.stream; if (!me) return;
    const has = "requestVideoFrameCallback" in HTMLVideoElement.prototype;
    const tick = (now, m) => { if (this.started !== me) return; if (!cam.on) { this.started = null; return; } if (m) { this.frameT = m.captureTime > 0 && Math.abs(now - m.captureTime) < 1000 ? m.captureTime : now - LANE_BACK * 1000; } else this.frameT = now - LANE_BACK * 1000; this.picture(vid, this.frameT); has ? vid.requestVideoFrameCallback(tick) : requestAnimationFrame(tick); };
    has ? vid.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
  },
  picture(vid, t) {
    const now = performance.now(), W = vid.videoWidth, H = vid.videoHeight;
    if (!cal.lines || cal.view !== "camera" || currentView !== "drive" || document.hidden || !W || now - this.sent < this.gap - 4 || (this.busy && now - this.busy < 2000)) return;
    const p = pose.now(); if (!p) return; const k = this.size / Math.max(W, H), w = Math.round(W * k / 4) * 4, h = Math.round(H * k / 4) * 4;
    const c = this.cv || (this.cv = document.createElement("canvas")); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; this.cx = null; this.reset(); }
    const x = this.cx || (this.cx = c.getContext("2d", { willReadFrequently: true })); x.imageSmoothingQuality = "medium"; x.drawImage(vid, 0, 0, w, h); const im = x.getImageData(0, 0, w, h);
    const yt = cam.turnOk() ? cam.turnAt(t) : NaN, tilt = cam.tiltNow() && cam.slow, st = this.start();
    // the phone was moved in its holder: start over
    if (tilt && this.ref) { const off = Math.hypot(cam.slow.p2 - this.ref[0], wrapPi(cam.slow.r - this.ref[1])); this.moved = off > 0.17 ? this.moved + (now - this.sent) : 0; if (this.moved > 2500) { this.moved = 0; this.reset(true); logMsg("--- the phone was moved: learning the camera again ---"); } }
    if (tilt && !this.ref && this.res && this.res.pct > 0.5) this.ref = [cam.slow.p, cam.slow.r];
    const q = { data: im.data.buffer, w, h, f: (Math.max(w, h) / 2) / Math.tan(cal.fov / 2 * D2R), m: { t: t / 1000, v: p.speed * (pose.rate > 1.5 || pose.rate < 0.5 ? pose.rate : 1), yr: fin(yt) ? yt : p.yawRate || 0 },
      start: st, roll: (tilt ? cam.slow.r : 0) + cal.roll * D2R, ahead: car.wheelbase - 0.4, reset: this.first, show: cal.show,
      fixed: cal.auto ? null : { pitch: (tilt ? cam.slow.p : 0) + cal.pitch * D2R, yaw: cal.yaw * D2R, height: cal.height } };
    this.first = false; this.busy = this.sent = now; this.grab += 0.1 * (performance.now() - now - this.grab);
    if (!this.worker && !this.job) this.open();
    if (this.worker) this.worker.postMessage(q, [q.data]); else this.done(this.job.run(q));
  },
  open() {
    const inPage = () => { this.worker = null; this.job = new RoadEye.Job(); this.first = true; this.busy = 0; };
    try { this.worker = new Worker("nav2/roadworker.js?v=" + update.v); this.worker.onmessage = e => this.done(e.data); this.worker.onerror = e => { e.preventDefault && e.preventDefault(); inPage(); }; }
    catch (e) { inPage(); }                // (opened straight from a folder)
  },
  // ---- answers out
  done(r) {
    const now = performance.now(); this.busy = 0; if (r.err) { this.err = r.err; this.first = true; return; }
    this.err = ""; this.res = r; this.resAt = now; this.ms += 0.1 * (r.ms - this.ms); this.pics.push(now); while (now - this.pics[0] > 2000) this.pics.shift();
    if (drec.on && now - (this.wrote || 0) > 500) { this.wrote = now; drec.phone("lane", [r.on ? 1 : 0, r.conf, ...r.x, r.reach, r.pitch, r.yaw, r.height, r.pct, this.use], r.t * 1000); }
    if (cal.auto && r.pct > 0.7 && now - (this.kept || 0) > 10000) { this.kept = now; store.set("laneCal", { pitch: r.pitch, yaw: r.yaw, height: r.height, o: this.shape(), cam: cam.name }); }
    // no more work than the phone can do: the screen comes first (and a low battery)
    const d = this.drawn, fps = d.length > 20 ? (d.length - 1) / (d[d.length - 1] - d[0]) * 1000 : 60, least = this.low ? 125 : ON_PHONE ? 62 : 33;
    if (fps < 28) this.gap = Math.min(250, this.gap * 1.03); else if (fps > 40) this.gap = Math.max(least, Math.max(r.ms, this.grab) * 1.5, this.gap * 0.98); else this.gap = Math.max(least, this.gap);
  },
  rate() { const p = this.pics; return p.length > 2 && performance.now() - p[p.length - 1] < 1000 ? (p.length - 1) / (p[p.length - 1] - p[0]) * 1000 : 0; },
  fresh() { return this.res && performance.now() - this.resAt < 700; },
  // the camera as learned (null: not yet, or set by hand)
  camera() { if (!cal.auto) return null; if (this.res && this.res.pct >= 0.3) return this.res; const s = this.start(); return s.known ? { pitch: s.pitch, yaw: s.yaw, height: s.height, x: [0, 0, 0, 0, 0, 0], on: false } : null; },
  // ---- the lane now: the last answer, moved on by what the car did since that picture was taken
  now(p) {
    const now = performance.now(), dt = Math.min(0.1, (now - (this.stepT || now)) / 1000), r = this.res; this.stepT = now; this.drawn.push(now); while (now - this.drawn[0] > 2000) this.drawn.shift();
    this.loop();
    const good = r && r.on && this.fresh() && cal.view === "camera" && (r.conf > 0.5 || (this.use > 0.3 && r.conf > 0.33)) && r.pct > 0.25;
    this.use = Math.max(0, Math.min(1, this.use + (good ? 1 : -1) * dt / 0.6));
    if (good) this.good = { ...r }; if (!this.use || !this.good) return null;
    const g = this.good, a = Math.max(0, Math.min(0.8, this.frameT / 1000 - g.t)), tw = cam.turnOk() ? cam.turned(g.t * 1000, this.frameT) : NaN, x = g.x.slice(), ds = p.speed * a, dth = fin(tw) ? tw : p.yawRate * a;
    x[0] += (x[2] + g.yaw) * ds - dth * g.ahead; x[2] += x[3] * ds - dth; x[3] += x[5] * ds;
    return { x, reach: Math.max(0, g.reach - ds), conf: g.conf, yaw: g.yaw, q: g.q, yel: g.yel };
  },
  at(l, z, side) { const x = l.x; return x[0] + (side || 0) * x[1] / 2 + x[2] * z + x[3] * z * z / 2 + x[5] * z * z * z / 6; },
  // a point of the lane as [E, N] from the car (z along the camera's direction, like everything in the finder)
  world(l, h, z, side) { const a = h + l.yaw, x = this.at(l, z, side); return [z * Math.sin(a) + x * Math.cos(a), z * Math.cos(a) - x * Math.sin(a)]; },
  // m driven, for the chevrons when there's no route
  gone(p) { const t = performance.now(); this.m = (this.m || 0) + p.speed * Math.min(0.2, (t - (this.mT || t)) / 1000); this.mT = t; return this.m; },
  // m to a turn on the route: the lane lines say nothing about it
  toTurn() { const [s, d] = navi.next(); return navi.route && s && fin(d) && (/turn|end of road|roundabout|rotary|fork|ramp|arrive/.test(s.type) && s.modifier !== "straight") ? d : Infinity; },

  // ---- the path to draw: the middle of the lane as far as it was seen, then the route (or nothing)
  // route: from routeAhead(), usual: the sideways shift used without lanes -> [[E, N, m ahead, opacity], ...] or null
  path(p, route, usual) {
    const cam_ = cal.view === "camera", dim = cam_ && cal.lines ? 0.6 : 1, l = this.now(p), use = l ? this.use : 0, base = route && route.length > 1 ? route : null, turn = this.toTurn();
    const R0 = l ? Math.min(l.reach + 6, 48, turn - 10) : 0, k = l && R0 > 6 ? use : 0, op = l ? 0.35 + 0.65 * Math.min(1, l.conf / 0.9) : 0;
    this.shown = k > 0.5;
    if (!k) return base ? this.along(base, usual, () => dim) : null;
    if (!base) { const out = []; for (let s = 0; s <= R0 + 8; s += 2) { const q = this.world(l, p.h, s, 0); out.push([q[0], q[1], s, k * op * Math.max(0, Math.min(1, (R0 + 8 - s) / 10))]); } return out; }
    // where the lane meets the route: how far beside the route line it is there
    const j = base.reduce((b, q) => Math.abs(q[2] - R0) < Math.abs(b[2] - R0) ? q : b, base[0]), i = base.indexOf(j), a = base[Math.max(0, i - 1)], b = base[Math.min(base.length - 1, i + 1)], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, e = this.world(l, p.h, R0, 0);
    const off = Math.max(-7, Math.min(7, ((e[0] - j[0]) * (b[1] - a[1]) - (e[1] - j[1]) * (b[0] - a[0])) / L)), keep = cal.lane ? navi.lane : 0;
    const shift = s => usual(s) * (1 - k) + k * (s <= R0 ? off : keep + (off - keep) * Math.max(0, 1 - (s - R0) / 60));
    const mix = s => { const t = Math.max(0, Math.min(1, (s - R0) / 20)); return k * (1 - t * t * (3 - 2 * t)); };
    return this.along(base, shift, s => dim + (op - dim) * mix(s)).map(q => { const w = mix(q[2]); if (w <= 0) return q; const g = this.world(l, p.h, q[2], 0); return [q[0] * (1 - w) + g[0] * w, q[1] * (1 - w) + g[1] * w, q[2], q[3]]; });
  },
  along(line, shift, op) {                 // the route line, moved sideways (+ right)
    return line.map((q, i) => { const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1, o = shift(q[2]); return [q[0] + dy / L * o, q[1] - dx / L * o, q[2], op(q[2])]; });
  },
  // ---- words for the corner of the picture
  text() {
    if (!cam.on || cal.view !== "camera" || !cal.lines) return "";
    const r = this.res, one = r && Math.min(...r.q) < 0.15;
    const a = this.err ? "lane finder stopped" : this.shown ? (one ? "one lane line" : "lane lines") : navi.route ? "following the route" : "no lane lines";
    return a + (cal.auto && r && r.pct < 0.8 ? ` · learning the camera ${Math.round(100 * r.pct)}%` : "");
  },
  status() {                               // in Adjust
    const r = this.res, f = x => (x * R2D).toFixed(1) + "°"; if (!cal.auto) return "Set by hand.";
    const n = this.rate(), sp = n ? ` ${n.toFixed(0)} pictures/s, ${this.ms.toFixed(0)} ms each.` : "", c = this.camera();
    if (!c) return "Learns while you drive: a few seconds above about 15 mph." + sp;
    return `${r && r.pct >= 0.3 ? (r.pct > 0.8 ? "Learned" : `Learning: ${Math.round(100 * r.pct)}%`) : "From last time"}: tilt ${f(c.pitch)}, direction ${f(c.yaw)}, height ${units === "ft" ? (c.height / 0.3048).toFixed(1) + " ft" : c.height.toFixed(2) + " m"}.` + sp;
  },
  // ---- what the camera finds, drawn on top (Adjust > Show what the camera finds)
  debug(c, cm, W, H, sc, p) {
    const r = this.res; if (!cal.show || !r || !this.fresh()) return; const vid = $("camVideo"), vw = vid.videoWidth * sc, vh = vid.videoHeight * sc;
    if (r.dots) for (const d of r.dots) { c.fillStyle = d[2] ? "#ffb020" : "#ff4dff"; c.fillRect(W / 2 + (d[0] - 0.5) * vw - 1.5, H / 2 + (d[1] - 0.5) * vh - 1.5, 3, 3); }
    const h = p.h + r.yaw, hz = [-0.5, 0.5].map(a => cm.proj([Math.sin(h + a) * 1e4, Math.cos(h + a) * 1e4, 0])); c.strokeStyle = "rgba(255,209,102,0.8)"; c.lineWidth = 1; c.beginPath(); c.moveTo(hz[0][0], hz[0][1]); c.lineTo(hz[1][0], hz[1][1]); c.stroke();
    const l = { x: r.x, yaw: r.yaw }, side = s => Array.from({ length: 24 }, (_, i) => this.world(l, p.h, 4 + i * 2, s));
    if (r.on) { drawLine3(c, cm, side(-1), "#3ddc84", 2, 0); drawLine3(c, cm, side(1), "#3ddcdc", 2, 0); }
    // seen from above
    const bw = 92, bh = 170, x0 = 10, y0 = H - bh - 70, X = u => x0 + bw / 2 + u * 6.5, Y = z => y0 + bh - 8 - z * 3.2; c.fillStyle = "rgba(10,12,18,0.75)"; c.fillRect(x0, y0, bw, bh); c.save(); c.beginPath(); c.rect(x0, y0, bw, bh); c.clip();
    if (r.dots) for (const d of r.dots) { const b = d[4] + r.x[4]; if (b < 0.02) continue; const z = r.height / b, u = d[3] * z + Math.sin(r.yaw) * z; c.fillStyle = d[2] ? "#ffb020" : "#ff4dff"; c.fillRect(X(u) - 1, Y(z) - 1, 2, 2); }
    if (r.on) for (const [s, col] of [[-1, "#3ddc84"], [1, "#3ddcdc"], [0, "#3e7eff"]]) { c.strokeStyle = col; c.lineWidth = s ? 1.5 : 3; c.beginPath(); for (let z = 2; z < 50; z += 2) { const x = X(this.at(l, z, s) + r.yaw * z); z === 2 ? c.moveTo(x, Y(z)) : c.lineTo(x, Y(z)); } c.stroke(); }
    c.fillStyle = "#eef1f5"; c.fillRect(X(-1), Y(0), 13, 8); c.restore();
    c.fillStyle = "#fff"; c.font = "11px -apple-system, sans-serif"; c.fillText(`${Math.round(100 * r.conf)}% sure, ${r.ms.toFixed(0)} ms`, x0 + 4, y0 + 12);
  },
};
if (navigator.getBattery) navigator.getBattery().then(b => { const f = () => { lane.low = b.level < 0.2 && !b.charging; }; f(); b.addEventListener("levelchange", f); b.addEventListener("chargingchange", f); }).catch(() => {});
