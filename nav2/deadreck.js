"use strict";
// =====================================================================================
// Dead reckoning on the phone (the purple line): DRF.Filter fed with every row. It starts from
// the flight computer's position, speed and orientation; after that it never uses the GPS.
// =====================================================================================
const DR_CIRCLE = 2.5;                   // the circle: this many times the filter's own +-1 sigma (9 in 10 inside it on LOG_0021;
                                         // on the Dec 2026 drives, board outside on a shaking mount, the error was often 2-7x bigger)
const drm = {
  flt: new DRF.Filter({ car: false, cfg: { leverArm: car.boardFwd } }),   // the car rules switch on once the board's angle on the car is learned
  carSetting: store.get("drCar", true),  // More > Dead reckoning: riding in a car
  learner: new MountLearner.Learner(),   // how the board sits on the car (GPS-free)
  mountMsgT: -1e9,
  gpsEvery: store.get("drGpsEvery", 0),  // GPS updates for the dead reckoning: every this many seconds (0 = never: pure)
  lastGpsUpd: -1e9,
  want: null,                            // a restart asked for: done at the next row with a position
  headGpsDone: false,                    // car: restarted once the flight computer's heading was checked by the GPS
  pause: false,
  reset(forget) { this.flt.stop(); if (forget) { this.flt.carryBias = null; this.learner.reset(); } this.want = null; this.headGpsDone = false; },
  restart(reason) { this.want = reason; },
  setCar(on) { store.set("drCar", on); this.carSetting = on; this.restart(on ? "switched to car mode" : "switched to rocket / other mode"); },
  setGpsEvery(sec) {
    this.gpsEvery = sec; store.set("drGpsEvery", sec); this.lastGpsUpd = -1e9;
    logMsg(`--- dead reckoning: ${sec ? "a GPS fix every " + (sec < 60 ? sec + " s" : sec / 60 + " min") : "no GPS at all (pure dead reckoning)"} ---`);
  },
  mountReady() { return this.learner.ready(); },
  onRow(r) {
    if (this.pause) return;
    const t = v(r, "t_ms", NaN) / 1000;
    if (!fin(t)) return;
    const nf = v(r, "nav_flags", 0) | 0, flight = !!(nf & NAV.FLIGHT);
    const pos = ["pos_e", "pos_n", "pos_u"].map(k => v(r, k)), vel = ["vel_e", "vel_n", "vel_u"].map(k => v(r, k));
    const q = ["qw", "qx", "qy", "qz"].map(k => v(r, k));
    const ready = (nf & NAV.HOME) && pos.every(fin) && vel.every(fin) && q.every(fin) && Math.hypot(...q) > 0.5;
    const alt = v(r, "alt_m");
    // car: the flight computer's heading came from the compass (which a car throws off) until the
    // GPS track checked it: start again from there, once
    let f0 = ["ax", "ay", "az"].map(k => v(r, k));
    const w = ["gx", "gy", "gz"].map(k => v(r, k) * D2R);
    this.learner.add(t, f0, w);                                     // learns how the board sits on the car
    if (this.flt.on && this.carSetting && !this.headGpsDone && (nf & NAV.HEAD_GPS) && !flight) {
      this.headGpsDone = true;
      this.want = "the flight computer's heading was just checked by the GPS track (before that it came from the compass, which a car throws off)";
    }
    if (ready && (!this.flt.on || this.want)) {
      const was = this.flt.on;
      this.flt.stop();                     // keeps the sensor offsets it learned, for the new run
      const mount = this.carSetting && this.learner.ready() ? this.learner.mount() : null;
      this.flt.car = !!mount;              // car rules only once it knows which way the car points
      this.flt.start({ t, p: pos, v: vel, q, lat: v(r, "nav_lat"), alt: v(r, "nav_alt"), baro: fin(alt) && alt !== 0 ? alt : NaN,
                       still: !!(nf & NAV.STILL), sigH: v(r, "sig_h"), sigYawDeg: v(r, "yaw_sig"), mount });
      if (nf & NAV.HEAD_GPS) this.headGpsDone = true;
      this.lastGpsUpd = t;
      S.dr.push(null);
      logMsg(`--- dead reckoning (purple line) ${was ? "restarted" : "started"}: ${this.want || "home is set; it starts from the flight computer's position"} ---`);
      this.want = null;
      return;
    }
    if (!this.flt.on) return;
    // car: switch the car rules on as soon as the board's angle is learned; follow it if it changes
    if (this.carSetting && this.learner.ready() && t - (this.mountChk || 0) > 1) {
      this.mountChk = t;
      const m = this.learner.mount(), F = this.flt;
      const off = Math.acos(Math.max(-1, Math.min(1, m.fwd[0] * F.mFwd[0] + m.fwd[1] * F.mFwd[1] + m.fwd[2] * F.mFwd[2]))) * R2D;
      if (!F.car || off > 3) {
        const first = !F.car;
        F.car = true; F.setMount(m);
        if (first || t - this.mountMsgT > 120) {
          this.mountMsgT = t;
          logMsg(`--- dead reckoning: ${first ? "learned" : "relearned"} how the board sits on the car (tilted ${(Math.acos(Math.max(-1, Math.min(1, m.up[2]))) * R2D).toFixed(0)}° from level); the car rules are on ---`);
        }
      }
    }
    if (!this.carSetting && this.flt.car) this.flt.car = false;
    let f = f0;
    const hg = ["hgx", "hgy", "hgz"].map(k => v(r, k) * 9.80665);
    if (f.some(x => Math.abs(x) > DRF.CFG.satAcc) && hg.every(fin)) f = hg;     // the BNO086 is overloaded: high-g
    const baro = (v(r, "flags", 0) & 16) && fin(alt) && alt !== 0 ? alt : NaN;
    // flight computer v3.10: the BNO086's own orientation and the compass (no GPS in either)
    const x = {};
    if (S.col.bq_w !== undefined) {
      x.bq = ["bq_w", "bq_x", "bq_y", "bq_z"].map(k => v(r, k));
      const ma = v(r, "mag_acc", 3);
      if (!(ma < 1)) { x.magAz = v(r, "mag_az"); x.magUt = v(r, "mag_ut"); }
      x.decl = v(r, "decl_deg");
    }
    this.flt.step(t, f, w, baro, flight, x);
    // A correction can move the position at once (say the car stops: the speed it had built up was
    // wrong, so the position is too). Instead of a jump in the line, bend the last 20 s of it to
    // meet the new position, the way a smoother would; the end of the line is always the filter's.
    const jv = this.flt.jv;
    if (S.homeLL && Math.abs(jv[0]) + Math.abs(jv[1]) > 0.02) bendDr(jv, t, 20);
    // GPS updates for the dead reckoning, if asked for (More > Dead reckoning): a fresh fix,
    // moved on by how late it arrived
    if (this.gpsEvery > 0 && S.homeLL && fresh(r, "gps_lat") && (v(r, "flags", 0) & F_GPS) && v(r, "gps_fix", 0) > 0 && v(r, "gps_lat", 0) !== 0 && t - this.lastGpsUpd >= this.gpsEvery) {
      this.lastGpsUpd = t;
      const en = llToEN(S.homeLL, v(r, "gps_lat"), v(r, "gps_lon"));
      const sp = v(r, "gps_speed"), co = v(r, "gps_course") * D2R, lag = Math.min(1.5, Math.max(0, (v(r, "gps_lag_ms") || 0) / 1000));
      const moving = fin(sp) && sp > 1.5 && fin(co);
      const vE = moving ? sp * Math.sin(co) : NaN, vN = moving ? sp * Math.cos(co) : NaN;
      if (moving) { en[0] += vE * lag; en[1] += vN * lag; }
      const hd = v(r, "gps_hdop"), p0 = this.flt.p.slice();
      const before = enToLL(S.homeLL, p0[0], p0[1]); before.push(t);
      this.flt.gpsUpdate(en[0], en[1], Math.max(2, DRF.CFG.gpsPosSigma * (fin(hd) ? hd : 1.5)), vE, vN, DRF.CFG.gpsVelSigma);
      S.drGps.push(enToLL(S.homeLL, en[0], en[1])); if (S.drGps.length > 3000) S.drGps.splice(0, 500);
      // a GPS fix shows how far it had drifted: end the line where it had got to, start again where the fix put it
      if (Math.hypot(this.flt.p[0] - p0[0], this.flt.p[1] - p0[1]) > 3) { S.dr.push(before, null); this.gpsJumps = (this.gpsJumps || 0) + 1; }
    }
  },
  // how far the purple line is from the flight computer's (GPS) position, m
  gap(r) {                                // how far the purple line is from the GPS position, m
    const p = this.flt.p; if (!this.flt.on || !r) return NaN;
    // with GPS CUTOUT on the red line is dead reckoning too: compare with the last GPS fix instead
    if ((v(r, "nav_flags", 0) & NAV.GPS_OFF) && S.homeLL && S.gps.length) { const g = S.gps[S.gps.length - 1], en = llToEN(S.homeLL, g[0], g[1]); return Math.hypot(p[0] - en[0], p[1] - en[1]); }
    return Math.hypot(p[0] - v(r, "pos_e"), p[1] - v(r, "pos_n"));
  },
};
function attitudeQ(r) {                   // the orientation shown: with Set level, if any
  let q = ["qw", "qx", "qy", "qz"].map(k => v(r, k));
  if (!q.every(fin) || Math.hypot(...q) < 0.5) return null;
  const n = Math.hypot(...q); q = q.map(c => c / n);
  return level ? quatMul(q, level) : q;
}
