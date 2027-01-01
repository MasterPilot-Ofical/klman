"use strict";
// =====================================================================================
// Canvas helpers
// =====================================================================================
function fitCanvas(c) {                   // sharp on the iPhone's 3x screen
  const dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  const ctx = c.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return [ctx, w, h];
}

// =====================================================================================
// Artificial horizon
// =====================================================================================
function drawHorizon(c) {
  const [p, w, h] = fitCanvas(c);
  p.fillStyle = "#0f1115"; p.fillRect(0, 0, w, h);
  const r_ = S.latest, q = r_ ? attitudeQ(r_) : null;
  let heading = 0, pitch = 0, roll = 0;
  if (q) { const [y, pt, rl] = yawPitchRoll(quatMatrix(...q)); heading = ((-y * R2D) % 360 + 360) % 360; pitch = pt * R2D; roll = rl * R2D; }
  const aligned = r_ && (v(r_, "nav_flags", 0) & NAV.HEADING);
  const tapeH = 30, side = Math.min(w - 120, h - tapeH - 16), r = side / 2, cx = w / 2, cy = 6 + r;
  const ppd = r / 32;
  // moving part
  p.save();
  p.beginPath(); p.arc(cx, cy, r, 0, Math.PI * 2); p.clip();
  p.translate(cx, cy); p.rotate(-roll * D2R);
  const y0 = pitch * ppd, big = r * 8;
  let gsky = p.createLinearGradient(0, y0 - r * 2, 0, y0); gsky.addColorStop(0, "#1d4f8f"); gsky.addColorStop(1, "#3f86d1");
  p.fillStyle = "#1d4f8f"; p.fillRect(-big, y0 - big, 2 * big, big);
  p.fillStyle = gsky; p.fillRect(-big, y0 - r * 2, 2 * big, r * 2);
  let ggr = p.createLinearGradient(0, y0, 0, y0 + r * 2); ggr.addColorStop(0, "#8a5a2e"); ggr.addColorStop(1, "#5a3818");
  p.fillStyle = "#5a3818"; p.fillRect(-big, y0, 2 * big, big);
  p.fillStyle = ggr; p.fillRect(-big, y0, 2 * big, r * 2);
  p.strokeStyle = "#fff"; p.lineWidth = 2; p.beginPath(); p.moveTo(-big, y0); p.lineTo(big, y0); p.stroke();
  p.font = "600 " + Math.max(10, Math.min(14, r / 11)) + "px -apple-system, sans-serif"; p.fillStyle = "#fff"; p.textBaseline = "middle";
  for (let deg = -90; deg <= 90; deg += 5) {
    if (!deg) continue;
    const y = y0 - deg * ppd;
    if (Math.abs(y) > r * 0.82) continue;
    const half = r * (deg % 10 === 0 ? 0.3 : 0.14);
    p.setLineDash(deg > 0 ? [] : [5, 4]); p.lineWidth = 1.6;
    p.beginPath(); p.moveTo(-half, y); p.lineTo(half, y); p.stroke();
    if (deg % 10 === 0) { const lb = String(Math.abs(deg)); p.textAlign = "right"; p.fillText(lb, -half - 5, y); p.textAlign = "left"; p.fillText(lb, half + 5, y); }
  }
  p.setLineDash([]);
  const rr = r * 0.9;
  p.lineWidth = 2;
  for (const a of [-60, -45, -30, -20, -10, 10, 20, 30, 45, 60]) {
    const t = a * D2R, r2 = rr - r * ([-60, -30, 30, 60].includes(a) ? 0.09 : 0.05);
    p.beginPath(); p.moveTo(rr * Math.sin(t), -rr * Math.cos(t)); p.lineTo(r2 * Math.sin(t), -r2 * Math.cos(t)); p.stroke();
  }
  p.beginPath(); p.moveTo(0, -rr); p.lineTo(-r * 0.04, -rr + r * 0.08); p.lineTo(r * 0.04, -rr + r * 0.08); p.closePath(); p.fill();
  p.restore();
  // fixed part
  p.strokeStyle = "#3a3f4a"; p.lineWidth = 3; p.beginPath(); p.arc(cx, cy, r, 0, Math.PI * 2); p.stroke();
  const ptrY = cy - r * 0.8;
  p.fillStyle = "#ffcc33"; p.strokeStyle = "#000"; p.lineWidth = 1;
  p.beginPath(); p.moveTo(cx, ptrY); p.lineTo(cx - r * 0.05, ptrY + r * 0.09); p.lineTo(cx + r * 0.05, ptrY + r * 0.09); p.closePath(); p.fill(); p.stroke();
  const wing = r * 0.42, drop = r * 0.07, thick = Math.max(3, r * 0.035);
  for (const sgn of [-1, 1]) {
    for (const [col, lw] of [["#000", thick + 2.5], ["#ffcc33", thick]]) {
      p.strokeStyle = col; p.lineWidth = lw; p.lineJoin = "round";
      p.beginPath(); p.moveTo(cx + sgn * wing, cy); p.lineTo(cx + sgn * r * 0.14, cy); p.lineTo(cx + sgn * r * 0.14, cy + drop); p.stroke();
    }
  }
  p.fillStyle = "#ffcc33"; p.strokeStyle = "#000"; p.lineWidth = 1.5; p.beginPath(); p.arc(cx, cy, thick * 0.9, 0, Math.PI * 2); p.fill(); p.stroke();
  // pitch / roll numbers beside the dial
  p.fillStyle = "#9aa0ad"; p.font = "600 12px -apple-system, sans-serif"; p.textBaseline = "alphabetic";
  p.textAlign = "right"; p.fillText("PITCH", cx - r - 10, cy - 8);
  p.textAlign = "left"; p.fillText("ROLL", cx + r + 10, cy - 8);
  p.fillStyle = "#e6e8ec"; p.font = "600 19px -apple-system, sans-serif";
  p.textAlign = "right"; p.fillText((pitch >= 0 ? "+" : "") + pitch.toFixed(1) + "°", cx - r - 10, cy + 14);
  p.textAlign = "left"; p.fillText((roll >= 0 ? "+" : "") + roll.toFixed(1) + "°", cx + r + 10, cy + 14);
  if (level) { p.fillStyle = "#ffd166"; p.font = "600 11px -apple-system, sans-serif"; p.textAlign = "right"; p.fillText("LEVELED", cx - r - 10, cy + 32); }
  // heading tape
  const ty = h - tapeH - 4, tx0 = 8, tw = w - 16;
  p.fillStyle = "#1f2229"; p.strokeStyle = "#3a3f4a"; p.lineWidth = 1;
  roundRect(p, tx0, ty, tw, tapeH, 7); p.fill(); p.stroke();
  p.save(); roundRect(p, tx0, ty, tw, tapeH, 7); p.clip();
  const span = 70, ppdh = tw / span, dim = !aligned;
  p.font = "600 11px -apple-system, sans-serif"; p.textAlign = "center"; p.textBaseline = "alphabetic";
  for (let deg = Math.floor(heading - span / 2) - 5; deg <= heading + span / 2 + 5; deg++) {
    if (deg % 5) continue;
    const x = cx + (deg - heading) * ppdh, d = ((deg % 360) + 360) % 360, major = d % 10 === 0;
    p.strokeStyle = dim ? "#6b7080" : "#c8ccd4"; p.lineWidth = 1.4;
    p.beginPath(); p.moveTo(x, ty + 2); p.lineTo(x, ty + (major ? tapeH * 0.3 : tapeH * 0.17)); p.stroke();
    if (major) {
      const lb = { 0: "N", 90: "E", 180: "S", 270: "W" }[d] || String(d / 10).padStart(2, "0");
      p.fillStyle = lb === "N" && !dim ? "#ffd166" : dim ? "#6b7080" : "#e6e8ec";
      p.fillText(lb, x, ty + tapeH * 0.3 + 12);
    }
  }
  p.restore();
  p.fillStyle = "#0f1115"; p.strokeStyle = "#c8ccd4"; roundRect(p, cx - 30, ty - 10, 60, 19, 5); p.fill(); p.stroke();
  p.fillStyle = "#e6e8ec"; p.font = "600 12.5px -apple-system, sans-serif"; p.textAlign = "center"; p.textBaseline = "middle";
  p.fillText(String(Math.round(heading) % 360).padStart(3, "0") + "°", cx, ty - 0.5);
  if (dim && r_) { p.fillStyle = "#ffd166"; p.font = "11px -apple-system, sans-serif"; p.fillText("north not found yet: heading not true", cx, ty - 20); }
  if (!r_) {
    p.fillStyle = "rgba(15,17,21,0.7)"; p.fillRect(0, 0, w, h);
    p.fillStyle = "#c8ccd4"; p.font = "15px -apple-system, sans-serif"; p.textAlign = "center"; p.textBaseline = "middle";
    p.fillText("No data yet: tap Connect at the top", w / 2, h / 2);
  }
}
function roundRect(p, x, y, w, h, r) {
  p.beginPath(); p.moveTo(x + r, y); p.arcTo(x + w, y, x + w, y + h, r); p.arcTo(x + w, y + h, x, y + h, r);
  p.arcTo(x, y + h, x, y, r); p.arcTo(x, y, x + w, y, r); p.closePath();
}

