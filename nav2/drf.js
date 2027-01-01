"use strict";
// ==== GPS-FREE DEAD RECKONING FILTER (begin) ====
// The purple line: where the flight computer is, worked out on the phone WITHOUT the GPS.
// An "error-state" Kalman filter with 18 numbers it keeps track of:
//   position East/North/Up (m), velocity (m/s), orientation (3 small turns), accelerometer
//   offset (3, m/s^2), gyro offset (3, rad/s), barometer offset (1, m), and how the board sits
//   in the car (2 small turns: left/right and nose up/down, car mode only).
// It moves them forward with every row's accelerometer (or the high-g accelerometer when the
// BNO086 is overloaded) and the turning: from the BNO086's own orientation (bq_* columns, flight
// computer v3.10: worked out 400 times a second inside the chip, so nothing is lost between rows)
// or else from the gyro reading in each row. Then it corrects them with what the other sensors say:
//   - the BNO086's own orientation: which way is down (v3.10)
//   - the compass: which way is north (mag_az, v3.10), when its reading is clean
//   - barometer: the height
//   - standing still (accelerometer steady at 1 g, gyro ~0): speed is 0, the gyro reading is
//     its own offset, and gravity shows which way is down
//   - car mode: a car doesn't slide sideways or up/down (allowing for the board sitting ahead of
//     the rear axle, which swings sideways in turns)
// The start (position, velocity, orientation) is taken from the flight computer's own filter at
// a restart; from then on nothing from the GPS is used, unless GPS updates are asked for
// (gpsUpdate, every N seconds: then it also learns the sensors' errors from them).
const DRF = (() => {
  const N = 18, IP = 0, IV = 3, IT = 6, IBA = 9, IBG = 12, IBH = 15, IMY = 16, IMP = 17;
  const D2R_ = Math.PI / 180, G0_ = 9.80665, ALL = Array.from({ length: N }, (_, i) => i);
  const CFG = {
    accNoise: 0.02,        // accelerometer white noise, m/s^2 per sqrt(Hz)... as velocity random walk, m/s/sqrt(s)
    accVib: 0.35,          // vibration seen in one accelerometer sample (each row is one sample, not an average), m/s^2
    gyrNoise: 0.004,       // gyro angle random walk, rad/sqrt(s) (about 0.23 deg/sqrt(s), allowing for model errors)
    gyrVib: 0.005,         // vibration in one gyro sample, rad/s
    accBiasRw: 0.002,      // accelerometer offset drift, m/s^2 per sqrt(s)
    gyrBiasRw: 0.0004 * D2R_ * 10, // gyro offset drift, rad/s per sqrt(s)
    baroRw: 0.08,          // barometer offset drift (weather, car ventilation), m per sqrt(s)
    baroSigma: 0.35,       // one 0.1 s average of the barometer, m
    zuptSigma: 0.02,       // standing still: speed, m/s
    zaruSigma: 0.05 * D2R_,// standing still: gyro offset, rad/s
    gravSigma: 0.03,       // standing still: accelerometer = gravity, m/s^2
    nhcSigmaLat: 0.25,     // car: sideways speed, m/s
    nhcSigmaUp: 0.10,      // car: up/down speed (suspension), m/s
    leverArm: 1.3,         // car: how far the board sits ahead of the rear axle, m
    stillWin: 0.5,         // standing still is judged over this long, s
    stillAccStd: 0.12,     // ... the accelerometer's size wobbles less than this, m/s^2
    stillGyro: 0.7,        // ... and the gyro reads less than this (rms), deg/s
    stillHold: 0.6,        // ... for at least this long before it counts, s
    satAcc: 7.6 * G0_,     // the BNO086 accelerometer tops out here: use the high-g one
    updEvery: 0.1,         // constraints are applied at most this often, s
    baInit: 0.15,          // accelerometer offset at a fresh start, m/s^2 (1 sigma)
    bgInit: 0.05 * D2R_,   // gyro offset at a fresh start, rad/s (1 sigma; the BNO086 calibrates its own gyro)
    tiltInit: 1.0 * D2R_,  // tilt at a restart, rad (1 sigma)
    // v2: the BNO086's own orientation and the compass (flight computer v3.10 columns)
    grvNoise: 0.0012,      // turning taken from the BNO086's orientation: error, rad/sqrt(s)
    grvTilt: 1.5 * D2R_,   // its "which way is down": error when driving steadily, rad
    grvTiltDyn: 5 * D2R_,  // ... extra when the car is speeding up / braking / turning hard (it leans), rad
    grvEvery: 0.5,         // how often the tilt is corrected from it, s
    magSigma: 4 * D2R_,    // compass heading error, rad
    magEvery: 0.5,         // how often the heading is corrected from it, s
    magFieldTol: 0.12,     // field strength more than this far (12%) from its usual value: disturbed, not used
    gpsPosSigma: 2.5,      // GPS updates (when asked for): position error per unit of HDOP, m
    gpsVelSigma: 0.4,      // ... speed error, m/s
    mountInit: 4 * D2R_,   // how well the board's direction in the car is known at the start, rad
    mountWobble: 0,        // how much the board rocks on its mount while driving, rad (1 sigma)
    cruiseGrav: 0,         // driving steadily: accelerometer = gravity, to this many m/s^2 (0 = off)
    holdPos: false,        // true: corrections other than the GPS fix the speed, orientation and offsets but never
                           // move the position (tested: no jumps, but 30-40% less accurate, so off; the phone
                           // bends the last 20 s of the drawn line to each correction instead)
    roughK: 0,             // how much of the measured roughness (row to row jumps) counts as error (0: off; tested, it made things worse)
    cruiseGyro: 2,         // ... "steadily" = gyro below this (rms over half a second), deg/s
  };

  // ---- small vector / matrix helpers (3-vectors are arrays, matrices arrays of rows) ----
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm = a => Math.hypot(a[0], a[1], a[2]);
  const unit = a => { const n = norm(a) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
  const qmul = (a, b) => [a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3], a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
                          a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1], a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]];
  const qnorm = q => { const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return q.map(c => c / n); };
  const qexp = r => {                     // rotation vector (rad) -> quaternion
    const a = norm(r);
    if (a < 1e-12) return [1, r[0] / 2, r[1] / 2, r[2] / 2];
    const s = Math.sin(a / 2) / a;
    return [Math.cos(a / 2), r[0] * s, r[1] * s, r[2] * s];
  };
  const qlog = q => {                     // quaternion -> rotation vector (rad)
    const s = Math.hypot(q[1], q[2], q[3]);
    if (s < 1e-12) return [2 * q[1], 2 * q[2], 2 * q[3]];
    const a = 2 * Math.atan2(s, q[0]);
    return [q[1] / s * a, q[2] / s * a, q[3] / s * a];
  };
  const mmul3 = (A, B) => A.map(r => [0, 1, 2].map(j => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
  const transpose3 = A => [[A[0][0], A[1][0], A[2][0]], [A[0][1], A[1][1], A[2][1]], [A[0][2], A[1][2], A[2][2]]];
  const qmat = q => {                     // body -> world (East, North, Up)
    const [w, x, y, z] = q;
    return [[1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
            [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
            [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]];
  };
  const mv = (M, v) => [dot(M[0], v), dot(M[1], v), dot(M[2], v)];
  const mtv = (M, v) => [M[0][0] * v[0] + M[1][0] * v[1] + M[2][0] * v[2], M[0][1] * v[0] + M[1][1] * v[1] + M[2][1] * v[2],
                         M[0][2] * v[0] + M[1][2] * v[1] + M[2][2] * v[2]];
  const skew = v => [[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]];
  function normalGravity(latDeg, h) {     // WGS-84 gravity at this latitude and height, m/s^2
    const s2 = Math.sin(latDeg * D2R_) ** 2;
    return 9.7803253359 * (1 + 0.00193185265241 * s2) / Math.sqrt(1 - 0.00669437999013 * s2) - 3.086e-6 * (h || 0);
  }

  class Filter {
    constructor(opts = {}) {
      this.cfg = Object.assign({}, CFG, opts.cfg || {});
      this.car = opts.car !== false;          // car mode: no sliding sideways
      this.plain = !!opts.plain;              // for comparison only: no corrections at all
      this.on = false;
      this.P = new Float64Array(N * N);
      this.carryBias = null;                  // offsets learned in the last run, kept for the next
    }
    // s: { t, p:[e,n,u], v:[e,n,u], q:[w,x,y,z], lat, alt, baro, still, sigH, sigYawDeg, mount:{fwd,up} }
    start(s) {
      this.jmp = 0; this.jv = [0, 0];
      const c = this.cfg;
      this.t = s.t; this.t0 = s.t;
      this.p = s.p.slice(); this.v = s.still ? [0, 0, 0] : s.v.slice(); this.q = qnorm(s.q);
      const keep = this.carryBias;
      this.ba = keep ? keep.ba.slice() : [0, 0, 0];
      this.bg = keep ? keep.bg.slice() : [0, 0, 0];
      this.g = normalGravity(Number.isFinite(s.lat) ? s.lat : 45, Number.isFinite(s.alt) ? s.alt : 0);
      this.bh = Number.isFinite(s.baro) ? s.baro - this.p[2] : 0;
      this.haveBaro = Number.isFinite(s.baro);
      const P = this.P; P.fill(0);
      const set = (i, sd) => { P[i * N + i] = sd * sd; };
      const sh = Math.max(1.0, Math.min(10, s.sigH || 2));
      set(IP, sh); set(IP + 1, sh); set(IP + 2, 1.5);
      const sv = s.still ? 0.05 : 0.3;
      set(IV, sv); set(IV + 1, sv); set(IV + 2, sv);
      set(IT, c.tiltInit); set(IT + 1, c.tiltInit);
      set(IT + 2, Math.max(1.0, Math.min(20, s.sigYawDeg || 3)) * D2R_);
      for (let i = 0; i < 3; i++) {
        P[(IBA + i) * N + IBA + i] = keep ? keep.Pba[i] * 4 + 0.01 ** 2 : c.baInit ** 2;
        P[(IBG + i) * N + IBG + i] = keep ? keep.Pbg[i] * 4 + (0.02 * D2R_) ** 2 : c.bgInit ** 2;
      }
      // which way the car points, in the board's axes (right, forward, up)
      const up = s.mount && s.mount.up ? unit(s.mount.up) : unit(mtv(qmat(this.q), [0, 0, 1]));
      let fwd = s.mount && s.mount.fwd ? s.mount.fwd : [0, 1, 0];
      fwd = unit(fwd.map((x, i) => x - dot(fwd, up) * up[i]));
      this.mUp = up; this.mFwd = fwd; this.mLat = unit(cross(fwd, up));
      set(IBH, 1.0);
      set(IMY, c.mountInit); set(IMP, c.mountInit);
      // the accelerometer's error along the car's forward direction, if it was measured beforehand
      // (while the GPS was working): put it in, and say how well it's known
      if (Number.isFinite(s.baFwd)) {
        for (let i = 0; i < 3; i++) this.ba[i] = this.ba[i] - dot(this.ba, this.mFwd) * this.mFwd[i] + s.baFwd * this.mFwd[i];
        const sp = c.baInit ** 2, sf = (s.baFwdSigma || 0.03) ** 2;
        for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++)
          P[(IBA + i) * N + IBA + j] = (i === j ? sp : 0) + (sf - sp) * this.mFwd[i] * this.mFwd[j];
      }
      this.my = 0; this.mp = 0;             // mount corrections found so far (rad)
      this.prevF = null; this.prevW = null; this.roughW = this.roughF = undefined;
      this.prevBq = null; this.lastGrvUpd = s.t; this.lastMagUpd = s.t; this.magRef = this.magRef || null;
      this.useGrv = false; this.magUsed = 0; this.magRejected = 0; this.gpsUsed = 0;
      this.win = [];                          // recent samples for the standing-still check
      this.stillSince = -1; this.still = false;
      this.baroSum = 0; this.baroN = 0; this.lastBaroUpd = s.t; this.lastNhc = s.t; this.lastStillUpd = s.t; this.lastCruise = s.t;
      this.stops = 0; this.wasStill = false; this.coasting = 0;
      this.inFlight = false;
      this.on = true;
    }
    // how the board sits in the car (from the mount learner): fwd and up in the board's axes
    setMount(m) {
      const up = unit(m.up);
      const fwd = unit(m.fwd.map((x, i) => x - dot(m.fwd, up) * up[i]));
      this.mUp = up; this.mFwd = fwd; this.mLat = unit(cross(fwd, up));
      this.my = 0; this.mp = 0;
      const P = this.P;
      for (const k of [IMY, IMP]) { for (let j = 0; j < N; j++) P[k * N + j] = P[j * N + k] = 0; P[k * N + k] = this.cfg.mountInit ** 2; }
    }
    stop() {
      if (this.on) {
        const P = this.P, d = i => P[i * N + i];
        this.carryBias = { ba: this.ba.slice(), bg: this.bg.slice(), Pba: [d(IBA), d(IBA + 1), d(IBA + 2)], Pbg: [d(IBG), d(IBG + 1), d(IBG + 2)] };
      }
      this.on = false;
    }
    sigH() { const P = this.P; return Math.sqrt(Math.max(0, P[IP * N + IP] + P[(IP + 1) * N + IP + 1])); }
    sigV() { return Math.sqrt(Math.max(0, this.P[(IP + 2) * N + IP + 2])); }
    // ---- one row: f = accelerometer (board axes, m/s^2, NaN if none), w = gyro (rad/s),
    //      baro = barometric altitude if a fresh one came with this row (else NaN), flight = in flight ----
    // x (optional, flight computer v3.10): { bq: [w,x,y,z] BNO086 game rotation vector,
    //   magAz: azimuth of magnetic north in that frame (deg), magUt: field strength (uT), decl (deg) }
    step(t, f, w, baro, flight, x) {
      this.jmp = 0; this.jv = [0, 0];      // how far the corrections moved the position this step, m (and East/North)
      if (!this.on) return;
      x = x || {};
      let dt = t - this.t;
      if (!(dt > 0)) return;
      this.t = t;
      this.inFlight = !!flight;
      const haveImu = f && w && f.every(Number.isFinite) && w.every(Number.isFinite);
      const bq = x.bq && x.bq.every(Number.isFinite) && Math.abs(Math.hypot(...x.bq) - 1) < 0.05 ? qnorm(x.bq) : null;
      if (!haveImu || dt > 2.0) {             // no sensor data (compact radio rows, long gap): coast
        this.coast(dt);
        this.prevF = this.prevW = null; this.prevBq = bq;
        if (haveImu) { this.prevF = f; this.prevW = w; }
        return;
      }
      // the turning since the last row: from the BNO086's orientation if it came with both rows
      let dq = null;
      if (bq && this.prevBq) {
        const c = this.prevBq;
        dq = qmul([c[0], -c[1], -c[2], -c[3]], bq);       // body-frame turn, prev -> now
        if (dq[0] < 0) dq = dq.map(v => -v);
      }
      this.prevBq = bq;
      this.useGrv = !!dq;
      this.coasting = 0;
      // how rough the readings are (shaking that falls between rows): from the jumps between rows,
      // averaged over a few seconds. Each row is one sample, so that shaking becomes error when it's
      // added up: the filter allows for it (outside the car in the wind it can be 10x more than inside)
      if (this.prevW && dt < 0.5) {
        const a = Math.min(1, dt / 5);
        let dw = 0, df = 0;
        for (let i = 0; i < 3; i++) { dw += (w[i] - this.prevW[i]) ** 2; df += (f[i] - this.prevF[i]) ** 2; }
        this.roughW = (this.roughW ?? dw / 6) + (dw / 6 - (this.roughW ?? dw / 6)) * a;     // per axis, variance
        this.roughF = (this.roughF ?? df / 6) + (df / 6 - (this.roughF ?? df / 6)) * a;
      }
      const f0 = this.prevF || f, w0 = this.prevW || w;
      this.prevF = f; this.prevW = w;
      // gaps up to 2 s: in steps of at most 0.1 s, the readings in between taken as a straight line
      const nSub = Math.max(1, Math.ceil(dt / 0.1)), h = dt / nSub;
      const rv = dq ? qlog(dq).map(v => v / nSub) : null;   // the BNO's turn, split over the sub-steps
      for (let k = 0; k < nSub; k++) {
        const a0 = k / nSub, a1 = (k + 1) / nSub;
        const fa = f0.map((x, i) => x + (f[i] - x) * a0), fb = f0.map((x, i) => x + (f[i] - x) * a1);
        const wa = w0.map((x, i) => x + (w[i] - x) * a0), wb = w0.map((x, i) => x + (w[i] - x) * a1);
        this.predict(h, fa, fb, wa, wb, rv);
      }
      this.stillCheck(t, f, w);
      if (!this.plain) { this.corrections(t, f, w, baro); this.orientationFixes(t, f, bq, x); }
    }
    predict(dt, fa, fb, wa, wb, rv) {
      const c = this.cfg, ba = this.ba, bg = this.bg;
      const wA = [wa[0] - bg[0], wa[1] - bg[1], wa[2] - bg[2]], wB = [wb[0] - bg[0], wb[1] - bg[1], wb[2] - bg[2]];
      const wm = [(wA[0] + wB[0]) / 2, (wA[1] + wB[1]) / 2, (wA[2] + wB[2]) / 2];
      const qA = this.q;
      const turn = rv || wm.map(x => x * dt);              // body-frame rotation over this step
      const qM = qnorm(qmul(qA, qexp(turn.map(x => x / 2))));
      const qB = qnorm(qmul(qA, qexp(turn)));
      const RA = qmat(qA), RM = qmat(qM), RB = qmat(qB);
      const aA = mv(RA, [fa[0] - ba[0], fa[1] - ba[1], fa[2] - ba[2]]);
      const aB = mv(RB, [fb[0] - ba[0], fb[1] - ba[1], fb[2] - ba[2]]);
      const am = [(aA[0] + aB[0]) / 2, (aA[1] + aB[1]) / 2, (aA[2] + aB[2]) / 2 - this.g];
      this.p = this.p.map((x, i) => x + this.v[i] * dt + 0.5 * am[i] * dt * dt);
      this.v = this.v.map((x, i) => x + am[i] * dt);
      this.q = qB;
      // covariance: P = F P F' + Q, with F = I + A dt
      const sf = [(aA[0] + aB[0]) / 2, (aA[1] + aB[1]) / 2, (aA[2] + aB[2]) / 2];   // specific force, world axes
      const S = skew(sf);
      const F = new Float64Array(N * N);
      for (let i = 0; i < N; i++) F[i * N + i] = 1;
      for (let i = 0; i < 3; i++) {
        F[(IP + i) * N + IV + i] = dt;
        for (let j = 0; j < 3; j++) {
          F[(IV + i) * N + IT + j] = -S[i][j] * dt;
          F[(IV + i) * N + IBA + j] = -RM[i][j] * dt;
          F[(IT + i) * N + IBG + j] = rv ? 0 : -RM[i][j] * dt;   // (the BNO's own turning has no gyro offset of ours in it)
        }
      }
      this.propagate(F);
      const P = this.P;
      const vibF = Math.max(c.accVib ** 2, c.roughK * (this.roughF || 0)), vibW = Math.max(c.gyrVib ** 2, c.roughK * (this.roughW || 0));
      const qa = c.accNoise ** 2 * dt + vibF * dt * dt * (this.inFlight ? 9 : 1);
      const qg = rv ? c.grvNoise ** 2 * dt * (this.inFlight ? 9 : 1) : c.gyrNoise ** 2 * dt + vibW * dt * dt * (this.inFlight ? 9 : 1);
      for (let i = 0; i < 3; i++) {
        P[(IV + i) * N + IV + i] += qa;
        P[(IT + i) * N + IT + i] += qg;
        P[(IBA + i) * N + IBA + i] += c.accBiasRw ** 2 * dt;
        P[(IBG + i) * N + IBG + i] += c.gyrBiasRw ** 2 * dt;
      }
      P[IBH * N + IBH] += c.baroRw ** 2 * dt;
      P[IMY * N + IMY] += (0.002 * D2R_) ** 2 * dt; P[IMP * N + IMP] += (0.002 * D2R_) ** 2 * dt;
    }
    coast(dt) {                              // no accelerometer: keep the speed, grow the doubt
      this.coasting += dt;
      this.p = this.p.map((x, i) => x + this.v[i] * dt);
      const F = new Float64Array(N * N);
      for (let i = 0; i < N; i++) F[i * N + i] = 1;
      for (let i = 0; i < 3; i++) F[(IP + i) * N + IV + i] = dt;
      this.propagate(F);
      const P = this.P;
      for (let i = 0; i < 3; i++) { P[(IV + i) * N + IV + i] += (0.8 * dt) ** 2 + 0.25 * dt; P[(IT + i) * N + IT + i] += (2 * D2R_) ** 2 * dt; }
      P[IBH * N + IBH] += this.cfg.baroRw ** 2 * dt;
    }
    propagate(F) {                           // P = F P F'
      const P = this.P, T = new Float64Array(N * N);
      for (let i = 0; i < N; i++) for (let k = 0; k < N; k++) {
        const fik = F[i * N + k];
        if (fik === 0) continue;
        for (let j = 0; j < N; j++) T[i * N + j] += fik * P[k * N + j];
      }
      P.fill(0);
      for (let i = 0; i < N; i++) for (let k = 0; k < N; k++) {
        const tik = T[i * N + k];
        if (tik === 0) continue;
        for (let j = 0; j < N; j++) P[i * N + j] += tik * F[j * N + k];
      }
    }
    stillCheck(t, f, w) {
      const c = this.cfg;
      this.win.push([t, norm(f), dot(w, w), f, w]);
      while (this.win.length > 2 && t - this.win[0][0] > c.stillWin) this.win.shift();
      let ok = false;
      if (this.win.length >= 3 && t - this.win[0][0] >= c.stillWin * 0.6) {
        let m = 0, m2 = 0, w2 = 0;
        for (const s of this.win) { m += s[1]; m2 += s[1] * s[1]; w2 += s[2]; }
        m /= this.win.length;
        const sd = Math.sqrt(Math.max(0, m2 / this.win.length - m * m)), wrms = Math.sqrt(w2 / this.win.length);
        ok = sd < c.stillAccStd && wrms < c.stillGyro * D2R_ && Math.abs(m - this.g) < 0.35 && !this.inFlight && norm(this.v) < 8;
      }
      if (ok) { if (this.stillSince < 0) this.stillSince = t; } else this.stillSince = -1;
      this.still = this.stillSince >= 0 && t - this.stillSince >= c.stillHold;
      if (this.still && !this.wasStill) this.stops++;
      this.wasStill = this.still;
    }
    corrections(t, f, w, baro) {
      const c = this.cfg;
      if (Number.isFinite(baro)) { this.baroSum += baro; this.baroN++; }
      if (this.baroN && t - this.lastBaroUpd >= c.updEvery) {
        const z = this.baroSum / this.baroN;
        this.baroSum = 0; this.baroN = 0; this.lastBaroUpd = t;
        if (!this.haveBaro) { this.bh = z - this.p[2]; this.haveBaro = true; }
        else {
          const H = new Float64Array(N); H[IP + 2] = 1; H[IBH] = 1;
          // in flight the barometer only sets the height and climb rate: letting it turn the
          // orientation through a few seconds of rocket motor and parachute swinging does harm
          const ok = this.update(H, z - (this.p[2] + this.bh), c.baroSigma ** 2 * (this.inFlight ? 16 : 1), 5,
                                 this.inFlight ? [IP + 2, IV + 2, IBH] : null);
          this.baroMiss = ok ? 0 : (this.baroMiss || 0) + 1;
          if (this.baroMiss >= 20) {               // 2 s of disagreeing: believe the barometer again
            const P = this.P;
            for (let j = 0; j < N; j++) { P[(IP + 2) * N + j] = P[j * N + IP + 2] = 0; P[(IV + 2) * N + j] = P[j * N + IV + 2] = 0; }
            P[(IP + 2) * N + IP + 2] = c.baroSigma ** 2 + P[IBH * N + IBH]; P[(IV + 2) * N + IV + 2] = 4;
            this.p[2] = z - this.bh; this.v[2] = 0; this.baroMiss = 0; this.baroResets = (this.baroResets || 0) + 1;
          }
        }
      }
      if (this.still && t - this.lastStillUpd >= c.updEvery) {
        this.lastStillUpd = t;
        let fm = [0, 0, 0], wm = [0, 0, 0];
        for (const s of this.win) for (let i = 0; i < 3; i++) { fm[i] += s[3][i] / this.win.length; wm[i] += s[4][i] / this.win.length; }
        for (let i = 0; i < 3; i++) {             // speed is zero
          const H = new Float64Array(N); H[IV + i] = 1;
          this.update(H, -this.v[i], c.zuptSigma ** 2);
        }
        for (let i = 0; i < 3; i++) {             // the gyro reads only its own offset
          const H = new Float64Array(N); H[IBG + i] = 1;
          this.update(H, wm[i] - this.bg[i], c.zaruSigma ** 2);
        }
        const R = qmat(this.q), gw = [0, 0, this.g];
        const pred = mtv(R, gw);                   // gravity as the board should feel it
        const RtS = mtvMat(R, skew(gw));           // R' [g x]
        for (let i = 0; i < 3; i++) {
          const H = new Float64Array(N);
          for (let j = 0; j < 3; j++) H[IT + j] = RtS[i][j];
          H[IBA + i] = 1;
          this.update(H, fm[i] - (pred[i] + this.ba[i]), c.gravSigma ** 2, 6);
        }
      }
      // driving steadily (no turning, the accelerometer near 1 g, the speed barely changing): the
      // accelerometer then mostly shows gravity, which pins the tilt that the gyro slowly loses
      if (c.cruiseGrav > 0 && this.car && !this.inFlight && !this.still && this.win.length >= 3 && t - (this.lastCruise || 0) >= 1.0) {
        let fm = [0, 0, 0], w2 = 0;
        for (const s of this.win) { for (let i = 0; i < 3; i++) fm[i] += s[3][i] / this.win.length; w2 += s[2] / this.win.length; }
        const sp = Math.hypot(this.v[0], this.v[1]);
        if (Math.sqrt(w2) < c.cruiseGyro * D2R_ && Math.abs(norm(fm) - this.g) < 0.25 && sp > 3) {
          this.lastCruise = t;
          const R = qmat(this.q), gw = [0, 0, this.g];
          const pred = mtv(R, gw);
          const RtS = mtvMat(R, skew(gw));
          for (let i = 0; i < 3; i++) {
            const H = new Float64Array(N);
            for (let j = 0; j < 3; j++) H[IT + j] = RtS[i][j];
            H[IBA + i] = 1;
            this.update(H, fm[i] - (pred[i] + this.ba[i]), c.cruiseGrav ** 2, 4, [IT, IT + 1, IT + 2]);
          }
        }
      }
      if (this.car && !this.inFlight && !this.still && t - this.lastNhc >= c.updEvery) {
        this.lastNhc = t;
        const R = qmat(this.q);
        const vb = mtv(R, this.v);
        const wb = [w[0] - this.bg[0], w[1] - this.bg[1], w[2] - this.bg[2]];
        const RtV = mtvMat(R, skew(this.v));      // R' [v x]
        // the car's axes in the board's axes, turned by the mount corrections found so far
        const F0 = this.mFwd, L0 = this.mLat, U0 = this.mUp;
        const lat = unit(L0.map((x, i) => x + this.my * F0[i]));
        const up = unit(U0.map((x, i) => x - this.mp * F0[i]));
        const fwdSpeed = dot(F0, vb);
        const yawRate = dot(up, wb);
        // a board that rocks a little on its mount (outside the car, in the wind) breaks the rule in
        // proportion to the speed: allow for it
        const wob = (c.mountWobble * fwdSpeed) ** 2;
        for (const [axis, sig, extra, im, dm] of [[lat, Math.sqrt(c.nhcSigmaLat ** 2 + wob), yawRate * c.leverArm, IMY, fwdSpeed],
                                                  [up, Math.sqrt(c.nhcSigmaUp ** 2 + wob), 0, IMP, -fwdSpeed]]) {
          const H = new Float64Array(N);
          for (let j = 0; j < 3; j++) {
            H[IV + j] = axis[0] * R[j][0] + axis[1] * R[j][1] + axis[2] * R[j][2];     // (c' R')_j
            H[IT + j] = axis[0] * RtV[0][j] + axis[1] * RtV[1][j] + axis[2] * RtV[2][j];
          }
          H[im] = dm;
          this.update(H, -(dot(axis, vb) + extra), sig * sig, 5);
        }
      }
    }
    // v2: which way is down (the BNO086's own orientation) and which way is north (the compass)
    orientationFixes(t, f, bq, x) {
      const c = this.cfg;
      if (!bq) return;
      const R = qmat(this.q), G = qmat(bq);
      if (t - this.lastGrvUpd >= c.grvEvery) {
        this.lastGrvUpd = t;
        // how hard the car is speeding up / turning right now: the BNO leans a little then
        const gb = mtv(R, [0, 0, this.g]);
        const dyn = Math.hypot(f[0] - this.ba[0] - gb[0], f[1] - this.ba[1] - gb[1], f[2] - this.ba[2] - gb[2]);
        const sig = c.grvTilt + c.grvTiltDyn * Math.min(1, dyn / 3) + (this.inFlight ? 10 * D2R_ : 0);
        const upMeas = [G[2][0], G[2][1], G[2][2]], upPred = [R[2][0], R[2][1], R[2][2]];   // world up, in the board's axes
        const RtZ = mtvMat(R, skew([0, 0, 1]));
        for (let i = 0; i < 3; i++) {
          const H = new Float64Array(N);
          for (let j = 0; j < 3; j++) H[IT + j] = RtZ[i][j];
          this.update(H, upMeas[i] - upPred[i], sig * sig, 5, [IT, IT + 1, IT + 2]);
        }
      }
      if (Number.isFinite(x.magAz) && Number.isFinite(x.magUt) && t - this.lastMagUpd >= c.magEvery && !this.inFlight) {
        this.lastMagUpd = t;
        // a clean reading has the usual field strength (learned slowly from the readings themselves)
        if (!this.magRef) this.magRef = x.magUt;
        const off = Math.abs(x.magUt / this.magRef - 1);
        if (off < 0.05) this.magRef += (x.magUt - this.magRef) * 0.02;
        if (off > c.magFieldTol) { this.magRejected++; return; }
        const decl = Number.isFinite(x.decl) ? x.decl : 0;
        const M = mmul3(R, transpose3(G));                       // the BNO's frame -> East/North/Up
        const gHat = Math.atan2(M[1][0], M[0][0]);
        let y = (x.magAz - decl) * D2R_ - gHat;
        y = Math.atan2(Math.sin(y), Math.cos(y));
        const H = new Float64Array(N); H[IT + 2] = 1;
        const sig = c.magSigma * (1 + 3 * off / c.magFieldTol) * (Number.isFinite(x.decl) ? 1 : 3);
        if (this.update(H, y, sig * sig, 4)) this.magUsed++; else this.magRejected++;
      }
    }
    // a GPS fix for the dead reckoning (only when asked for: every N seconds). e, n: metres from
    // home; vE, vN: m/s (NaN if not moving); sig: position error, m
    gpsUpdate(e, n, sig, vE, vN, sigV) {
      if (!this.on) return;
      this._gpsUpd = true;
      for (const [i, z] of [[IP, e], [IP + 1, n]]) {
        const H = new Float64Array(N); H[i] = 1;
        this.update(H, z - this.p[i - IP], sig * sig);
      }
      if (Number.isFinite(vE) && Number.isFinite(vN)) {
        for (const [i, z] of [[IV, vE], [IV + 1, vN]]) {
          const H = new Float64Array(N); H[i] = 1;
          this.update(H, z - this.v[i - IV], sigV * sigV);
        }
      }
      this._gpsUpd = false;
      this.gpsUsed++;
    }
    // one scalar measurement: innovation y = z - h(x), H = d h / d(error), r = noise variance.
    // gate: skip it if it disagrees by more than 'gate' standard deviations.
    // only: if given, the list of states this measurement may change (the rest keep their values,
    // and the covariance is updated to match: the "Joseph" form, right for any gain).
    update(H, y, r, gate, only) {
      if (this.cfg.holdPos && !this._gpsUpd) {
        only = (only || ALL).filter(i => i !== IP && i !== IP + 1);
      }
      const P = this.P, PH = new Float64Array(N);
      for (let i = 0; i < N; i++) { let s = 0; for (let j = 0; j < N; j++) s += P[i * N + j] * H[j]; PH[i] = s; }
      let S = r; for (let i = 0; i < N; i++) S += H[i] * PH[i];
      if (!(S > 0)) return false;
      if (gate && y * y > gate * gate * S) return false;
      const K = PH.map(x => x / S);
      if (only) {
        const keep = new Uint8Array(N); for (const i of only) keep[i] = 1;
        for (let i = 0; i < N; i++) if (!keep[i]) K[i] = 0;
        // P = (I - K H) P (I - K H)' + K r K'
        const A = new Float64Array(N * N);                 // A = (I - K H) P
        for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) A[i * N + j] = P[i * N + j] - K[i] * PH[j];
        const AH = new Float64Array(N);                    // A H'
        for (let i = 0; i < N; i++) { let s = 0; for (let j = 0; j < N; j++) s += A[i * N + j] * H[j]; AH[i] = s; }
        for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) P[i * N + j] = A[i * N + j] - AH[i] * K[j] + K[i] * r * K[j];
      } else {
        for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) P[i * N + j] -= K[i] * PH[j];
      }
      const dx = K.map(k => k * y);
      if (!this._gpsUpd) { this.jmp += Math.hypot(dx[IP], dx[IP + 1]); this.jv[0] += dx[IP]; this.jv[1] += dx[IP + 1]; }
      for (let i = 0; i < 3; i++) { this.p[i] += dx[IP + i]; this.v[i] += dx[IV + i]; this.ba[i] += dx[IBA + i]; this.bg[i] += dx[IBG + i]; }
      this.bh += dx[IBH]; this.my += dx[IMY]; this.mp += dx[IMP];
      this.q = qnorm(qmul(qexp([dx[IT], dx[IT + 1], dx[IT + 2]]), this.q));
      return true;
    }
  }
  function mtvMat(R, M) {                  // R' M  (3x3)
    const out = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) out[i][j] = R[0][i] * M[0][j] + R[1][i] * M[1][j] + R[2][i] * M[2][j];
    return out;
  }
  return { Filter, CFG, normalGravity, qmat, mtv, unit, norm, qmul, qnorm };
})();
// ==== GPS-FREE DEAD RECKONING FILTER (end) ====
