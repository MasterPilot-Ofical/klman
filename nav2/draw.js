"use strict";
// ---------------------------------------------------------------- drawing
const V3 = { add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
             mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k], dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
             cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]] };
function makeCamera(pos, yaw, pitch, roll, f, cx, cy) {   // yaw: compass (clockwise from north); pitch: + up
  const F = [Math.cos(pitch) * Math.sin(yaw), Math.cos(pitch) * Math.cos(yaw), Math.sin(pitch)];
  const R0 = [Math.cos(yaw), -Math.sin(yaw), 0], U0 = V3.cross(R0, F);
  const Rt = V3.add(V3.mul(R0, Math.cos(roll)), V3.mul(U0, Math.sin(roll))), U = V3.sub(V3.mul(U0, Math.cos(roll)), V3.mul(R0, Math.sin(roll)));
  return {
    pos, F, Rt, U, f, cx, cy, near: 0.6,
    depth(p) { return V3.dot(V3.sub(p, pos), F); },
    proj(p) { const d = V3.sub(p, pos), z = V3.dot(d, F); return [cx + f * V3.dot(d, Rt) / z, cy - f * V3.dot(d, U) / z, z]; },
  };
}
// a quad on the ground (world points), cut at the near plane, as screen points (or null)
function projPoly(cm, pts) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length], za = cm.depth(a), zb = cm.depth(b);
    if (za >= cm.near) out.push(cm.proj(a));
    if ((za >= cm.near) !== (zb >= cm.near)) { const t = (cm.near - za) / (zb - za); out.push(cm.proj(V3.add(a, V3.mul(V3.sub(b, a), t)))); }
  }
  return out.length >= 3 ? out : null;
}
function fillPoly(p, P, style) { p.beginPath(); P.forEach((q, i) => i ? p.lineTo(q[0], q[1]) : p.moveTo(q[0], q[1])); p.closePath(); p.fillStyle = style; p.fill(); }