// =====================================================================================
// 3D view (a cube, like the desktop viewer; drag to turn the camera)
// =====================================================================================
const cubeView = { az: 205, el: 24, follow: new Set(store.get("follow", [])), anim: null };
const FACES = [
  [[1, 0, 0], [[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]], [200, 70, 60], "+X"],
  [[-1, 0, 0], [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]], [110, 45, 40], "-X"],
  [[0, 1, 0], [[-1, 1, -1], [-1, 1, 1], [1, 1, 1], [1, 1, -1]], [60, 160, 90], "+Y"],
  [[0, -1, 0], [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]], [40, 90, 60], "-Y"],
  [[0, 0, 1], [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]], [60, 110, 215], "+Z"],
  [[0, 0, -1], [[-1, -1, -1], [-1, 1, -1], [1, 1, -1], [1, -1, -1]], [40, 60, 120], "-Z"],
];
function camera() {
  const az = cubeView.az * D2R, el = cubeView.el * D2R;
  const cam = [Math.sin(az) * Math.cos(el), Math.cos(az) * Math.cos(el), Math.sin(el)];
  const f = cam.map(c => -c);
  let right = [f[1] * 1 - f[2] * 0, f[2] * 0 - f[0] * 1, 0];   // f x up(0,0,1)
  const rn = Math.hypot(...right) || 1; right = right.map(c => c / rn);
  const up = [right[1] * f[2] - right[2] * f[1], right[2] * f[0] - right[0] * f[2], right[0] * f[1] - right[1] * f[0]];
  let light = [cam[0] + 0.3, cam[1] + 0.2, cam[2] + 0.8]; const ln = Math.hypot(...light); light = light.map(c => c / ln);
  return { cam, right, up, light };
}
function viewFrames(R) {                  // Follow: take the followed angles out of the cube, give them to the camera
  if (!cubeView.follow.size) return [R, [[1, 0, 0], [0, 1, 0], [0, 0, 1]]];
  const [yaw, pitch, roll] = yawPitchRoll(R);
  const D = mmul(mmul(rotZ(cubeView.follow.has("yaw") ? 0 : yaw), rotX(cubeView.follow.has("pitch") ? 0 : pitch)), rotY(cubeView.follow.has("roll") ? 0 : roll));
  return [D, mmul(D, mT(R))];
}
function drawCube(c) {
  const [p, w, h] = fitCanvas(c);
  p.fillStyle = "#15171c"; p.fillRect(0, 0, w, h);
  const r_ = S.latest, q = r_ ? attitudeQ(r_) : [1, 0, 0, 0];
  const Rtrue = quatMatrix(...(q || [1, 0, 0, 0]));
  const [R, W] = viewFrames(Rtrue);
  const C = camera(), cx = w / 2, cy = h / 2 + 4, scale = Math.min(w, h) * 0.2, dist = 7;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const proj = P => { const s = scale * dist / (dist - dot(P, C.cam)); return [cx + dot(P, C.right) * s, cy - dot(P, C.up) * s]; };
  // ground ring and compass letters (they turn with the camera when following)
  p.strokeStyle = "#5a5f6e"; p.lineWidth = 1; p.beginPath();
  for (let i = 0; i <= 72; i++) { const a = i / 72 * 2 * Math.PI, P = proj(mvec(W, [1.6 * Math.sin(a), 1.6 * Math.cos(a), -1.15])); i ? p.lineTo(...P) : p.moveTo(...P); }
  p.stroke();
  const half = 0.65, camPos = C.cam.map(x => x * 7);
  const vis = {};
  for (const [n, , , lb] of FACES) { const nn = mvec(R, n), ctr = mvec(R, n.map(x => x * half)); vis[lb] = dot(nn, camPos.map((x, i) => x - ctr[i])) > 0; }
  const axes = [[[1, 0, 0], "#ff5c5c", "X"], [[0, 1, 0], "#5cd65c", "Y"], [[0, 0, 1], "#5c9dff", "Z"]];
  const drawAxis = (a, col, lb) => {
    const p0 = proj(mvec(R, a.map(x => x * half))), p1 = proj(mvec(R, a.map(x => x * 1.55))), tip = proj(mvec(R, a.map(x => x * 1.78)));
    p.strokeStyle = col; p.lineWidth = 3; p.beginPath(); p.moveTo(...p0); p.lineTo(...p1); p.stroke();
    p.fillStyle = col; p.font = "bold 12px -apple-system, sans-serif"; p.textAlign = "center"; p.textBaseline = "middle"; p.fillText(lb, ...tip);
  };
  for (const [a, col, lb] of axes) if (!vis["+" + lb]) drawAxis(a, col, lb);
  for (const [n, corners, col, lb] of FACES) {
    if (!vis[lb]) continue;
    const k = 0.45 + 0.55 * Math.max(0, dot(mvec(R, n), C.light));
    p.fillStyle = `rgb(${col.map(x => Math.round(x * k)).join(",")})`; p.strokeStyle = "#14161a"; p.lineWidth = 1.5;
    p.beginPath(); corners.forEach((cc, i) => { const P = proj(mvec(R, cc.map(x => x * half))); i ? p.lineTo(...P) : p.moveTo(...P); }); p.closePath(); p.fill(); p.stroke();
    const ctr = proj(mvec(R, n.map(x => x * half)));
    p.fillStyle = "#f0f0f0"; p.font = "bold 12px -apple-system, sans-serif"; p.textAlign = "center"; p.textBaseline = "middle"; p.fillText(lb, ...ctr);
  }
  for (const [a, col, lb] of axes) if (vis["+" + lb]) drawAxis(a, col, lb);
  for (const [lb, a] of [["N", 0], ["E", 90], ["S", 180], ["W", 270]]) {
    const P = proj(mvec(W, [1.85 * Math.sin(a * D2R), 1.85 * Math.cos(a * D2R), -1.15]));
    p.fillStyle = lb === "N" ? "#ffd166" : "#9aa0ad"; p.font = "bold 12px -apple-system, sans-serif"; p.fillText(lb, ...P);
  }
  const tilt = Math.acos(Math.max(-1, Math.min(1, Rtrue[2][2]))) * R2D;
  p.fillStyle = level ? "#ffd166" : "#c8ccd4"; p.font = "12px -apple-system, sans-serif"; p.textAlign = "right"; p.textBaseline = "alphabetic";
  p.fillText(level ? tilt.toFixed(1) + "° from vertical (leveled)" : "Z axis " + tilt.toFixed(1) + "° from vertical", w - 8, 16);
  if (cubeView.follow.size) { p.textAlign = "left"; p.fillStyle = "#ffe08a"; p.fillText("following " + [...cubeView.follow].join(" + "), 8, h - 8); }
}
function animateView(az, el) {
  const a0 = cubeView.az, e0 = cubeView.el, a1 = a0 + ((az - a0 + 540) % 360 - 180), t0 = performance.now();
  cubeView.anim = () => {
    let k = Math.min(1, (performance.now() - t0) / 450); k = k * k * (3 - 2 * k);
    cubeView.az = a0 + (a1 - a0) * k; cubeView.el = e0 + (el - e0) * k;
    if (k >= 1) cubeView.anim = null;
  };
}

