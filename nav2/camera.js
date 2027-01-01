"use strict";
// ---------------------------------------------------------------- camera and tilt sensor
const cal = Object.assign({ height: 1.3, fov: 66, pitch: 0, roll: 0, yaw: 0, tilt: true, lane: true, auto: true, lines: true, show: false, device: "", view: "camera" }, store.get("driveCal", {}));
if (cal.height === 1.2) cal.height = 1.3;     // (1.2 was the built-in height before version 5)
const ON_PHONE = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform || ""));
function saveCal() { store.set("driveCal", cal); }
const cam = {
  on: false, err: "", stream: null, name: "", fps: NaN, list: [], slow: null, yrs: [], agree: [0, 0], ori: null, oriOk: false, oriAsked: false, pitch: 0, roll: 0,
  async start() {                          // the camera view
    const ok = await this.open(); cal.view = ok ? "camera" : "chase"; if (ok) saveCal();
    return ok;
  },
  // just the camera (the drive recording needs it in the drawn view too). Asked twice while it's still opening: one camera.
  open() { if (this.on) return Promise.resolve(true); return this.opening || (this.opening = this.openOne().finally(() => { this.opening = null; })); },
  async openOne() {
    const vid = $("camVideo");
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.err = "This browser can't open the camera" + (navigator.bluetooth ? " (Bluefy may not have camera access: see the note in Adjust)" : "") + ". Showing the drawn view instead.";
      return false;
    }
    try {
      this.stream = ON_PHONE && !cal.device
        ? await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } } })
        : await this.pickFastest();
      await this.show();
      this.on = true; this.err = ""; this.measure();
      return true;
    } catch (e) {
      this.err = (e.name === "NotAllowedError" ? "Camera permission was refused" : "The camera didn't start (" + (e.message || e.name) + ")") + ". Showing the drawn view instead.";
      return false;
    }
  },
  async show() { const vid = $("camVideo"); vid.srcObject = this.stream; vid.muted = true; vid.setAttribute("playsinline", ""); await vid.play().catch(() => {}); this.name = this.stream.getVideoTracks()[0].label || "camera"; },
  // ---- on a computer: the phone as a webcam (Iriun) if it's there, at the highest rate it really gives
  async cameras() { try { this.list = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "videoinput"); } catch (e) { this.list = []; } return this.list; },
  async pickFastest() {
    const ask = v => navigator.mediaDevices.getUserMedia({ audio: false, video: v }), end = s => s && s.getTracks().forEach(t => t.stop());
    let l = await this.cameras(), first = null;
    if (!l.some(d => d.label)) { first = await ask(true); l = await this.cameras(); }          // (names only show once the camera is allowed)
    const d = l.find(d => cal.device && d.label === cal.device) || l.find(d => /iriun/i.test(d.label)) || l.find(d => /droidcam|camo|epoccam|ivcam/i.test(d.label)) || l[0];
    end(first); if (!d) throw new Error("no camera found");
    const id = { deviceId: { exact: d.deviceId } }, known = store.get("camMode", {})[d.label], size = { width: { ideal: 1920 }, height: { ideal: 1080 } };
    if (known) { try { return await ask({ ...id, width: { ideal: known.w }, height: { ideal: known.h }, frameRate: { ideal: known.fps } }); } catch (e) { /* (it offers something else now) */ } }
    let s = await ask({ ...id, ...size, frameRate: { ideal: 60 } }); const t = s.getVideoTracks()[0], cap = t.getCapabilities ? t.getCapabilities() : {}, top = Math.min(120, cap.frameRate && cap.frameRate.max || 30);
    // its fastest mode first, then the usual ones; kept if the pictures really come that fast
    let best = null;
    for (const fps of [...new Set([Math.round(top), 60, 30])].filter(f => f <= top + 0.5)) {
      end(s); s = null;
      try { s = await ask({ ...id, ...size, frameRate: { min: fps * 0.95, ideal: fps } }); } catch (e) { continue; }
      this.stream = s; await this.show(); this.trying = fps; const got = await this.rate(1800), st = s.getVideoTracks()[0].getSettings();
      if (!best || got > best.got * 1.15) best = { got, fps, w: st.width, h: st.height };
      if (got > fps * 0.8) break;
    }
    this.trying = 0;
    if (best) { const all = store.get("camMode", {}); all[d.label] = { w: best.w, h: best.h, fps: best.fps }; store.set("camMode", all); const st = s && s.getVideoTracks()[0].getSettings(); if (s && Math.abs(st.frameRate - best.fps) < 2 && st.width === best.w) return s; }
    end(s); return ask({ ...id, ...(best ? { width: { ideal: best.w }, height: { ideal: best.h }, frameRate: { ideal: best.fps } } : size) });
  },
  rate(ms) {                               // pictures a second that really arrive
    const vid = $("camVideo"); if (!("requestVideoFrameCallback" in HTMLVideoElement.prototype)) return Promise.resolve(30);
    return new Promise(done => { let a = null, n = 0, over = false; const end = (t, k) => { if (over) return; over = true; done(a && t > a.t ? (k - a.k) / (t - a.t) * 1000 : 0); };
      const tick = (now, m) => { if (!a) a = { t: now, k: m.presentedFrames }; n = m.presentedFrames; if (now - a.t >= ms) end(now, n); else if (!over) vid.requestVideoFrameCallback(tick); };
      vid.requestVideoFrameCallback(tick); setTimeout(() => end(performance.now(), n), ms * 2); });
  },
  async measure() { const s = this.stream; while (this.on && this.stream === s) { this.fps = await this.rate(4000); await new Promise(r => setTimeout(r, 4000)); } },
  async use(label) { if (this.opening) await this.opening; cal.device = label; saveCal(); if (!this.on) return; this.stop(true); lane.reset(); await this.start(); driveHud(true); },
  stop(force) { if (drec.on && !force) return; if (this.stream) this.stream.getTracks().forEach(t => t.stop()); this.stream = null; this.on = false; $("camVideo").srcObject = null; },
  async startTilt() {                      // the phone's own tilt (so bumps and a tilted mount don't move the path)
    if (this.oriAsked) return; this.oriAsked = true;
    try {
      if (typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function") {
        const ans = await DeviceOrientationEvent.requestPermission();
        if (ans !== "granted") { this.oriErr = "motion sensor permission refused"; return; }
      }
      window.addEventListener("deviceorientation", e => this.onOri(e));
      if (typeof DeviceMotionEvent !== "undefined" && typeof DeviceMotionEvent.requestPermission === "function") { const a = await DeviceMotionEvent.requestPermission().catch(() => ""); if (a !== "granted") return; }
      window.addEventListener("devicemotion", e => this.onTurn(e));
    } catch (e) { this.oriErr = e.message || String(e); }
  },
  onOri(e) {
    if (e.beta === null || e.gamma === null) return;
    // the phone's turn (W3C: Rz(alpha) Rx(beta) Ry(gamma)), without the compass part; the rear camera
    // looks out of the back (-z), and the picture's "up" depends on how the screen is turned
    const R = mmul(rotX(e.beta * D2R), rotY(e.gamma * D2R));
    const ang = (typeof window.orientation === "number" ? window.orientation : (screen.orientation && screen.orientation.angle) || 0) * D2R;
    const Fw = [-R[0][2], -R[1][2], -R[2][2]], up = mvec(R, [Math.sin(ang), Math.cos(ang), 0]), rt = mvec(R, [Math.cos(ang), -Math.sin(ang), 0]);
    const p = Math.asin(Math.max(-1, Math.min(1, Fw[2]))), rl = Math.atan2(rt[2], up[2]);
    const now = performance.now(), k = this.ori ? Math.min(1, (now - this.ori.t) / 250) : 1;   // smoothed over ~1/4 s
    this.pitch += k * (p - this.pitch); this.roll += k * wrapPi(rl - this.roll);
    // slower: where the phone usually points (bumps and braking are what's left over)
    const dt = this.ori ? Math.min(0.5, (now - this.ori.t) / 1000) : 1e9; if (!this.slow) this.slow = { p2: p, p: p, r: rl };
    const s = this.slow, kk = tau => Math.min(1, dt / tau); s.p2 += kk(2) * (p - s.p2); s.p += kk(15) * (p - s.p); s.r += kk(15) * wrapPi(rl - s.r);
    this.up = R[2].slice(); this.ori = { t: now }; this.oriOk = true;
  },
  // how fast the phone is being turned about straight up, 60 times a second (rad/s, clockwise +): smoother and sooner
  // than the radio. Only used once it has agreed with the flight computer through a few turns.
  onTurn(e) {
    const r = e.rotationRate; if (!r || !fin(r.alpha) || !this.up) return;
    const w = -(r.alpha * this.up[0] + r.beta * this.up[1] + r.gamma * this.up[2]) * D2R, now = performance.now(), q = this.yrs; q.push([now, w]); while (q.length > 120) q.shift();
  },
  turnAt(t) { const q = this.yrs; for (let i = q.length - 1; i >= 0; i--) if (q[i][0] <= t) return t - q[i][0] < 150 ? q[i][1] : NaN; return NaN; },
  turned(t0, t1) { let a = 0; const q = this.yrs; if (!q.length || q[0][0] > t0 || t1 - q[q.length - 1][0] > 100) return NaN; for (let i = 1; i < q.length; i++) { const u = Math.max(t0, q[i - 1][0]), w = Math.min(t1, q[i][0]); if (w > u) a += q[i][1] * (w - u) / 1000; } const l = q[q.length - 1]; if (t1 > l[0]) a += l[1] * (t1 - Math.max(t0, l[0])) / 1000; return a; },
  check(t, yr) { const w = this.turnAt(t); if (!fin(w) || !fin(yr)) return; const a = this.agree; a[0] = a[0] * 0.999 + yr * yr; a[1] = a[1] * 0.999 + (w - yr) ** 2; },
  turnOk() { return this.agree[0] > 1 && this.agree[1] < 0.15 * this.agree[0]; },
  tiltNow() { return cal.tilt && this.oriOk && performance.now() - this.ori.t < 1500; },
};