// the route ahead as a list of [e, n] (m from the car), from the car's place on it, every few metres
function routeAhead(p, maxD) {
  const r = navi.route; if (!r) return null;
  const f = localFrame(p.lat, p.lon), out = [];
  let s = navi.along, i = navi.idx;
  const endS = Math.min(r.dist, navi.along + maxD);
  while (s <= endS) {
    while (i < r.pts.length - 2 && r.cum[i + 1] < s) i++;
    const t = Math.max(0, Math.min(1, (s - r.cum[i]) / Math.max(1e-6, r.cum[i + 1] - r.cum[i])));
    const a = f.en(...r.pts[i]), b = f.en(...r.pts[i + 1]);
    out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), s - navi.along]);
    const d = s - navi.along;
    s += d < 60 ? 2 : d < 200 ? 4 : 8;
  }
  if (out.length && endS === r.dist) { const e = f.en(...r.pts[r.pts.length - 1]); out.push([e[0], e[1], r.dist - navi.along]); }
  return out;
}
// the path the car is on right now (its speed and turn rate), for the next few seconds
function predictedPath(p) {
  const out = []; let e = 0, n = 0, h = p.h;
  const L = Math.max(12, Math.min(70, p.speed * 3.5)), k = p.speed > 1 ? p.yawRate / p.speed : 0;   // curvature, 1/m
  for (let s = 0; s <= L; s += 2) { out.push([e, n, s]); e += 2 * Math.sin(h); n += 2 * Math.cos(h); h += 2 * k; }
  return out;
}
// a ribbon along a centre line: sides +-w/2, with the car's lane offset fading in
function ribbon(line, w, shift) {
  const L = [], Rr = [];
  for (let i = 0; i < line.length; i++) {
    const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)];
    let dx = b[0] - a[0], dy = b[1] - a[1]; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
    const nx = dy, ny = -dx;                               // to the right
    const o = shift ? shift(line[i][2]) : 0;
    L.push([line[i][0] + nx * (o - w / 2), line[i][1] + ny * (o - w / 2), 0, line[i][2], line[i][3]]);
    Rr.push([line[i][0] + nx * (o + w / 2), line[i][1] + ny * (o + w / 2), 0, line[i][2], line[i][3]]);
  }
  return [L, Rr];
}
function drawRibbon(p, cm, L, Rr, maxD, rgb, alpha0, zUp) {
  for (let i = 0; i + 1 < L.length; i++) {
    const z = q => [q[0], q[1], zUp];
    const P = projPoly(cm, [z(L[i]), z(Rr[i]), z(Rr[i + 1]), z(L[i + 1])]);
    if (!P) continue;
    const a = alpha0 * Math.pow(Math.max(0, 1 - L[i][3] / maxD), 0.8) * (L[i][4] === undefined ? 1 : L[i][4]);   // (the last: how sure)
    if (a < 0.01) continue;
    fillPoly(p, P, `rgba(${rgb},${a.toFixed(3)})`);
  }
}
function drawLine3(p, cm, pts, style, width, zUp) {
  p.strokeStyle = style; p.lineWidth = width; p.lineCap = "round"; p.lineJoin = "round";
  p.beginPath(); let down = false;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = [pts[i][0], pts[i][1], zUp], b = [pts[i + 1][0], pts[i + 1][1], zUp], za = cm.depth(a), zb = cm.depth(b);
    if (za < cm.near && zb < cm.near) { down = false; continue; }
    let A = a, B = b;
    if (za < cm.near) A = V3.add(a, V3.mul(V3.sub(b, a), (cm.near - za) / (zb - za)));
    if (zb < cm.near) B = V3.add(a, V3.mul(V3.sub(b, a), (cm.near - za) / (zb - za)));
    const pa = cm.proj(A), pb = cm.proj(B);
    if (!down) p.moveTo(pa[0], pa[1]);
    p.lineTo(pb[0], pb[1]); down = zb >= cm.near;
  }
  p.stroke();
}
function drawCar(p, cm, h) {               // a simple white car, seen from behind and above (the drawn view)
  const s = Math.sin(h), c = Math.cos(h), kx = car.width / 1.86, ky = car.length / 4.7;   // (drawn 1.86 x 4.7 m, stretched to this car)
  const W = (x0, y0, z) => { const x = x0 * kx, y = y0 * ky; return [x * c + y * s, -x * s + y * c, z]; };   // car axes (x right, y forward) -> East/North
  // a box whose top is smaller than its bottom (yb/yt: back and front; xt: how much narrower on top)
  const box = (x0, x1, y0, y1, z0, z1, yt0, yt1, xt, cols) => {
    const B = [W(x0, y0, z0), W(x1, y0, z0), W(x1, y1, z0), W(x0, y1, z0)];
    const T = [W(x0 + xt, yt0, z1), W(x1 - xt, yt0, z1), W(x1 - xt, yt1, z1), W(x0 + xt, yt1, z1)];
    return [[T, cols.top], [[B[0], B[1], T[1], T[0]], cols.back], [[B[1], B[2], T[2], T[1]], cols.side], [[B[2], B[3], T[3], T[2]], cols.front], [[B[3], B[0], T[0], T[3]], cols.side]];
  };
  const shadow = [];
  for (let k = 0; k < 24; k++) { const a = k / 24 * 2 * Math.PI; shadow.push(W(1.2 * Math.cos(a), 2.6 * Math.sin(a), 0.01)); }
  const sp = projPoly(cm, shadow); if (sp) fillPoly(p, sp, "rgba(0,0,0,0.5)");
  const body = { top: "#eef1f5", back: "#cfd4dc", side: "#b9bfc9", front: "#dde1e7" }, glass = { top: "#e9ecf1", back: "#2b3342", side: "#3a4353", front: "#2b3342" };
  const faces = box(-0.93, 0.93, -2.35, 2.35, 0.22, 0.78, -2.2, 2.2, 0.04, body).concat(box(-0.86, 0.86, -1.35, 1.05, 0.78, 1.36, -0.85, 0.2, 0.14, glass));
  const ctr = P => cm.depth(P.reduce((m, q) => V3.add(m, q), [0, 0, 0]).map(x => x / P.length));
  faces.sort((A, B) => ctr(B[0]) - ctr(A[0]));
  for (const [P, col] of faces) { const Q = projPoly(cm, P); if (Q) { fillPoly(p, Q, col); p.strokeStyle = "rgba(0,0,0,0.22)"; p.lineWidth = 1; p.stroke(); } }
  for (const x of [-1, 1]) {               // tail lights
    const Q = projPoly(cm, [W(x * 0.9, -2.36, 0.56), W(x * 0.45, -2.36, 0.56), W(x * 0.45, -2.36, 0.66), W(x * 0.9, -2.36, 0.66)]);
    if (Q && cm.depth(W(0, -2.36, 0.6)) < cm.depth(W(0, 0, 0.6))) fillPoly(p, Q, "#ff3b3b");
  }
}

