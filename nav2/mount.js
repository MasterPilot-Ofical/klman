"use strict";
// ==== MOUNT LEARNER (begin) ====
// Finds how the board sits in the car WITHOUT the GPS, so the car rules ("no sliding sideways")
// work whatever angle the board is mounted at:
//   up:       where gravity points on average
//   forward:  speeding up and braking push along the car's forward axis: the direction the
//             (smoothed) sideways-and-forward pushes mostly line up with while driving straight
//   which end is the front: in a left turn the car is pushed to the left, so turns tell left from
//             right, and so front from back
// It slowly forgets (about 10 minutes of driving), so a board that's been moved is relearned.
const MountLearner = (() => {
  const D2R_ = Math.PI / 180;
  const unit = a => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  class Learner {
    constructor() { this.reset(); }
    reset() {
      this.fs = [0, 0, 0]; this.ts = 0;                 // gravity
      this.M = [0, 0, 0, 0, 0, 0]; this.mw = 0;         // pushes while driving straight: xx yy zz xy xz yz
      this.S = [0, 0, 0]; this.W = 0;                    // turns: push x turn rate
      this.fl = null; this.wl = null; this.lastT = null; this.tau = 600;
    }
    // f: accelerometer (m/s^2, board axes), w: gyro (rad/s), t: s
    add(t, f, w) {
      if (!(f && w && f.every(Number.isFinite) && w.every(Number.isFinite))) return;
      const dt = this.lastT === null ? 0 : t - this.lastT;
      this.lastT = t;
      if (!(dt > 0 && dt < 0.5)) { this.fl = null; return; }
      const fn = Math.hypot(...f), wn = Math.hypot(...w);
      if (fn > 30 || wn > 40 * D2R_) { this.fl = null; return; }   // not driving (a bump, a rocket, carried by hand)
      // smooth over about half a second: road and engine shake averages out
      const a = Math.min(1, dt / 0.5);
      if (!this.fl) { this.fl = f.slice(); this.wl = w.slice(); }
      for (let i = 0; i < 3; i++) { this.fl[i] += (f[i] - this.fl[i]) * a; this.wl[i] += (w[i] - this.wl[i]) * a; }
      const k = Math.exp(-dt / this.tau);
      for (let i = 0; i < 3; i++) { this.fs[i] = this.fs[i] * k + f[i] * dt; this.S[i] *= k; }
      for (let i = 0; i < 6; i++) this.M[i] *= k;
      this.ts = this.ts * k + dt; this.W *= k; this.mw *= k;
      if (this.ts < 5) return;
      const g = Math.hypot(...this.fs) / this.ts, up = unit(this.fs);
      const fl = this.fl, wl = this.wl;
      const acc = fl.map((x, i) => x - g * up[i]);
      const ah = acc.map((x, i) => x - dot(acc, up) * up[i]), ahn = Math.hypot(...ah);
      if (Math.abs(dot(acc, up)) > 2 || ahn > 6) return;           // not a car-like push
      const wu = dot(wl, up), wln = Math.hypot(...wl);
      if (Math.abs(wu) < 1.5 * D2R_ && wln < 3 * D2R_ && ahn > 0.4) {   // straight: speeding up or braking
        const x = ah[0], y = ah[1], z = ah[2];
        this.M[0] += x * x * dt; this.M[1] += y * y * dt; this.M[2] += z * z * dt;
        this.M[3] += x * y * dt; this.M[4] += x * z * dt; this.M[5] += y * z * dt;
        this.mw += ahn * ahn * dt;
      } else if (Math.abs(wu) > 3 * D2R_ && Math.abs(wu) > 0.85 * wln && ahn > 0.3) {   // a flat turn
        for (let i = 0; i < 3; i++) this.S[i] += ah[i] * wu * dt;
        this.W += ahn * Math.abs(wu) * dt;
      }
    }
    // the main direction of the straight-line pushes (power iteration on the 3x3 matrix)
    axis() {
      const [xx, yy, zz, xy, xz, yz] = this.M;
      let v = [1, 0.3, 0.2];
      for (let it = 0; it < 60; it++) v = unit([xx * v[0] + xy * v[1] + xz * v[2], xy * v[0] + yy * v[1] + yz * v[2], xz * v[0] + yz * v[1] + zz * v[2]]);
      const lam1 = xx * v[0] * v[0] + yy * v[1] * v[1] + zz * v[2] * v[2] + 2 * (xy * v[0] * v[1] + xz * v[0] * v[2] + yz * v[1] * v[2]);
      const tr = xx + yy + zz;
      return { v, ratio: lam1 / Math.max(1e-9, tr - lam1) };      // how much it stands out from the other directions
    }
    quality() {
      const ax = this.axis(), up = this.ts ? unit(this.fs) : [0, 0, 1];
      const leftRight = cross(up, ax.v);                         // perpendicular to the forward axis, flat
      const side = this.W > 0 ? dot(this.S, leftRight) / this.W : 0;   // turns: which side is which (+-1 ideally)
      return { pushes: this.mw, ratio: ax.ratio, side };
    }
    ready() { const q = this.quality(); return q.pushes > 20 && q.ratio > 4 && Math.abs(q.side) > 0.3; }
    mount() {
      if (!this.ts) return null;
      const up = unit(this.fs), q = this.quality();
      let fwd = this.axis().v;
      fwd = unit(fwd.map((x, i) => x - dot(fwd, up) * up[i]));
      // in a left turn (positive turn rate) the push is to the left = along up x forward: side > 0
      // means the axis found points forward
      if (q.side < 0) fwd = fwd.map(x => -x);
      return { fwd, up, right: cross(fwd, up) };
    }
  }
  return { Learner };
})();
// ==== MOUNT LEARNER (end) ====
