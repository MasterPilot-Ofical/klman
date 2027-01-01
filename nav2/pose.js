"use strict";
// ---------------------------------------------------------------- where the car is and points
const pose = {
  src: "none", lat: NaN, lon: NaN, h: NaN, speed: 0, yawRate: 0, along: 0, ve: 0, vn: 0, acc: NaN,
  wall: 0, tData: NaN, rate: 1, rateAt: null, prevCourse: NaN, wrongFor: 0,
  phone: { id: null, last: null, err: "" }, fixes: [],
  want: store.get("poseSrc", "auto"),      // auto / fc (flight computer) / phone
  // a row from the flight computer
  fromRow(r) {
    if (this.want === "phone") return;
    const t = v(r, "t_ms", NaN) / 1000;
    const at = rowPosition(r); if (!at) return;
    const [lat, lon, from] = at;
    let ve = v(r, "vel_e"), vn = v(r, "vel_n");
    // compact rows (weak signal) carry the GPS position but no speed: work it out from the last second of fixes
    if (from === "gps" && !fin(v(r, "gps_speed"))) {
      const q = this.fixes, l = q[q.length - 1];
      if (l && !(t > l[2] && t - l[2] < 2)) q.length = 0;
      if (!q.length || l[0] !== lat || l[1] !== lon) q.push([lat, lon, t]);
      while (q.length > 2 && t - q[0][2] > 1.2) q.shift();
      const a = q[0], d = t - a[2];
      if (d > 0.5) { const [de, dn] = localFrame(a[0], a[1]).en(lat, lon); ve = de / d; vn = dn / d; }
      else if (this.src === "fc") { ve = this.ve; vn = this.vn; }
    } else this.fixes.length = 0;
    if (!fin(ve) || !fin(vn)) { const sp = v(r, "gps_speed"), co = v(r, "gps_course") * D2R; ve = fin(sp) && fin(co) ? sp * Math.sin(co) : 0; vn = fin(sp) && fin(co) ? sp * Math.cos(co) : 0; }
    // turn rate about straight up, from the gyro (board axes) and the board's orientation: the same
    // however the board sits on the car
    let wUp = NaN;
    const q = ["qw", "qx", "qy", "qz"].map(k => v(r, k)), g = ["gx", "gy", "gz"].map(k => v(r, k) * D2R);
    if (q.every(fin) && g.every(fin) && Math.hypot(...q) > 0.5) { const R = quatMatrix(...q); wUp = R[2][0] * g[0] + R[2][1] * g[1] + R[2][2] * g[2]; }
    this.update("fc", lat, lon, ve, vn, fin(wUp) ? -wUp : NaN, t, v(r, "sig_h"));
    if (fin(wUp) && !(typeof replay !== "undefined" && replay.on)) cam.check(this.wall, -wUp);
  },
  // the phone's own GPS (used when there's no flight computer, or picked)
  startPhone() {
    if (this.phone.id !== null || !navigator.geolocation) { if (!navigator.geolocation) this.phone.err = "this browser has no GPS access"; return; }
    this.phone.id = navigator.geolocation.watchPosition(p => {
      if (drec.on) drec.phoneGps(p);
      const c = p.coords; this.phone.last = { c, t: performance.now() }; this.phone.err = "";
      if (this.want === "fc" || (this.want === "auto" && this.src === "fc" && performance.now() - this.wall < 3000)) return;
      const sp = fin(c.speed) && c.speed >= 0 ? c.speed : 0, hd = fin(c.heading) && sp > 0.5 ? c.heading * D2R : NaN;
      this.update("phone", c.latitude, c.longitude, fin(hd) ? sp * Math.sin(hd) : 0, fin(hd) ? sp * Math.cos(hd) : 0, NaN, p.timestamp / 1000, c.accuracy);
    }, e => { this.phone.err = e.code === 1 ? "location permission denied" : e.message; }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  },
  update(src, lat, lon, ve, vn, yawRate, t, acc) {
    const wall = src === "fc" ? rowWall(t) : performance.now();       // (a row held up on the way counts from when it was true)
    const dt = fin(this.tData) && this.src === src ? t - this.tData : NaN;
    if (this.src !== src) { this.h = NaN; this.rate = 1; this.rateAt = null; }
    // data seconds per real second (1 live; more in a fast replay), measured over half a second
    if (!this.rateAt || !(dt > 0 && dt < 1.5)) this.rateAt = [wall, t];          // (a gap or a jump: start again)
    else if (wall - this.rateAt[0] > 500) { this.rate += 0.5 * (Math.min(100, (t - this.rateAt[1]) / ((wall - this.rateAt[0]) / 1000)) - this.rate); this.rateAt = [wall, t]; }
    this.src = src; this.lat = lat; this.lon = lon; this.ve = ve; this.vn = vn; this.acc = acc;
    const sp = Math.hypot(ve, vn), course = Math.atan2(ve, vn);
    // speeding up or slowing down (m/s2), for the moments between two rows
    if (fin(dt) && dt > 0 && dt < 1.5) this.along += Math.min(1, dt / 0.5) * (Math.max(-8, Math.min(5, (sp - this.speed) / dt)) - this.along); else this.along = 0;
    this.speed = sp;
    const okDt = fin(dt) && dt > 0 && dt < 1.5;
    // no gyro: the turn rate from how the direction of travel changes
    if (!fin(yawRate)) {
      if (sp > 2.5 && fin(this.prevCourse) && okDt) yawRate = wrapPi(course - this.prevCourse) / dt;
      else yawRate = sp > 2.5 ? this.yawRate : 0;
    }
    this.prevCourse = sp > 2.5 ? course : NaN;
    this.yawRate += (okDt ? Math.min(1, dt / 0.15) : 1) * (yawRate - this.yawRate);
    // heading: turned by the gyro, pulled gently to the direction of travel while moving forwards.
    // (Far off it for a second at speed, or after a gap/jump in the data: take the direction of travel.)
    if (!fin(this.h) || (!okDt && sp > 2.5)) { this.h = sp > 2.5 ? course : this.h; this.wrongFor = 0; }
    else {
      if (okDt) this.h = wrapPi(this.h + yawRate * dt);
      const d = wrapPi(course - this.h);
      if (sp > 2.5 && Math.abs(d) < 2.0) this.h = wrapPi(this.h + d * (okDt ? 1 - Math.exp(-dt / (src === "fc" ? 0.8 : 0.4)) : 1));
      this.wrongFor = sp > 5 && Math.abs(d) >= 2.0 && okDt ? this.wrongFor + dt : 0;
      if (this.wrongFor > 1) { this.h = course; this.wrongFor = 0; }
    }
    this.tData = t; this.wall = wall;
  },
  // now, moved on by the time since the last update (so the picture moves smoothly at 60 frames/s)
  now() {
    if (!fin(this.lat)) return null;
    const age = (performance.now() - this.wall) / 1000;
    if (age > 30) return null;
    const a = typeof replay !== "undefined" && replay.on && !replay.playing ? 0 : Math.min(1.0, age * (this.rate || 1));   // (a paused replay: stay put)
    const [M, Nr] = radii(this.lat);
    // the phone's own turn sensor since then, if it has shown it agrees (live only); else the last turn rate
    const live = this.src === "fc" && cam.turnOk() && !(typeof replay !== "undefined" && replay.on), tw = live ? cam.turned(this.wall, this.wall + a * 1000) : NaN, yr = live ? cam.turnAt(performance.now()) : NaN;
    const g = this.speed > 1 ? a + Math.max(-this.speed / 2, 0.5 * this.along * a * a) / this.speed : a;      // (slowing down or speeding up meanwhile)
    return { lat: this.lat + this.vn * g / M * R2D, lon: this.lon + this.ve * g / (Nr * Math.cos(this.lat * D2R)) * R2D,
             h: fin(this.h) ? this.h + (fin(tw) ? tw : this.yawRate * a) : NaN, speed: Math.max(0, this.speed + this.along * a), yawRate: fin(yr) ? yr : this.yawRate, acc: this.acc, src: this.src, stale: age > 3 };
  },
};