let driveMsg = "", camAng = { yaw: 0, sc: 1 };
function drawDrive(c) {
  const [p, W, H] = fitCanvas(c), pz = pose.now(), vid = $("camVideo");
  p.clearRect(0, 0, W, H);
  const camMode = cal.view === "camera" && cam.on && vid.videoWidth > 0;
  vid.style.display = camMode ? "" : "none";
  let cm;
  const yaw = pz && fin(pz.h) ? pz.h : 0;
  if (camMode) {
    const vw = vid.videoWidth, vh = vid.videoHeight, fill = Math.max(W / vw, H / vh), fit = Math.min(W / vw, H / vh), sc = fill / fit > 1.9 ? fit : fill;     // (an upright picture on a wide screen: show all of it)
    vid.style.objectFit = sc === fit && fit !== fill ? "contain" : "cover";
    const f = (Math.max(vw, vh) / 2) / Math.tan(cal.fov / 2 * D2R) * sc;
    const tilt = cam.tiltNow(), k = lane.camera();
    camAng = { yaw: cal.yaw * D2R, sc };
    if (k) {                               // as learned from the road itself; the tilt sensor adds the bumps when there are no lines to go by
      const bump = tilt && cam.slow ? Math.max(-0.05, Math.min(0.05, cam.pitch - cam.slow.p2)) : 0; lane.dp = (lane.dp || 0) + 0.3 * ((k.on ? k.x[4] : 0) - (lane.dp || 0));
      camAng.yaw = k.yaw; cm = makeCamera([0, 0, k.height], yaw + k.yaw, k.pitch - lane.dp + bump * (1 - lane.use), (tilt && cam.slow ? cam.slow.r : 0) + cal.roll * D2R, f, W / 2, H / 2);
    } else cm = makeCamera([0, 0, cal.height], yaw + cal.yaw * D2R, (tilt ? cam.pitch : 0) + cal.pitch * D2R, (tilt ? cam.roll : 0) + cal.roll * D2R, f, W / 2, H / 2);
  } else {
    // the drawn view: behind and above the car, like a Tesla's screen
    const back = 12, up = 5.2, f = (Math.max(W, H * 1.3) / 2) / Math.tan(34 * D2R);
    cm = makeCamera([-back * Math.sin(yaw), -back * Math.cos(yaw), up], yaw, -17 * D2R, 0, f, W / 2, H * 0.5);
    const hz = cm.proj([Math.sin(yaw) * 5000, Math.cos(yaw) * 5000, 0])[1];
    const sky = p.createLinearGradient(0, 0, 0, Math.max(1, hz)); sky.addColorStop(0, "#0b0d12"); sky.addColorStop(1, "#262b36");
    p.fillStyle = sky; p.fillRect(0, 0, W, Math.max(0, hz));
    const gr = p.createLinearGradient(0, hz, 0, H); gr.addColorStop(0, "#2a2f3a"); gr.addColorStop(1, "#15181e");
    p.fillStyle = gr; p.fillRect(0, hz, W, H - hz);
    if (pz) {                              // a grid fixed to the ground, so it slides past as the car moves
      if (!driveUi.anchor || distanceBearing(driveUi.anchor[0], driveUi.anchor[1], pz.lat, pz.lon)[0] > 5000) driveUi.anchor = [pz.lat, pz.lon];
      const G = 12, R = 96, c0 = localFrame(driveUi.anchor[0], driveUi.anchor[1]).en(pz.lat, pz.lon);
      const e0 = Math.floor(c0[0] / G) * G - c0[0], n0 = Math.floor(c0[1] / G) * G - c0[1];   // the nearest grid line, m from the car
      for (let k = -R; k <= R; k += G) {
        drawLine3(p, cm, Array.from({ length: 17 }, (_, j) => [e0 + k, n0 - R + j * R / 8]), "rgba(170,180,200,0.13)", 1, 0);
        drawLine3(p, cm, Array.from({ length: 17 }, (_, j) => [e0 - R + j * R / 8, n0 + k]), "rgba(170,180,200,0.13)", 1, 0);
      }
    }
  }
  driveMsg = "";
  if (!pz) driveMsg = pose.phone.err && pose.want === "phone" ? "No position: " + pose.phone.err : "Waiting for a position: connect the flight computer, or allow the phone's location";
  else if (!fin(pz.h)) driveMsg = "Drive a few metres so the app can tell which way the car points";
  if (pz && fin(pz.h)) {
    const maxD = camMode ? 320 : 260, route = routeAhead(pz, maxD), start = navi.offSide, side = cal.lane ? navi.lane : 0;
    // keep the path in the car's lane: where the camera sees it, else from where the car is, staying at its place on the road
    let line = lane.path(pz, route, d => side + (start - side) * Math.max(0, 1 - d / 35)); const along = route ? navi.along : lane.gone(pz);
    const zRoad = camMode ? 0 : 0.02;
    if (line && line.length > 1) {
      if (camMode) line = line.flatMap((q, i) => { const b = line[i + 1]; return b && q[2] < 14 ? [0, 0.25, 0.5, 0.75].map(t => q.map((x, k) => x + t * (b[k] - x))) : [q]; });     // (finer close by, where a step is big in the picture)
      if (camMode) for (const q of line) q[3] *= Math.max(0, Math.min(1, (q[2] - 3) / 4));      // (not over the dashboard)
      const [L, Rr] = ribbon(line, 2.6, null);
      drawRibbon(p, cm, L, Rr, maxD, "62,126,255", camMode ? 0.42 : 0.7, zRoad);
      const [Li, Ri] = ribbon(line, 0.9, null);
      drawRibbon(p, cm, Li, Ri, maxD * 0.8, "150,190,255", camMode ? 0.35 : 0.5, zRoad + 0.005);
      // chevrons fixed to the road every 10 m, pointing the way to go
      p.lineWidth = 2;
      for (let i = 1; i + 1 < line.length; i++) {
        const sAbs = along + line[i][2];
        if (Math.floor(sAbs / 10) === Math.floor((along + line[i - 1][2]) / 10) || line[i][2] > maxD * 0.7) continue;
        const a = line[i - 1], b = line[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1, ux = dx / l, uy = dy / l;
        const cx0 = line[i][0], cy0 = line[i][1];
        const tip = [cx0 + ux * 0.8, cy0 + uy * 0.8], l1 = [cx0 - ux * 0.5 - uy * 0.8, cy0 - uy * 0.5 + ux * 0.8], r1 = [cx0 - ux * 0.5 + uy * 0.8, cy0 - uy * 0.5 - ux * 0.8];
        const al = 0.7 * Math.max(0, 1 - line[i][2] / (maxD * 0.7)) * (line[i][3] === undefined ? 1 : line[i][3]);
        drawLine3(p, cm, [l1, tip, r1], `rgba(255,255,255,${al.toFixed(2)})`, 2.2, zRoad + 0.01);
      }
      // the destination: a post with a flag
      if (navi.route && navi.route.dist - navi.along < maxD) {
        const e = line[line.length - 1], top = [e[0], e[1], 4], bot = [e[0], e[1], 0];
        if (cm.depth(bot) > cm.near) { const a = cm.proj(bot), b = cm.proj(top); p.strokeStyle = "#fff"; p.lineWidth = 2; p.beginPath(); p.moveTo(a[0], a[1]); p.lineTo(b[0], b[1]); p.stroke(); p.fillStyle = "#ff4d4d"; p.beginPath(); p.moveTo(b[0], b[1]); p.lineTo(b[0] + (a[1] - b[1]) * 0.45, b[1] + (a[1] - b[1]) * 0.12); p.lineTo(b[0], b[1] + (a[1] - b[1]) * 0.25); p.fill(); }
      }
    }
    // where the car is heading right now (its speed and turn rate): two thin lines, a car's width apart
    if (camMode) lane.debug(p, cm, W, H, camAng.sc, pz);
    if (pz.speed > 1.5 || !line) {
      const pp = predictedPath(pz), [pl, pr] = ribbon(pp, car.width, null);
      const st = camMode ? "rgba(255,255,255,0.35)" : "rgba(255,255,255,0.55)";
      drawLine3(p, cm, pl, st, 2, zRoad + 0.02); drawLine3(p, cm, pr, st, 2, zRoad + 0.02);
    }
    if (!camMode) drawCar(p, cm, yaw);
    if (camMode && driveUi.adjust) {       // setup aids: the horizon, and marks 10, 20 and 40 m ahead on the ground
      const hz1 = cm.proj([Math.sin(yaw + camAng.yaw - 0.6) * 1e4, Math.cos(yaw + camAng.yaw - 0.6) * 1e4, 0]);
      const hz2 = cm.proj([Math.sin(yaw + camAng.yaw + 0.6) * 1e4, Math.cos(yaw + camAng.yaw + 0.6) * 1e4, 0]);
      p.strokeStyle = "rgba(255,209,102,0.9)"; p.lineWidth = 1.5; p.setLineDash([8, 6]); p.beginPath(); p.moveTo(hz1[0], hz1[1]); p.lineTo(hz2[0], hz2[1]); p.stroke(); p.setLineDash([]);
      const fw = [Math.sin(yaw), Math.cos(yaw)], rt = [Math.cos(yaw), -Math.sin(yaw)];
      p.fillStyle = "rgba(255,209,102,0.95)"; p.font = "12px -apple-system, sans-serif";
      for (const d of [10, 20, 40]) {
        const a = [fw[0] * d - rt[0] * 1.8, fw[1] * d - rt[1] * 1.8], b = [fw[0] * d + rt[0] * 1.8, fw[1] * d + rt[1] * 1.8];
        drawLine3(p, cm, [a, b], "rgba(255,209,102,0.9)", 2, 0);
        if (cm.depth([b[0], b[1], 0]) > cm.near) { const q = cm.proj([b[0], b[1], 0]); p.fillText((units === "ft" ? Math.round(d / 0.3048) + " ft" : d + " m"), q[0] + 6, q[1] + 4); }
      }
    }
  }
}