// =====================================================================================
// Graphs (small, fast canvas charts)
// =====================================================================================
const CHARTS = [
  { title: "Height above the pad", unit: "len", cols: ["pos_u", "baro_u", "gps_u"], names: ["filter", "barometer", "GPS"], colors: ["#ff3b3b", "#ffd166", "#50a0ff"] },
  { title: "Velocity", unit: "spd", cols: ["vel_e", "vel_n", "vel_u"], names: ["East", "North", "Up"], colors: ["#ff5c5c", "#5cd65c", "#5c9dff"] },
  { title: "Acceleration (BNO086)", unit: "m/s²", cols: ["ax", "ay", "az"], names: ["x", "y", "z"], colors: ["#ff5c5c", "#5cd65c", "#5c9dff"] },
  { title: "Rotation rate", unit: "deg/s", cols: ["gx", "gy", "gz"], names: ["x", "y", "z"], colors: ["#ff5c5c", "#5cd65c", "#5c9dff"] },
  { title: "High-g acceleration (H3LIS331)", unit: "g", cols: ["hgx", "hgy", "hgz"], names: ["x", "y", "z"], colors: ["#ff5c5c", "#5cd65c", "#5c9dff"] },
  { title: "Signal strength (RSSI)", unit: "dBm", cols: ["rssi_dbm"], names: ["signal"], colors: ["#7bd88f"] },
];
let graphWin = 10, graphsPaused = false;
function buildCharts() {
  const box = $("charts"); box.innerHTML = "";
  CHARTS.forEach((ch, i) => {
    const d = document.createElement("div"); d.className = "card";
    d.innerHTML = `<h3>${ch.title}</h3><div class="legend">${ch.names.map((n, j) => `<span><i style="background:${ch.colors[j]}"></i>${n}</span>`).join("")}</div><canvas class="chart" id="chart${i}"></canvas>`;
    box.appendChild(d);
  });
}
function colValue(r, name) {
  if (!fresh(r, name === "gps_u" ? "gps_alt" : name)) return NaN;           // a repeat from the last full row, not a measurement
  if (name === "baro_u") return v(r, "p_mbar", 0) > 0 && S.baroRef !== null ? v(r, "alt_m") - S.baroRef : NaN;
  if (name === "gps_u") {
    if (!((v(r, "flags", 0) & F_GPS) && v(r, "gps_fix", 0) > 0)) return NaN;
    const L = S.lastFull || S.latest, home = v(L, "nav_alt") - v(L, "pos_u");
    return fin(home) ? v(r, "gps_alt") - home : NaN;
  }
  return v(r, name);
}
function drawChart(c, ch) {
  const [p, w, h] = fitCanvas(c);
  p.fillStyle = "#15171c"; p.fillRect(0, 0, w, h);
  const rows = S.rows; if (!rows.length) return;
  const tEnd = v(rows[rows.length - 1], "t_ms") / 1000, t0 = tEnd - graphWin;
  let lo = Infinity, hi = -Infinity;
  const scaleU = ch.unit === "len" && units === "ft" ? 1 / 0.3048 : ch.unit === "spd" && units === "ft" ? 1 / 0.3048 : 1;
  const series = ch.cols.map(name => {
    const pts = [];
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i], t = v(r, "t_ms") / 1000;
      if (t < t0) break;
      const y = colValue(r, name) * scaleU;
      if (fin(y)) { pts.push([t, y]); if (y < lo) lo = y; if (y > hi) hi = y; }
    }
    return pts;
  });
  if (!fin(lo)) { lo = -1; hi = 1; }
  if (hi - lo < 1e-6) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
  const L = 40, Rm = 6, T = 6, B = 18, pw = w - L - Rm, ph = h - T - B;
  const X = t => L + (t - t0) / graphWin * pw, Y = y => T + (hi - y) / (hi - lo) * ph;
  p.strokeStyle = "#262a32"; p.lineWidth = 1; p.fillStyle = "#7d8391"; p.font = "10.5px -apple-system, sans-serif";
  const step = niceStep((hi - lo) / 4);
  p.textAlign = "right"; p.textBaseline = "middle";
  for (let y = Math.ceil(lo / step) * step; y <= hi; y += step) { p.beginPath(); p.moveTo(L, Y(y)); p.lineTo(w - Rm, Y(y)); p.stroke(); p.fillText(fmtTick(y, step), L - 4, Y(y)); }
  p.textAlign = "center"; p.textBaseline = "alphabetic";
  const tstep = graphWin <= 10 ? 2 : graphWin <= 30 ? 5 : 10;
  for (let s = 0; s <= graphWin; s += tstep) {
    const x = X(tEnd - s); p.beginPath(); p.moveTo(x, T); p.lineTo(x, T + ph); p.stroke();
    p.textAlign = s ? (s === graphWin ? "left" : "center") : "right"; p.fillText(s ? "-" + s + " s" : "now", s === graphWin ? x - 6 : x, h - 4);
  }
  series.forEach((pts, j) => {
    p.strokeStyle = ch.colors[j]; p.fillStyle = ch.colors[j]; p.lineWidth = 1.6;
    if (ch.cols[j] === "gps_u") { pts.forEach(([t, y]) => { p.beginPath(); p.arc(X(t), Y(y), 2.2, 0, 7); p.fill(); }); return; }
    p.beginPath(); pts.forEach(([t, y], i) => i ? p.lineTo(X(t), Y(y)) : p.moveTo(X(t), Y(y))); p.stroke();
  });
  const unit = ch.unit === "len" ? units : ch.unit === "spd" ? (units === "ft" ? "ft/s" : "m/s") : ch.unit;
  p.fillStyle = "#7d8391"; p.textAlign = "left"; p.fillText(unit, 2, 10);
}
function niceStep(x) { const e = Math.pow(10, Math.floor(Math.log10(x || 1))), f = x / e; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * e; }
function fmtTick(y, step) { return step >= 1 ? y.toFixed(0) : y.toFixed(Math.min(3, Math.ceil(-Math.log10(step)))); }
