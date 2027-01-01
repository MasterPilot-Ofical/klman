"use strict";
// ---------------------------------------------------------------- camera and tilt sensor
const cal = Object.assign({ height: 1.2, fov: 66, pitch: 0, roll: 0, yaw: 0, tilt: true, lane: true, view: "camera" }, store.get("driveCal", {}));
function saveCal() { store.set("driveCal", cal); }
const cam = {
  on: false, err: "", stream: null, ori: null, oriOk: false, oriAsked: false, pitch: 0, roll: 0,
  async start() {                          // the camera view
    const ok = await this.open(); cal.view = ok ? "camera" : "chase"; if (ok) saveCal();
    return ok;
  },
  async open() {                           // just the camera (the drive recording needs it in the drawn view too)
    if (this.on) return true;
    const vid = $("camVideo");
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.err = "This browser can't open the camera" + (navigator.bluetooth ? " (Bluefy may not have camera access: see the note in Adjust)" : "") + ". Showing the drawn view instead.";
      return false;
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } } });
      vid.srcObject = this.stream; vid.muted = true; vid.setAttribute("playsinline", ""); await vid.play().catch(() => {});
      this.on = true; this.err = "";
      return true;
    } catch (e) {
      this.err = (e.name === "NotAllowedError" ? "Camera permission was refused" : "The camera didn't start (" + (e.message || e.name) + ")") + ". Showing the drawn view instead.";
      return false;
    }
  },
  stop(force) { if (drec.on && !force) return; if (this.stream) this.stream.getTracks().forEach(t => t.stop()); this.stream = null; this.on = false; $("camVideo").srcObject = null; },
  async startTilt() {                      // the phone's own tilt (so bumps and a tilted mount don't move the path)
    if (this.oriAsked) return; this.oriAsked = true;
    try {
      if (typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function") {
        const ans = await DeviceOrientationEvent.requestPermission();
        if (ans !== "granted") { this.oriErr = "motion sensor permission refused"; return; }
      }
      window.addEventListener("deviceorientation", e => this.onOri(e));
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
    this.ori = { t: now }; this.oriOk = true;
  },
  tiltNow() { return cal.tilt && this.oriOk && performance.now() - this.ori.t < 1500; },
};
