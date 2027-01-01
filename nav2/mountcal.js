"use strict";
// ==== MOUNT CALIBRATION (begin) ====
// How the board sits on the car (which way it's turned, how it's tilted, how far ahead of the rear wheels),
// learned while driving, with the GPS's help. Two ways that don't depend on each other:
//   pushes: speeding up, braking and turning push the board in directions known from the speed and the turn rate.
//           Gravity is taken out with the flight computer's orientation at every moment, so hills and banked
//           bends don't matter.
//   course: on straight, steady, fast stretches the car points where it's going.
// How far ahead of the rear wheels: the rear wheels can't slide sideways, the board swings out in turns.
// How far left or right can NOT be learned this way: every point along the rear axle moves the same.
// Car axes: x forward, y left, z up. (MountLearner, in mount.js, is the GPS-free one for the purple line.)
const MountCal = (() => {
  const G = 9.80665, R2D_ = 180 / Math.PI, HALF = 1.0, STEP = 0.5, MAX = 1500;
  const SLIP = 0.004, SLIP_OFF = 0.002;      // car tyres creep sideways in turns: this x speed squared x turn rate, m/s (typical, and how far off that can be)
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const unit = a => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) * R2D_;
  function levelAxes(up) {                   // two level axes, in the board's own axes (the first: the board's Y, or X if Y stands up)
    const s = Math.abs(up[1]) < 0.8 ? [0, 1, 0] : [1, 0, 0], d = dot(s, up), a = unit(s.map((x, i) => x - d * up[i]));
    return [a, cross(up, a)];
  }
  class Cal {
    constructor() { this.reset(); }
    reset(why) { this.buf = []; this.next = null; this.s = []; this.c = []; this.recent = []; this.res = null; this.moved = why || ""; this.tLast = null; this.drove = 0; this.odd = 0; this.pd = [0, 0, 0]; this.fitT = 0; this.since = null; }
    // one row: t s; f accelerometer m/s2, w gyro rad/s (board axes); q board -> east/north/up; v velocity east/north/up m/s;
    // head: the flight computer's heading has been checked against the GPS track; hs: how sure it is of it (degrees, if it says)
    add(t, f, w, q, v, head, hs) {
      if (this.tLast !== null && t < this.tLast - 1) this.reset();
      const gap = this.tLast !== null && !(t - this.tLast < 0.3);
      if (this.tLast !== null && t <= this.tLast) return false;
      this.tLast = t;
      const n = Math.hypot(...q);
      if (gap || !(n > 0.5) || Math.hypot(...f) > 40) { this.buf = []; this.next = null; if (!(n > 0.5)) return false; }
      const [a, b, c, d] = q.map(x => x / n);
      const E = [1 - 2 * (c * c + d * d), 2 * (b * c - a * d), 2 * (b * d + a * c)], N = [2 * (b * c + a * d), 1 - 2 * (b * b + d * d), 2 * (c * d - a * b)], U = [2 * (b * d - a * c), 2 * (c * d + a * b), 1 - 2 * (b * b + c * c)];
      // its heading was put right in one go: what was seen with the wrong one doesn't count (far off, its speed was wrong as well)
      const p = this.buf[this.buf.length - 1], ww = Math.hypot(...w);
      const jump = p ? Math.acos(Math.max(-1, Math.min(1, (dot(p.E, E) + dot(p.N, N) + dot(p.U, U) - 1) / 2))) * R2D_ - 1.5 * R2D_ * Math.max(ww, p.ww) * (t - p.t) : 0;
      if (jump > 15) { this.reset(); this.tLast = t; }
      else if (jump > 4) { this.buf = []; this.next = null; this.c = []; this.odd = 0; if (this.res) this.res.courseOff = NaN; }
      this.buf.push({ t, A: [f[0] - G * U[0], f[1] - G * U[1], f[2] - G * U[2]], U, E, N, w: dot(U, w), ww, V: Math.hypot(v[0], v[1]), v, head, hs: hs > 0 ? hs : 0 });
      if (this.next === null) this.next = t + 2 * HALF;
      if (t < this.next) return false;
      this.next = t + STEP; this.window(t - HALF);
      while (this.buf.length && this.buf[0].t < t - 2 * HALF) this.buf.shift();
      return true;
    }
    // 2 s of rows, each weighted by a smooth hump; rates of change through the hump's own slope, so everything is
    // smoothed and delayed the same and nothing is differentiated directly
    window(tc) {
      const q = this.buf, m = { t: tc, A: [0, 0, 0], U: [0, 0, 0], F: [0, 0, 0], al: 0, at: 0, wd: 0, w: 0, V: 0, vu: 0, hs: 0, ww: 0, sd: 0, sw: 0 }; let W = 0, bad = 0, head = true;
      for (let i = 0; i < q.length; i++) {
        const r = q[i], x = (r.t - tc) / HALF; if (Math.abs(x) >= 1) continue;
        const dt = ((i + 1 < q.length ? q[i + 1].t : r.t) - (i ? q[i - 1].t : r.t)) / 2, h = (1 + Math.cos(Math.PI * x)) / (2 * HALF) * dt, hd = -Math.PI * Math.sin(Math.PI * x) / (2 * HALF * HALF) * dt;
        W += h; for (let k = 0; k < 3; k++) { m.A[k] += h * r.A[k]; m.U[k] += h * r.U[k]; }
        m.V += h * r.V; m.vu += h * r.v[2]; m.hs += h * r.hs; m.w += h * r.w; m.at += h * r.V * r.w; m.al -= hd * r.V; m.wd -= hd * r.w; m.ww += h * r.w * r.w; m.sd -= hd * r.V * r.V * r.w; m.sw += h * (r.V * r.w) ** 2;
        if (r.ww > 1.2) bad++; head = head && r.head;
        const gr = Math.max(-0.2, Math.min(0.2, r.v[2] / Math.max(3, r.V))), ce = r.v[0] / Math.max(0.1, r.V), cn = r.v[1] / Math.max(0.1, r.V);
        for (let k = 0; k < 3; k++) m.F[k] += h * (r.E[k] * ce + r.N[k] * cn + r.U[k] * gr);      // the way it's going, in board axes
      }
      if (!(W > 0.9 && W < 1.1) || bad > q.length * 0.1) return;
      m.gr = m.V > 3 ? Math.max(-0.2, Math.min(0.2, m.vu / m.V)) : 0; this.last = m;
      if (!(m.V > 3) || m.V > 70) return;
      this.drove += STEP;
      const straight = head && m.V > 10 && Math.abs(m.w) < 0.025 && Math.abs(m.al) < 0.5, push = Math.hypot(m.al, m.at);
      if (push > 0.5 && push < 6 || Math.abs(m.wd) > 0.1) { this.s.push(m); if (this.s.length > MAX) this.s.splice(0, 100); }
      if (straight) { this.c.push(m); if (this.c.length > MAX) this.c.splice(0, 100); }
      this.checkMoved(m, straight, push);
    }
    checkMoved(m, straight, push) {                // knocked or moved? (its tilt, or the way it points, no longer fits for a while)
      const r = this.res; if (!r || !r.ready) { this.odd = 0; this.pd = [0, 0, 0]; this.fitT = m.t; return; }
      const up = unit(m.U.map((x, k) => x - m.gr * r.fwd[k])), tilt = angle(up, r.up);
      let off = 0; if (straight) { const [X, Y] = [r.fwd, r.left]; off = Math.abs(Math.atan2(dot(m.F, Y), dot(m.F, X)) * R2D_ - r.courseOff); }
      if (tilt > 7 || off > 10) { if (!this.odd) this.oddFrom = m.t; this.odd++; } else if (straight || tilt < 4) this.odd = Math.max(0, this.odd - 2);
      // the last ten or so pushes: do they still come from where they should?
      let turned = 0;
      if (push > 0.8 && push < 6 && r.sigma < 2.5) {       // (not while the answer itself is still rough)
        const x = dot(m.A, r.fwd) - dot(r.off, r.fwd), y = dot(m.A, r.left) - dot(r.off, r.left), p = this.pd, k = 0.88;
        p[0] = p[0] * k + m.al * x + m.at * y; p[1] = p[1] * k + m.al * y - m.at * x; p[2] = p[2] * k + push * push;
        if (p[2] > 10) { const a = Math.abs(Math.atan2(p[1], p[0]) * R2D_ - (r.pushOff || 0)); if (a < 6) this.fitT = m.t; else if (a > 14) turned = a; }
      }
      if (this.odd >= 16 || turned) {        // 8 s of it
        const from = turned ? this.fitT : this.oddFrom, old = r; off = turned || off; this.s = this.s.filter(x => x.t >= from); this.c = this.c.filter(x => x.t >= from);
        this.res = null; this.since = null; this.odd = 0; this.pd = [0, 0, 0]; this.drove = 0; this.moved = !turned && tilt > 7 ? `its tilt changed by ${tilt.toFixed(0)}°` : `it points ${off.toFixed(0)}° another way`; this.before = old;
      }
    }
    // everything so far -> how it sits; called every couple of seconds
    solve() {
      const S = this.s, C = this.c; if (S.length < 12) return this.res;
      let fwd = [0, 0, 0], up, rx = 0, rOk = false, out = null; const wt = S.map(() => 1);
      for (let it = 0; it < 8; it++) {
        const a = [0, 0, 0]; for (const L of [S, C]) for (const m of L) for (let k = 0; k < 3; k++) a[k] += m.U[k] - m.gr * fwd[k];
        up = unit(a); const [X, Y] = levelAxes(up), use = rOk ? rx : 0;
        // the push that should have been there (p forward, l left) and the one felt (x, y along the level axes)
        let w = 0, mp = 0, ml = 0, mx = 0, my = 0;
        const P = S.map((m, i) => { const p = m.al - m.ww * use + SLIP * m.sw, l = m.at + m.wd * use - SLIP * m.sd, x = dot(m.A, X), y = dot(m.A, Y), g = wt[i]; w += g; mp += g * p; ml += g * l; mx += g * x; my += g * y; return [p, l, x, y]; });
        mp /= w; ml /= w; mx /= w; my /= w;
        let re = 0, im = 0, pp = 0;
        P.forEach(([p, l, x, y], i) => { const g = wt[i]; p -= mp; l -= ml; x -= mx; y -= my; re += g * (p * x + l * y); im += g * (p * y - l * x); pp += g * (p * p + l * l); });
        const phi = Math.atan2(im, re), c = Math.cos(phi), s = Math.sin(phi);               // the car's forward is phi (to the left) from X
        fwd = unit(X.map((x, k) => c * x + s * Y[k]));
        const bx = mx - (c * mp - s * ml), by = my - (s * mp + c * ml);                     // the accelerometer's own offset, level
        let rr = 0, e2 = 0, n2 = 0; const rf = [], rl = [];
        P.forEach(([p, l, x, y], i) => { const dx = x - bx, dy = y - by, ef = c * dx + s * dy - p, el = -s * dx + c * dy - l, e = ef * ef + el * el; rf.push(ef); rl.push(el); rr += wt[i] * e; n2 += wt[i]; wt[i] = 1 / (1 + e / 0.16); });
        e2 = rr / Math.max(1, 2 * n2 - 5);
        // how far off the angle could be: each braking, speeding up or turn counts once (what's wrong in one moment of it is wrong in all of it)
        let ev = 0, t0 = -9, t1 = -9, q = 0, qq = 0;
        P.forEach(([p, l], i) => { const t = S[i].t; if (t - t1 > 2 || t - t0 > 8 || t < t1) { qq += q * q; q = 0; ev++; t0 = t; } t1 = t; q += Math.min(1, wt[i]) * (p * rl[i] - l * rf[i]); });
        qq += q * q; const sev = ev > 3 ? Math.sqrt(qq * ev / (ev - 3)) / Math.max(1e-6, pp) * R2D_ : 90;
        // what's left over sideways while the turn rate changes, and lengthwise in the turn: the distance ahead of the rear wheels
        // (with leftovers of the yaw and of the speed x turn rate fitted beside it, so they don't end up in it)
        const H = [];
        S.forEach((m, i) => { if (Math.abs(m.w) + 2 * Math.abs(m.wd) < 0.06) return; const g = wt[i] / (1 + (m.V / 9) ** 4);   // (slow turns count most: the faster, the more the tyres creep)
          H.push([[m.wd, 1, m.al, m.at, 0, 0, 0], rl[i] + m.wd * use, g, m.sd], [[m.ww, 0, 0, 0, 1, m.al, m.at], m.ww * use - rf[i], g, m.sw]); });
        const inv = H.length > 40 ? fitFirst(H) : null;
        let rs = NaN; if (inv) {
          rs = Math.hypot(1.6 * inv.s, SLIP_OFF * inv.slip);         // (1.6: from simulated drives, where the truth is known)
          const ok = rs < 0.6 && Math.abs(inv.x) < 6; if (ok) { rx = inv.x; rOk = true; } else rOk = false; }
        const gain = re !== 0 || im !== 0 ? Math.hypot(re, im) / pp : 0;
        out = { up, fwd, sig: Math.max(Math.sqrt(e2 / Math.max(1e-6, pp) * 2) * R2D_, sev), ev, rms: Math.sqrt(e2), gain, off: [0, 1, 2].map(k => bx * X[k] + by * Y[k]), rx, rs, n: S.length, pushes: pp };
      }
      out.left = cross(out.up, out.fwd);
      // the second way, seen from the first: how far apart they are
      const co = C.map(m => Math.atan2(dot(m.F, out.left), dot(m.F, out.fwd)) * R2D_), nC = co.length;
      const med = nC ? co.slice().sort((a, b) => a - b)[nC >> 1] : NaN, sd = nC ? co.map(x => Math.abs(x - med)).sort((a, b) => a - b)[Math.floor(nC * 0.68)] : NaN;
      out.nC = nC; out.courseOff = nC >= 8 ? med : NaN; out.courseSpread = sd; out.agree = nC >= 8 ? Math.abs(med) : NaN;
      out.sigma = Math.hypot(out.sig, 1);                                                   // (1 degree: what it can't see about itself)
      // the answer: both, each as far as it can be trusted
      const hs = nC ? C.reduce((a, m) => a + (m.hs || 0), 0) / nC : 0;                     // (a wrong heading shifts them all the same way, so their spread doesn't show it)
      let add = 0; if (nC >= 8 && out.agree < 15) { const w1 = 1 / out.sigma ** 2, w2 = 1 / (1.5 ** 2 + sd * sd + (2 * hs) ** 2 + Math.max(0, out.agree - 3) ** 2); add = med * w2 / (w1 + w2); out.sigma = Math.max(1, Math.sqrt(1 / (w1 + w2))); }
      const c = Math.cos(add / R2D_), s = Math.sin(add / R2D_), f0 = out.fwd, l0 = out.left;
      out.pushOff = -add;                                                                   // (where the pushes alone say forward is, from the answer)
      out.accFwd = f0; out.fwd = f0.map((x, k) => c * x + s * l0[k]); out.left = cross(out.up, out.fwd); if (nC >= 8) out.courseOff = med - add;
      // (both needed: with only braking or only turning, a small error in the computer's own level looks like a turned board; or the two ways agree closely)
      out.lengthwise = S.reduce((a, m) => a + m.al * m.al, 0); out.sideways = S.reduce((a, m) => a + m.at * m.at, 0);
      out.ready = out.sigma < 4 && (out.lengthwise > 5 && out.sideways > 5 || out.sig < 3 && out.agree < 2) && out.gain > 0.6 && out.gain < 1.4 && out.pushes > 15 && !(out.agree >= 15);
      if (!out.ready) this.since = null; else { if (this.since === null) this.since = this.tLast; out.ready = this.tLast - this.since >= 5; }      // (for 5 s on end)
      out.rReady = out.ready && rOk && out.rs < 0.16 && out.rms < 0.2;      // (shaking hard: it can be half a metre off and not know it)
      out.t = this.tLast; out.drove = this.drove; this.res = out; return out;
    }
  }
  // least squares; the first unknown, how sure it is, and how much it moves with the tyres' creep. Rows: [what, value, weight, creep]
  function fitFirst(H) {
    const n = H[0][0].length, A = Array.from({ length: n }, () => new Array(n + 2).fill(0));
    for (const [h, y, g] of H) for (let a = 0; a < n; a++) if (h[a]) { A[a][n] += g * h[a] * y; for (let b = 0; b < n; b++) A[a][b] += g * h[a] * h[b]; }
    A[0][n + 1] = 1;
    for (let i = 0; i < n; i++) {            // Gauss-Jordan
      let p = i; for (let j = i + 1; j < n; j++) if (Math.abs(A[j][i]) > Math.abs(A[p][i])) p = j;
      if (Math.abs(A[p][i]) < 1e-9) return null; [A[i], A[p]] = [A[p], A[i]];
      const d = A[i][i]; for (let k = i; k < n + 2; k++) A[i][k] /= d;
      for (let j = 0; j < n; j++) if (j !== i) { const g = A[j][i]; for (let k = i; k < n + 2; k++) A[j][k] -= g * A[i][k]; }
    }
    let s2 = 0, slip = 0;
    for (const [h, y, g, c] of H) { let e = y, k = 0; for (let a = 0; a < n; a++) { e -= h[a] * A[a][n]; k += h[a] * A[a][n + 1]; } s2 += (g * e * k) ** 2; slip += g * k * c; }      // (how much each moment pulls on the answer)
    return { x: A[0][n], s: Math.sqrt(s2 * 2 * H.length / (H.length - n)), slip: Math.abs(slip) };
  }
  // in degrees: turned (the board's Y arrow, or X if Y stands up: + left of forward), tilted, and the same as pitch and roll
  function describe(r) {
    const ax = Math.abs(r.up[1]) < 0.8 ? 1 : 0, yaw = Math.atan2(r.left[ax], r.fwd[ax]) * R2D_;
    return { axis: ax ? "Y" : "X", yaw, tilt: Math.acos(Math.max(-1, Math.min(1, r.up[2]))) * R2D_, pitch: Math.asin(Math.max(-1, Math.min(1, r.up[ax]))) * R2D_, roll: Math.asin(Math.max(-1, Math.min(1, r.up[1 - ax]))) * R2D_ };
  }
  const matrix = r => [r.fwd, r.left, r.up];   // car = matrix x board
  return { Cal, describe, matrix, angle, wrap };
})();
// ==== MOUNT CALIBRATION (end) ====
