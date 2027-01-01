"use strict";
// =====================================================================================
// Small helpers
// =====================================================================================
const $ = id => document.getElementById(id);
const fin = Number.isFinite;
const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const store = {
  get(k, d) { try { const v = localStorage.getItem("rt_" + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem("rt_" + k, JSON.stringify(v)); } catch (e) {} },
};
let units = store.get("units", "m");
const fix_ = (x, dec) => x.toFixed(dec).replace(/^-(0(\.0+)?)$/, "$1");   // no "-0"
function len(m, dec = 0) {               // metres -> "123 m" / "404 ft" (number, unit)
  if (!fin(m)) return ["--", ""];
  return units === "ft" ? [fix_(m / 0.3048, dec), "ft"] : [fix_(m, dec), "m"];
}
function spd(ms) { if (!fin(ms)) return ["--", ""]; return units === "ft" ? [fix_(ms / 0.3048, 0), "ft/s"] : [fix_(ms, 1), "m/s"]; }
function setStat(id, pair) { $(id).innerHTML = pair[0] + (pair[1] ? "<small>" + pair[1] + "</small>" : ""); }
function fmtDist(m) { const a = len(m); return fin(m) ? Number(a[0]).toLocaleString() + " " + a[1] : "--"; }
let toastTimer = 0;
function toast(msg, ms = 2600) { const t = $("toast"); t.textContent = msg; t.style.display = "block"; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.style.display = "none", ms); }
function ask(title, text, yes = "OK") {   // a yes/no question in a sheet at the bottom
  return new Promise(res => {
    $("askTitle").textContent = title; $("askText").textContent = text; $("askYes").textContent = yes;
    $("askModal").classList.add("show");
    const done = ans => { $("askModal").classList.remove("show"); $("askYes").onclick = $("askNo").onclick = null; res(ans); };
    $("askYes").onclick = () => done(true); $("askNo").onclick = () => done(false);
  });
}
function logMsg(text) {
  const el = $("log");
  const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 20;
  el.textContent += text + "\n";
  if (el.textContent.length > 60000) el.textContent = el.textContent.slice(-45000);
  if (atEnd) el.scrollTop = el.scrollHeight;
}
function distanceBearing(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * D2R, p2 = lat2 * D2R, dl = (lon2 - lon1) * D2R;
  const a = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  const d = 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(a)));
  const b = Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) * R2D;
  return [d, (b + 360) % 360];
}
function movePoint(lat, lon, dist, bearing) {
  const R = 6371008.8, p1 = lat * D2R, l1 = lon * D2R, t = bearing * D2R, d = dist / R;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(t));
  const l2 = l1 + Math.atan2(Math.sin(t) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [p2 * R2D, ((l2 * R2D) + 540) % 360 - 180];
}
// metres East/North from home <-> latitude/longitude (the earth's real curvature at home: the old
// flat 111,320 m per degree was off by ~0.3%, a few metres over a few km)
const WGS_A = 6378137, WGS_E2 = 0.00669437999014;
function radii(latDeg) { const s = Math.sin(latDeg * D2R) ** 2; return [WGS_A * (1 - WGS_E2) / Math.pow(1 - WGS_E2 * s, 1.5), WGS_A / Math.sqrt(1 - WGS_E2 * s)]; }
// East/North/Up from home (the flight computer's frame: flat, touching the earth at home) <->
// latitude/longitude, done exactly as the flight computer does it (through earth-centred x, y, z).
// (The simple "metres per degree at home" way is off by ~30 m at 20 km from home: the red line,
// the purple line and the Drive view were that far off on long drives.)
function geoToEcef(lat, lon, h) {
  const sl = Math.sin(lat * D2R), cl = Math.cos(lat * D2R), N = WGS_A / Math.sqrt(1 - WGS_E2 * sl * sl);
  return [(N + h) * cl * Math.cos(lon * D2R), (N + h) * cl * Math.sin(lon * D2R), (N * (1 - WGS_E2) + h) * sl];
}
function ecefToGeo(x, y, z) {
  const lon = Math.atan2(y, x), p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - WGS_E2)), h = 0;
  for (let k = 0; k < 4; k++) { const N = WGS_A / Math.sqrt(1 - WGS_E2 * Math.sin(lat) ** 2); h = p / Math.cos(lat) - N; lat = Math.atan2(z, p * (1 - WGS_E2 * N / (N + h))); }
  return [lat * R2D, lon * R2D, h];
}
function enToLL(home, e, n, u = 0) {
  const sl = Math.sin(home[0] * D2R), cl = Math.cos(home[0] * D2R), so = Math.sin(home[1] * D2R), co = Math.cos(home[1] * D2R);
  const h0 = fin(home[2]) ? home[2] : 0, c = geoToEcef(home[0], home[1], h0);
  const g = ecefToGeo(c[0] - so * e - sl * co * n + cl * co * u, c[1] + co * e - sl * so * n + cl * so * u, c[2] + cl * n + sl * u);
  return [g[0], g[1]];
}
function homeFrom(lat, lon, alt, pe, pn, pu) {   // where home is, from a position and its East/North/Up from home
  const [M, Nr] = radii(lat), u = fin(pu) ? pu : 0;
  let h = [lat - pn / M * R2D, lon - pe / (Nr * Math.cos(lat * D2R)) * R2D, fin(alt) ? alt - u : 0];
  for (let k = 0; k < 3; k++) { const q = enToLL(h, pe, pn, u); h = [h[0] + lat - q[0], h[1] + lon - q[1], h[2]]; }
  return h;
}
function bendDr(jv, t, win) {   // move the purple line's last 'win' seconds by up to jv (m East/North), most at the end
  const [M, Nr] = radii(S.homeLL[0]), dLat = jv[1] / M * R2D, dLon = jv[0] / (Nr * Math.cos(S.homeLL[0] * D2R)) * R2D;
  for (let i = S.dr.length - 1; i >= 0; i--) {
    const pt = S.dr[i]; if (!pt || !(t - pt[2] < win)) break;
    const w = 1 - (t - pt[2]) / win; pt[0] += w * dLat; pt[1] += w * dLon;
  }
}
function llToEN(home, lat, lon) {
  const h0 = fin(home[2]) ? home[2] : 0, a = geoToEcef(home[0], home[1], h0), b = geoToEcef(lat, lon, h0);
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const sl = Math.sin(home[0] * D2R), cl = Math.cos(home[0] * D2R), so = Math.sin(home[1] * D2R), co = Math.cos(home[1] * D2R);
  return [-so * dx + co * dy, -sl * co * dx - sl * so * dy + cl * dz];
}
const COMPASS16 = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];

