"use strict";
// ==== ROAD EYE (begin) ====
// Finds the painted lines of the car's own lane in camera pictures and follows them from picture to picture.
// Plain arithmetic on a small picture: no network, nothing leaves the phone.
//
// How: in every picture row below the horizon, thin stripes brighter (or yellower) than the road on both sides are
// picked out. Seen through a camera at a known height and angle, each one is a place on the road. A left and a right
// line with the same bend are fitted through them and carried along with the car's own speed and turn rate, so a gap
// in a dashed line or a bad picture doesn't matter.
//
// Axes: z forward along the camera's level direction, x to the right, metres, from the point on the road under the camera.
// Angles in radians: pitch + up, roll as in makeCamera (draw.js), turn rates + clockwise (to the right).
const RoadEye = (() => {
  const LINE = 0.13;                         // a painted line, m wide
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const N = 6, C = 0, W = 1, PSI = 2, K = 3, DP = 4, K1 = 5;   // the state: lane centre (m right), lane width, road direction, bend (1/m), pitch left over, how fast the bend tightens (1/m per m)

  class Eye {
    constructor(o) { this.cfg = Object.assign({ height: 1.3, pitch: 0, roll: 0, yaw: 0, ahead: 2.2, side: 0, far: 55 }, o); this.reset(); }
    // height, pitch, roll of the camera; yaw: where it points, + right of the car's forward; ahead: m ahead of the rear wheels; side: m right of the car's middle
    reset() {
      this.x = [0, 3.4, 0, 0, 0, 0]; this.wM = 3.4; this.P = null; this.on = false; this.conf = 0; this.q = [0, 0]; this.fill = [0, 0]; this.yel = [0, 0]; this.seenT = [-99, -99];
      this.try = 0; this.t = null; this.stat = null; this.last = null; this.votes = null; this.peaks = []; this.hist = []; this.trackS = 0; this.dpM = 0; this.bump = this.bump || 0;
    }
    // ---- one picture. im: {data: RGBA, w, h}, f: focal length in its pixels; cx, cy: the optical centre in it (px)
    // m: {t (s), v (m/s), yr (turn rate, rad/s, + right), bump (rad: how far the phone is tilted up from its usual angle just now, if it can tell), wide: still looking for the camera's angles}
    frame(im, f, cx, cy, m) {
      const dt = this.t === null ? 0.07 : clamp(m.t - this.t, 0.001, 1); if (this.t !== null && (m.t < this.t || m.t - this.t > 2)) this.lose();
      this.t = m.t; this.dt = dt; this.cam = { f, cx, cy, w: im.w, h: im.h }; if (fin_(m.bump)) { this.cfg.pitch += m.bump - this.bump; this.bump = m.bump; }
      if (this.on) this.predict(dt, m);
      this.find(im, f, cx, cy, m);
      if (this.on) { this.update(m, dt); if (this.on) this.check(m); } else this.start(m);
      return this.on;
    }
    lose() { this.on = false; this.P = null; this.conf = 0; this.q = [0, 0]; this.try = 0; this.votes = null; this.trackS = 0; this.hist = []; }
    // a picture point -> [a, b]: how far right and how far down per metre ahead (level axes)
    ray(px, py) {
      const { f, cx, cy } = this.cam, xn = (px - cx) / f, yn = (py - cy) / f, r = this.cfg.roll, p = this.cfg.pitch, uu = xn * Math.sin(r) - yn * Math.cos(r), zf = Math.cos(p) - Math.sin(p) * uu;
      return [(xn * Math.cos(r) + yn * Math.sin(r)) / zf, -(Math.sin(p) + Math.cos(p) * uu) / zf];
    }
    project(a, b) {                          // and back
      const { f, cx, cy } = this.cam, r = this.cfg.roll, p = this.cfg.pitch, d = Math.cos(p) - b * Math.sin(p), u = -b * Math.cos(p) - Math.sin(p);
      return [cx + f * (a * Math.cos(r) + u * Math.sin(r)) / d, cy - f * (u * Math.cos(r) - a * Math.sin(r)) / d];
    }
    // ---- stripes in every row
    find(im, f, cx, cy, m) {
      const { w, h, data } = im;
      if (!this.L || this.L.length !== w) { for (const k of ["L", "Y", "R"]) this[k] = new Float32Array(w); this.IL = new Float32Array(w + 1); this.IY = new Float32Array(w + 1); this.T = new Uint8Array(w); this.A = new Uint8Array(w); }
      const { L, Y, IL, IY, R, T, A } = this, out = this.peaks = [], H = this.cfg.height, dp = this.on ? this.x[DP] : 0, psi = this.on ? this.x[PSI] : -this.cfg.yaw;
      const hy = this.project(psi, -dp)[1], stat = this.still(im, m), y1 = h - 1; this.rows = [];
      for (let y = Math.max(0, Math.ceil(hy + f * H / this.cfg.far)); y < y1; y += y - hy < f * 0.08 ? 1 : 2) {
        const b = this.ray(cx + f * psi, y)[1] + dp; if (b < H / 70) continue;
        const z = H / b; if (z < 2.5) break;
        const ppm = f / z, k = y * w * 4; let il = 0, iy = 0;
        for (let x = 0, j = k; x < w; x++, j += 4) { const r = data[j], g = data[j + 1], bl = data[j + 2]; L[x] = 0.3 * r + 0.55 * g + 0.15 * bl; Y[x] = Math.min(r, g) - bl; IL[x] = il; IY[x] = iy; il += L[x]; iy += Y[x]; }
        IL[w] = il; IY[w] = iy; R.fill(0); this.rows.push([y, z]);
        // what the road looks like in this row: a strip straight ahead of the car
        const mid = this.project(psi - this.cfg.side / z, b - dp)[0], r0 = clamp(Math.round(mid - 0.9 * ppm), 0, w - 3), r1 = clamp(Math.round(mid + 0.9 * ppm), r0 + 2, w), roadY = (IY[r1] - IY[r0]) / (r1 - r0);
        let best = 0;
        for (let pass = 0; pass < 2; pass++) {       // one line; then two yellow ones side by side
          const wid = pass ? 0.33 : LINE, hw = clamp(wid / 2 * ppm, pass ? 1 : 0.7, 20), a = Math.max(1, Math.round(2 * hw)); if (pass && a === Math.max(1, Math.round(2 * clamp(LINE / 2 * ppm, 0.7, 7)))) break;
          const fl = Math.max(2, Math.round(0.15 * ppm)), gap = Math.max(1, Math.round(0.045 * ppm)), x0 = fl + gap, x1 = w - a - fl - gap;
          for (let x = x0; x < x1; x++) {    // the stripe from x to x + a, its two sides beyond a small gap
            const c = (IL[x + a] - IL[x]) / a, l = (IL[x - gap] - IL[x - gap - fl]) / fl, r = (IL[x + a + gap + fl] - IL[x + a + gap]) / fl, dl = c - Math.max(l, r);
            const cy_ = (IY[x + a] - IY[x]) / a, ly = (IY[x - gap] - IY[x - gap - fl]) / fl, ry = (IY[x + a + gap + fl] - IY[x + a + gap]) / fl, dy = cy_ - Math.max(ly, ry);
            let s, t = 0;
            // (paint has road on both sides; a curb or a path has grass on one)
            const sy = dy > 4 && dl > -12 && cy_ - roadY > 12 ? dy / 14 / (1 + ((ry - roadY) / 14) ** 2) : 0, e = Math.max(Math.abs(ly - roadY), Math.abs(ry - roadY));
            const sw = pass || dl < 3 ? 0 : dl / (12 + 0.08 * Math.min(l, r)) / (1 + (e / 13) ** 2) / (1 + (Math.max(0, cy_ - roadY - 8) / 12) ** 2) / (1 + (Math.max(0, Math.abs(l - r) - 0.5 * dl - 8) / 15) ** 2);
            if (sy > sw) { s = sy; t = 1; } else s = sw;
            if (s > R[x]) { R[x] = s; T[x] = t; A[x] = a; if (s > best) best = s; }
          }
        }
        if (best < 0.45) continue;
        const nm = Math.max(2, Math.round(0.12 * ppm)), cand = [];
        for (let x = 2; x < w - 2; x++) {
          const s = R[x]; if (s < 0.45) continue;
          let top = true; for (let j = Math.max(1, x - nm); j <= Math.min(w - 2, x + nm); j++) if (R[j] > s || R[j] === s && j < x) { top = false; break; }
          if (!top) continue;
          const l = R[x - 1], r = R[x + 1], d = l - 2 * s + r, px = x + A[x] / 2 - 0.5 + (d < 0 ? clamp(0.5 * (l - r) / d, -0.5, 0.5) : 0);
          if (stat && this.isStill(px, y)) continue;
          cand.push([px, s, T[x]]);
        }
        cand.sort((p, q) => q[1] - p[1]);
        for (const [px, s, ty] of cand.slice(0, 7)) { const [ra, rb] = this.ray(px, y); if (rb + dp < H / 70) continue; const u = (ra - psi) * H / (rb + dp); if (Math.abs(u + this.cfg.side) > 7) continue; out.push({ px, y, a: ra, b: rb, s: Math.min(2.5, s), ty }); }
      }
    }
    // things that stand still in the picture while the car turns (dashboard, its reflection, a mark on the glass) are no lines.
    // (One look for every 2 degrees of turning: on a straight road the real lines stand still as well.)
    still(im, m) {
      const G = 4, w = im.w, gw = Math.floor(w / G), gh = Math.floor(im.h / G); let s = this.stat; if (!s || s.gw !== gw || s.gh !== gh) s = this.stat = { gw, gh, G, m: new Float32Array(gw * gh), a: new Float32Array(gw * gh), n: 0 };
      s.turn = (s.turn || 0) + Math.abs(m.yr) * (this.dt || 0);
      if (m.v > 2 && s.turn > 0.035) {
        s.turn = 0; s.n++; const k = Math.max(1 / 60, 1 / s.n), d = im.data;
        for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { const j = (y * G * w + x * G) * 4, i = y * gw + x, e = d[j + 1 + (x + 1 < gw ? G * 4 : 0)] - d[j + 1 - (x ? G * 4 : 0)]; s.m[i] += k * (e - s.m[i]); s.a[i] += k * (Math.abs(e) - s.a[i]); }
      }
      return s.n > 25;
    }
    isStill(px, y) { const s = this.stat, i = Math.min(s.gh - 1, Math.round(y / s.G)) * s.gw, x = Math.round(px / s.G); for (let j = -1; j <= 1; j++) { const q = i + clamp(x + j, 0, s.gw - 1); if (s.a[q] > 5 && Math.abs(s.m[q]) > 0.8 * s.a[q]) return true; } return false; }

    // ---- try directions (and, at first, tilts) and see where stripes line up -> the best lane in this picture alone
    search(m) {
      const P = this.peaks, H = this.cfg.height, kap = this.on ? this.x[K] : m.v > 4 ? clamp(m.yr / m.v, -0.02, 0.02) : 0, y0 = -this.cfg.yaw, car = this.cfg.side, d0 = this.on ? this.x[DP] : this.dpM;
      const nY = m.wide ? 33 : 13, sY = m.wide ? 0.0105 : 0.0075, nP = m.wide ? 15 : 5, sP = m.wide ? 0.0125 : 0.006, B = 0.1, nb = 140, hl = this.hl || (this.hl = new Float32Array(nb)), hr = this.hr || (this.hr = new Float32Array(nb)); let best = null;
      for (let ip = 0; ip < nP; ip++) { const d = d0 + (ip - (nP - 1) / 2) * sP;
        for (let i = 0; i < nY; i++) { const psi = y0 + (i - (nY - 1) / 2) * sY; hl.fill(0); hr.fill(0);
          for (const p of P) { const b = p.b + d; if (b < H / 45) continue; const z = H / b, k = ((p.a - psi) * z - kap * z * z / 2 + 7) / B, k0 = Math.floor(k); if (k0 < 0 || k0 >= nb - 1) continue; const g = Math.min(1.3, p.s * p.s) * Math.min(1, 12 / z + 0.25), h = p.ty ? hl : hr, q = p.ty ? 1.3 * g : g; h[k0] += q * (1 - k + k0); h[k0 + 1] += q * (k - k0); }
          // the best line on the left and on the right of the car (yellow paint is never on the right)
          let l = 0, li = 0, ly = 0, r = 0, ri = 0;
          for (let k = 1; k < nb - 1; k++) { const u = k * B - 7 - car, w_ = hr[k] + 0.6 * (hr[k - 1] + hr[k + 1]); if (u > -3.4 && u < -0.6) { const y = hl[k] + 0.6 * (hl[k - 1] + hl[k + 1]), s = Math.max(w_, y); if (s > l) { l = s; li = k * B - 7; ly = y > w_ ? 1 : 0; } } if (u > 0.6 && u < 3.4 && w_ > r) { r = w_; ri = k * B - 7; } }
          const wid = ri - li, two = wid > 2.5 && wid < 4.6, fit = Math.exp(-0.5 * ((wid - 3.4) / 0.6) ** 2), sc = (two ? Math.max(l, r) + Math.min(l, r) * (0.3 + 0.7 * fit) : Math.max(l, r)) - 0.15 * Math.abs(i - (nY - 1) / 2) * (m.wide ? 0.2 : 1) - 0.1 * Math.abs(ip - (nP - 1) / 2);
          if (!best || sc > best.sc) best = { sc, psi, d, l, r, li, ri, ly, two }; } }
      if (!best) return null;
      const need = 6.5, wd = clamp(this.wM, 2.8, 4), L = best.l > need, R_ = best.r > need;
      if (best.two && L && R_) { best.c = (best.li + best.ri) / 2; best.w = best.ri - best.li; } else if (best.l > 1.5 * need && (best.l > best.r || best.ly)) { best.c = best.li + wd / 2; best.w = wd; } else if (best.r > 1.8 * need) { best.c = best.ri - wd / 2; best.w = wd; } else return null;
      best.L = L; best.R = R_; best.k = kap; return best;
    }
    take(b) { this.x = [b.c, b.w, b.psi, b.k, b.d, 0]; this.P = diag([0.3, 0.3, 0.02, 0.004, 0.015, 1e-4].map(s => s * s)); this.on = true; this.q = [b.L ? 0.5 : 0, b.R ? 0.5 : 0]; this.yel = [b.ly, 0]; this.conf = 0.2; this.try = 0; this.hist = []; this.trackS = 0; this.lost = 0; this.rival = 0; this.reach = 8; }
    start(m) {                               // no lane yet: the same answer a few times running
      const b = this.peaks.length >= 10 && m.v > 2 ? this.search(m) : null; if (!b) { this.try = Math.max(0, this.try - 1); return; }
      const was = this.cand; this.cand = b;
      if (was && Math.abs(was.c - b.c) < 0.5 && Math.abs(was.psi - b.psi) < 0.03 && Math.abs(was.d - b.d) < 0.03) this.try++; else this.try = 0;
      if (this.try >= 4) this.take(b);
    }
    check(m) {                               // following a lane: is there a much better one in the picture?
      if ((this.n = (this.n || 0) + 1) % 3) return;
      const b = this.peaks.length >= 10 && m.v > 2 ? this.search(m) : null; if (!b || Math.abs(b.c - this.x[C]) < 0.45 && Math.abs(b.psi - this.x[PSI]) < 0.06) { this.rival = Math.max(0, (this.rival || 0) - 1); return; }
      // what the followed lane would get by the same count
      const x = this.x, H = this.cfg.height; let l = 0, r = 0;
      for (const p of this.peaks) { const B = p.b + x[DP]; if (B < H / 45) continue; const z = H / B, u = (p.a - x[PSI]) * z - x[K] * z * z / 2 - x[K1] * z * z * z / 6 - x[C], g = Math.min(1.3, p.s * p.s) * Math.min(1, 12 / z + 0.25) * (p.ty ? 1.3 : 1); if (Math.abs(u + x[W] / 2) < 0.15) l += g; else if (!p.ty && Math.abs(u - x[W] / 2) < 0.15) r += g; }
      if (b.sc > 1.35 * (l + r) + 2) this.rival = (this.rival || 0) + 1; else this.rival = Math.max(0, (this.rival || 0) - 1);
      if (this.rival >= 4) this.take(b);
    }
    // ---- the car moved on
    predict(dt, m) {
      const x = this.x, ds = m.v * dt, dth = m.yr * dt, al = Math.exp(-dt / 1.5);
      x[C] += (x[PSI] + this.cfg.yaw) * ds - dth * this.cfg.ahead; x[PSI] += x[K] * ds - dth; x[K] += x[K1] * ds; x[K1] *= Math.exp(-ds / 40); x[DP] = this.dpM + (x[DP] - this.dpM) * al;
      const F = eye(N); F[C][PSI] = ds; F[PSI][K] = ds; F[K][K1] = ds; F[K1][K1] = Math.exp(-ds / 40); F[DP][DP] = al; this.P = add(mul(mul(F, this.P), tr(F)), diag([0.15, 0.12, 0.012, 0.0022 + 0.0001 * m.v, 0.012, 5e-5].map(s => s * s * dt)));
      this.trackS += ds; this.reach = Math.max(0, this.reach - ds);
      // drove over a line: the next lane is the car's lane now
      const mid = this.cfg.side + x[C];       // the lane's middle, from the car's middle
      if (mid < -x[W] / 2 - 0.25) { x[C] += x[W]; this.q = [this.q[1], 0]; this.yel = [this.yel[1], 0]; this.fill = [this.fill[1], 0]; } else if (mid > x[W] / 2 + 0.25) { x[C] -= x[W]; this.q = [0, this.q[0]]; this.yel = [0, this.yel[0]]; this.fill = [0, this.fill[0]]; }
    }
    // ---- fit both lines through the stripes near where they should be
    update(m, dt) {
      const H = this.cfg.height, f = this.cam.f, x0 = this.x.slice(), Pi = inv(this.P); if (!Pi) { this.lose(); return; }
      const trust = this.q.map(q => clamp(q / 0.25, 0.12, 1)), both = Math.min(...this.q) > 0.25; let inn = [0, 0], out = [0, 0], zs = [[], []];
      let x = x0.slice(), hits = [0, 0], yel = [0, 0], A = null;
      for (let it = 0; it < 4; it++) {
        A = Pi.map(r => r.slice()); const g = new Array(N).fill(0); hits = [0, 0]; yel = [0, 0]; inn = [0, 0]; out = [0, 0]; zs = [[], []];
        for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) g[i] += Pi[i][j] * (x0[j] - x[j]);
        for (const p of this.peaks) {
          const B = p.b + x[DP]; if (B < H / 65) continue; const z = H / B; let side = -1, e = 0, ae = 1e9;
          for (let s = 0; s < (p.ty ? 1 : 2); s++) { const o = x[C] + (s ? 0.5 : -0.5) * x[W], d = p.a - (x[PSI] + o / z + x[K] * z / 2 + x[K1] * z * z / 6); if (Math.abs(d) < ae) { ae = Math.abs(d); e = d; side = s; } }
          const near = Math.max(0.08 / z, 1.2 / f), str = Math.min(1, p.s * p.s); if (ae < near) { inn[side] += str; zs[side].push(z); } else if (ae < 4 * near) out[side] += str;
          const gate = Math.max(0.28 / z, 2.5 / f) * (it ? 1 : 1.8) * (this.trackS < 20 ? 1.5 : 1); if (ae > gate) continue;
          const sig = Math.hypot(1.1 / f, 0.05 / z) * 2.2 / Math.sqrt(Math.min(1.5, p.s)), w = trust[side] * str / (sig * sig) / (1 + (e / (gate * 0.45)) ** 2), sg = side ? 0.5 : -0.5, o = x[C] + sg * x[W], h = [1 / z, sg / z, 1, z / 2, o / H - x[K] * z * z / (2 * H) - x[K1] * z * z * z / (3 * H), z * z / 6];
          for (let i = 0; i < N; i++) { g[i] += w * h[i] * e; for (let j = 0; j < N; j++) A[i][j] += w * h[i] * h[j]; }
          hits[side] += Math.min(1, p.s); if (p.ty) yel[side] += Math.min(1, p.s);
        }
        // what's usual: the lane's width, the bend the car is driving now, the tilt it had
        const pr = (i, want, s) => { const w = 1 / (s * s); A[i][i] += w; g[i] += w * (want - x[i]); };
        pr(W, 3.4, 1.2); if (!both) pr(W, this.wM, 0.15); pr(K1, 0, 1.5e-4); pr(DP, this.dpM, m.wide ? 0.06 : 0.02); if (!m.wide) pr(PSI, -this.cfg.yaw, 0.08); if (m.v > 4) pr(K, clamp(m.yr / m.v, -0.05, 0.05), 0.02);
        const S = inv(A); if (!S) break; const dx = S.map(r => r.reduce((a, q, j) => a + q * g[j], 0)); x = x.map((q, i) => q + dx[i]); this.P = S;
        if (Math.abs(dx[C]) < 0.005 && Math.abs(dx[PSI]) < 2e-4) break;
      }
      x[W] = clamp(x[W], 2.4, 4.8); x[K] = clamp(x[K], -0.06, 0.06); x[K1] = clamp(x[K1], -6e-4, 6e-4); this.x = x; if (both && x[W] > 2.6 && x[W] < 4.4) this.wM += Math.min(1, dt / 3) * (x[W] - this.wM);
      // how much of each line could have been seen, and was
      const k = 1 - Math.exp(-dt / 0.5);
      for (let s = 0; s < 2; s++) { const could = this.visible(x, s), got = could > 6 ? clamp((inn[s] - out[s] / 3) / could, 0, 1) : 0;   // (paint sits on the line; rough road is hit anywhere)
        this.q[s] += k * (got - this.q[s]); if (hits[s] > 4) { this.yel[s] += 0.15 * (yel[s] / hits[s] - this.yel[s]); this.seenT[s] = m.t; } this.fill[s] += 0.03 * (got - this.fill[s]); }
      // how far ahead the lines were really seen (what's beyond is a guess)
      let far = 0; for (let s = 0; s < 2; s++) if (this.q[s] > 0.15 && zs[s].length > 5) { const q = zs[s].sort((a, b) => a - b); far = Math.max(far, q[Math.floor(0.93 * (q.length - 1))]); }
      if (far) this.reach += (1 - Math.exp(-dt / 0.3)) * (far - this.reach);
      // confidence: both lines well seen = 1; one line = a bit less; less when the fit is loose or the lane looks odd
      const a = Math.max(...this.q), b = Math.min(...this.q), seen = clamp(a / 0.3, 0, 1) * 0.75 + clamp(b / 0.25, 0, 1) * 0.25, tight = clamp(1.5 - Math.sqrt(this.P[C][C]) / 0.25, 0, 1), age = clamp(this.trackS / 25, 0, 1), odd = x[W] < 2.6 || x[W] > 4.5 ? 0.5 : 1;
      const want = seen * tight * (0.3 + 0.7 * age) * odd; this.conf += (want > this.conf ? 1 - Math.exp(-dt / 0.5) : 1 - Math.exp(-dt / 0.35)) * (want - this.conf);
      this.lost = a < 0.07 ? (this.lost || 0) + dt : 0; if (this.lost > 1.2 || Math.sqrt(this.P[C][C]) > 1 || Math.abs(x[PSI] + this.cfg.yaw) > (m.wide ? 0.3 : 0.16)) this.lose();
    }
    visible(x, s) {                          // rows in which this line would be inside the picture
      const { w } = this.cam, o = x[C] + (s ? 0.5 : -0.5) * x[W]; let n = 0;
      for (const [, z] of this.rows) { if (z > 38 || z < 4.5) continue; const px = this.project(x[PSI] + o / z + x[K] * z / 2 + x[K1] * z * z / 6, this.cfg.height / z - x[DP])[0]; if (px > 6 && px < w - 6) n++; }
      return n;
    }
    // the lane's middle z metres ahead (m right of the camera's axis), and its two lines
    at(z, s = 0) { const x = this.x; return x[C] + s * x[W] / 2 + x[PSI] * z + x[K] * z * z / 2 + x[K1] * z * z * z / 6; }
  }
  // ---- where the car is going in the picture, from how everything in it spreads out (works without any paint)
  // Small patches are followed from one picture to the next. Once the turning is taken out, they all move straight away
  // from one point: the direction of travel.
  class Flow {
    constructor() { this.g = null; this.pts = []; this.t = -9; }
    add(im, f, cx, cy, m, hy) {              // hy: about where the horizon is (px) -> {tx, ty, sd, n} or null
      const dt = m.t - this.t; if (dt > 0 && dt < 0.08) return null;
      const { w, h, data } = im, y0 = clamp(Math.round(hy - 0.3 * f), 0, h - 30), y1 = clamp(Math.round(hy + 0.28 * f), y0 + 20, h), H = y1 - y0, g = new Uint8Array(w * H);
      for (let i = 0, j = y0 * w * 4 + 1; i < g.length; i++, j += 4) g[i] = data[j];
      const old = this.g, pts = this.pts, oy = this.y0, oH = this.H; this.g = g; this.y0 = y0; this.H = H; this.t = m.t; this.pts = this.corners(g, w, H);
      if (!old || dt > 0.3 || dt <= 0 || pts.length < 15) return null;
      const P = 4, S = 9, F = [], wy = m.yr * dt * f;
      for (const [x, y] of pts) {            // the patch in the new picture, near where the turn alone would put it
        const X0 = Math.round(x - wy), Y0 = y + oy - y0; let best = 1e9, bx = 0, by = 0, sec = 1e9; const E = this.E || (this.E = new Float32Array(400)), n = 2 * S + 1;
        if (X0 - S - P < 0 || X0 + S + P >= w || Y0 - S - P < 0 || Y0 + S + P >= H || y - P < 0 || y + P >= oH) continue;
        for (let dy = -S; dy <= S; dy++) for (let dx = -S; dx <= S; dx++) { let e = 0; for (let j = -P; j <= P && e < best * 1.5 + 50; j++) { let a = (y + j) * w + x - P, b = (Y0 + dy + j) * w + X0 + dx - P; for (let i = -P; i <= P; i++) { const d = old[a++] - g[b++]; e += d < 0 ? -d : d; } } E[(dy + S) * n + dx + S] = e; if (e < best) { best = e; bx = dx; by = dy; } }
        if (Math.abs(bx) === S || Math.abs(by) === S || best > 9 * 81) continue;
        for (let dy = -S; dy <= S; dy++) for (let dx = -S; dx <= S; dx++) if (Math.abs(dx - bx) > 2 || Math.abs(dy - by) > 2) { const e = E[(dy + S) * n + dx + S]; if (e < sec) sec = e; }
        if (best > 0.75 * sec) continue;
        const q = (l, c, r) => { const d = l - 2 * c + r; return d > 0 ? clamp(0.5 * (l - r) / d, -0.5, 0.5) : 0; }, k = (by + S) * n + bx + S, xx = X0 + bx + q(E[k - 1], E[k], E[k + 1]), yy = Y0 + by + q(E[k - n], E[k], E[k + n]) + y0, yo = y + oy;
        if (yo > hy + 0.06 * f && Math.hypot(xx - x, yy - yo) < 0.8) continue;      // (on the road but standing still: a reflection or the car's own shadow)
        F.push([(x - cx) / f, (yo - cy) / f, (xx - x) / f, (yy - yo) / f]);
      }
      if (F.length < 12) return null;
      // direction of travel (tx, ty) and the turn between the two pictures (3)
      const ty0 = (hy - cy) / f, t = [0, ty0, 0, m.yr * dt, 0], sP = [0.6, 0.4, 0.02, 0.002 + 0.03 * Math.abs(m.yr * dt), 0.01], t0 = t.slice(); let A, w1 = 0;
      for (let it = 0; it < 12; it++) {
        A = diag(sP.map(s => 1 / (s * s))); const B = t.map((v, i) => (t0[i] - v) * A[i][i]), sg = (it < 4 ? 2 : 0.7) / f; w1 = 0;
        for (const [x, y, dx, dy] of F) {
          const rx = x - t[0], ry = y - t[1], d = Math.hypot(rx, ry); if (d < 0.02) continue;
          const ux = dx - (x * y * t[2] - (1 + x * x) * t[3] + y * t[4]), uy = dy - ((1 + y * y) * t[2] - x * y * t[3] - x * t[4]), e = (ux * ry - uy * rx) / d, k = 1 / (1 + (e / (2 * sg)) ** 2) / (sg * sg), fwd = ux * rx + uy * ry; if (fwd < -0.5 / f * d * 3) continue;
          const J = [-uy / d, ux / d, (x * y * ry - (1 + y * y) * rx) / d, (-(1 + x * x) * ry + x * y * rx) / d, (y * ry + x * rx) / d]; w1 += k * sg * sg;
          for (let i = 0; i < 5; i++) { B[i] += k * J[i] * e; for (let j = 0; j < 5; j++) A[i][j] += k * J[i] * J[j]; }
        }
        const C_ = inv(A); if (!C_) return null; let mx = 0; for (let i = 0; i < 5; i++) { const d = C_[i].reduce((a, q, j) => a + q * B[j], 0); t[i] += d; mx = Math.max(mx, Math.abs(d)); } if (it > 4 && mx < 1e-5) break;
      }
      const C_ = inv(A); if (!C_ || w1 < 10) return null;
      return { tx: t[0], ty: t[1], sx: Math.sqrt(C_[0][0]), sy: Math.sqrt(C_[1][1]), n: w1, all: F.length };
    }
    corners(g, w, H) {                       // the best-marked spot in every tile
      const out = [], T = 24; for (let ty = 14; ty + T < H - 14; ty += T) for (let tx = 14; tx + T < w - 14; tx += T) { let best = 300, bx = 0, by = 0;
        for (let y = ty; y < ty + T; y += 2) for (let x = tx; x < tx + T; x += 2) { let a = 0, b = 0, c = 0; for (let j = -2; j <= 2; j += 2) for (let i = -2; i <= 2; i += 2) { const k = (y + j) * w + x + i, gx = g[k + 1] - g[k - 1], gy = g[k + w] - g[k - w]; a += gx * gx; b += gx * gy; c += gy * gy; } const q = (a + c) / 2 - Math.sqrt((a - c) * (a - c) / 4 + b * b); if (q > best) { best = q; bx = x; by = y; } }
        if (bx) out.push([bx, by]); }
      return out;
    }
  }

  // ---- the camera's angle, direction and height, learned while driving
  // Two sources: on a straight road the two lines meet where the road goes; and everything in the picture spreads out
  // from the direction of travel. Many looks are collected along the way; odd ones don't count.
  class Cal {
    constructor(eye, o) { this.eye = eye; this.flow = new Flow(); this.o = Object.assign({ height: 1.3, pitch: 0, yaw: 0 }, o); this.reset(); }
    reset() { this.s = []; this.fs = []; this.w = []; this.d = 0; this.pct = 0; this.set(this.o.pitch, this.o.yaw, this.o.height); }
    get wide() { return this.pct < 0.3; }
    // change the eye's angles without moving the lane it's following
    set(pitch, yaw, height) {
      const e = this.eye, c = e.cfg, p0 = c.pitch - e.bump, k = height / c.height; c.pitch = pitch + e.bump; c.yaw = yaw; c.height = height;
      if (e.on) { const x = e.x; x[DP] += pitch - p0; x[C] *= k; x[W] *= k; x[K] /= k; x[K1] /= k * k; } e.wM *= k;
    }
    // one picture, after eye.frame()
    add(im, f, cx, cy, m, dt) {
      const e = this.eye, x = e.x; this.d += m.v * dt; let news = false;
      // the scene spreading out: often at first, then now and then
      this.wait = (this.wait || 0) - dt;
      if (m.v > 5 && Math.abs(m.yr) < 0.06 && (this.pair || this.wait <= 0)) {
        const r = this.flow.add(im, f, cx, cy, m, e.project(0, 0)[1]);
        if (r) { if (this.pct > 0.8) { this.pair = false; this.wait = 1; }
          if (r.sx < 0.1 && r.sy < 0.1 && Math.abs(r.tx) < 0.4) { const [a, b] = e.ray(cx + f * r.tx, cy + f * r.ty); this.fs.push([e.cfg.pitch - e.bump + Math.atan(b), -(Math.atan(a) - m.yr * e.cfg.ahead / m.v), 1 / (r.sy * r.sy + 2.5e-4), 1 / (r.sx * r.sx + 2.5e-4)]); if (this.fs.length > 300) this.fs.shift(); news = true; } }
        else this.pair = true;
      } else if (Math.abs(m.yr) >= 0.06 || m.v <= 5) this.flow.g = null;
      if (e.on && e.conf > 0.45 && e.trackS > 12 && m.v > 7 && Math.abs(m.yr / m.v) < 0.002 && Math.abs(x[K]) < 0.003 && this.d > 1.5 && Math.min(...e.q) > 0.3 && x[W] > 2.7 && x[W] < 4.4) {
        this.d = 0; this.s.push([e.cfg.pitch - e.bump - x[DP], -x[PSI], 1, 1]); if (this.s.length > 300) this.s.shift(); news = true;
        this.w.push(x[W] / e.cfg.height * (m.v > 20 ? 3.4 / 3.6 : 1)); if (this.w.length > 200) this.w.shift();
      }
      if (!news || this.s.length + this.fs.length < 8) return false;
      // the phone was moved: the last looks all say something else
      for (const s of [this.s, this.fs]) if (s.length > 80) { const l = s.slice(-30), d = i => middle(l, i) - middle(s, i); if (Math.hypot(d(0), d(1)) > 0.045) { this.s = s === this.s ? l : []; this.fs = s === this.s ? [] : s === this.fs ? l : []; this.pct = 0.3; break; } }
      // both together, each as good as its spread and number say (a lane line look is the finer one)
      const sets = [], sum = (S, i) => S.reduce((a, q) => a + q[i], 0);
      if (this.s.length > 4) { const q = 1 / (0.015 ** 2 / this.s.length + 0.003 ** 2); sets.push([this.s, q, q]); }
      if (this.fs.length > 7) sets.push([this.fs, 1 / (2.5 / sum(this.fs, 2) + 0.005 ** 2), 1 / (2.5 / sum(this.fs, 3) + 0.005 ** 2)]);
      if (!sets.length) return false;
      const val = i => sets.reduce((a, q) => a + middle(q[0], i) * q[1 + i], 0) / sum(sets, 1 + i), tot = Math.min(sum(sets, 1), sum(sets, 2));
      this.sd = 1 / Math.sqrt(tot);
      // height: lanes are usually about 3.4 m wide on ordinary roads, 3.6 m on fast ones
      const n = this.w.length, sh = n > 10 ? 0.1 : 9, hw = n > 10 ? 3.4 / mid(this.w) : 1.3, h = clamp((hw / sh ** 2 + this.o.height / 0.2 ** 2) / (1 / sh ** 2 + 1 / 0.2 ** 2), 0.8, 1.6);
      this.set(val(0), val(1), e.cfg.height + clamp(h - e.cfg.height, -0.01, 0.01));
      this.pct = clamp((0.022 - this.sd) / 0.0165, 0.05, 1);
      return true;
    }
  }
  // the middle of many looks (the i-th number, each with its weight at i + 2), leaving out the odd ones
  const middle = (S, i) => {
    const v = S.map(q => [q[i], q[i + 2]]).sort((a, b) => a[0] - b[0]), med = a => { let t = a.reduce((s, q) => s + q[1], 0) / 2; for (const q of a) if ((t -= q[1]) <= 0) return q[0]; return a[a.length - 1][0]; };
    const m = med(v), d = Math.max(0.004, 1.48 * med(v.map(q => [Math.abs(q[0] - m), q[1]]).sort((a, b) => a[0] - b[0]))); let n = 0, t = 0; for (const [x, w] of v) if (Math.abs(x - m) < 2.5 * d) { n += x * w; t += w; } return n / t;
  };
  const mid = a => { const b = a.slice().sort((p, q) => p - q), n = b.length; return n ? (b[(n - 1) >> 1] + b[n >> 1]) / 2 : NaN; };
  const fin_ = Number.isFinite, eye = n => Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => +(i === j))), diag = d => d.map((v, i) => d.map((_, j) => i === j ? v : 0));
  const tr = A => A[0].map((_, j) => A.map(r => r[j])), mul = (A, B) => A.map(r => B[0].map((_, j) => r.reduce((a, v, k) => a + v * B[k][j], 0))), add = (A, B) => A.map((r, i) => r.map((v, j) => v + B[i][j]));
  function inv(M) {
    const n = M.length, A = M.map((r, i) => [...r, ...r.map((_, j) => +(i === j))]);
    for (let i = 0; i < n; i++) {
      let p = i; for (let j = i + 1; j < n; j++) if (Math.abs(A[j][i]) > Math.abs(A[p][i])) p = j;
      if (!(Math.abs(A[p][i]) > 1e-14)) return null; [A[i], A[p]] = [A[p], A[i]]; const d = A[i][i]; for (let k = 0; k < 2 * n; k++) A[i][k] /= d;
      for (let j = 0; j < n; j++) if (j !== i) { const g = A[j][i]; if (g) for (let k = 0; k < 2 * n; k++) A[j][k] -= g * A[i][k]; }
    }
    return A.map(r => r.slice(n));
  }
  // ---- one job: a picture in, what the road looks like out (run by roadworker.js, or in the page if it can't)
  // q: {data, w, h, f, m: {t, v, yr}, start: {pitch, yaw, height}, roll, ahead, fixed: {pitch, yaw, height} or null, reset, show}
  class Job {
    run(q) {
      const t0 = performance.now(), k = q.w + "x" + q.h, im = { data: new Uint8ClampedArray(q.data), w: q.w, h: q.h }, m = q.m;
      if (!this.eye || q.reset || this.k !== k) { this.k = k; this.eye = new Eye({ height: q.start.height, pitch: q.start.pitch, yaw: q.start.yaw, ahead: q.ahead }); this.cal = new Cal(this.eye, q.start); this.t = m.t; }
      const e = this.eye, c = this.cal; e.cfg.roll = q.roll;
      if (q.fixed) { c.set(q.fixed.pitch, q.fixed.yaw, q.fixed.height); m.wide = false; } else m.wide = c.wide;
      e.frame(im, q.f, q.w / 2, q.h / 2, m);
      if (!q.fixed) c.add(im, q.f, q.w / 2, q.h / 2, m, clamp(m.t - this.t, 0, 1)); this.t = m.t;
      return { t: m.t, on: e.on, conf: e.on ? e.conf : 0, x: e.x.slice(), reach: e.on ? e.reach : 0, q: e.q.slice(), yel: e.yel.slice(), fill: e.fill.slice(), pitch: e.cfg.pitch, yaw: e.cfg.yaw, height: e.cfg.height, roll: e.cfg.roll, ahead: e.cfg.ahead,
        pct: q.fixed ? 1 : c.pct, looks: [c.s.length, c.fs.length], dots: q.show ? e.peaks.map(p => [p.px / q.w, p.y / q.h, p.ty, (p.a - 0), p.b]) : null, ms: performance.now() - t0 };
    }
  }
  return { Eye, Cal, Flow, Job };
})();
// ==== ROAD EYE (end) ====