// ---- rotations (quaternions w,x,y,z: board -> East/North/Up) ----
function quatMatrix(w, x, y, z) {
  const n = Math.hypot(w, x, y, z) || 1; w /= n; x /= n; y /= n; z /= n;
  return [[1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
          [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
          [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]];
}
function quatMul(a, b) {
  const [aw, ax, ay, az] = a, [bw, bx, by, bz] = b;
  return [aw * bw - ax * bx - ay * by - az * bz, aw * bx + ax * bw + ay * bz - az * by,
          aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw];
}
const mmul = (A, B) => A.map(r => [0, 1, 2].map(j => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
const mvec = (A, v) => [A[0][0] * v[0] + A[0][1] * v[1] + A[0][2] * v[2], A[1][0] * v[0] + A[1][1] * v[1] + A[1][2] * v[2], A[2][0] * v[0] + A[2][1] * v[1] + A[2][2] * v[2]];
const mT = A => [[A[0][0], A[1][0], A[2][0]], [A[0][1], A[1][1], A[2][1]], [A[0][2], A[1][2], A[2][2]]];
const rotX = a => [[1, 0, 0], [0, Math.cos(a), -Math.sin(a)], [0, Math.sin(a), Math.cos(a)]];
const rotY = a => [[Math.cos(a), 0, Math.sin(a)], [0, 1, 0], [-Math.sin(a), 0, Math.cos(a)]];
const rotZ = a => [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
// The board as a vehicle (+Y forward, +Z up): R = rotZ(yaw) rotX(pitch) rotY(roll). Heading = -yaw.
function yawPitchRoll(R) {
  const f = [R[0][1], R[1][1], R[2][1]];
  const pitch = Math.asin(Math.max(-1, Math.min(1, f[2])));
  if (Math.hypot(f[0], f[1]) < 1e-6) return [Math.atan2(R[1][0], R[0][0]), pitch, 0];
  const yaw = Math.atan2(-f[0], f[1]);
  const rest = mmul(mT(mmul(rotZ(yaw), rotX(pitch))), R);
  return [yaw, pitch, Math.atan2(rest[0][2], rest[0][0])];
}
// "Set level": the turn (in the board's axes) that makes its tilt right now count as straight up
function levelCorrection(q) {
  const R = quatMatrix(...q);
  const up = [R[2][0], R[2][1], R[2][2]];                // straight up, in the board's axes
  let ax = [-up[1], up[0], 0];                           // z x up
  const s = Math.hypot(ax[0], ax[1]), angle = Math.atan2(s, up[2]);
  ax = s < 1e-9 ? [1, 0, 0] : [ax[0] / s, ax[1] / s, 0];
  const h = Math.sin(angle / 2);
  return [[Math.cos(angle / 2), ax[0] * h, ax[1] * h, 0], angle * R2D];
}
