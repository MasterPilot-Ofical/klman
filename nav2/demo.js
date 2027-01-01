"use strict";
// =====================================================================================
// Demo flight: a made-up flight, to try the viewer without the ground station
// =====================================================================================
const demo = { on: false, timer: 0, t0: 0, cycle: 0 };
function startDemo() {
  if (drec.on) { toast("Stop the drive recording first"); return; }
  btDisconnect(); stopReplay();
  demo.on = true; demo.t0 = performance.now(); demo.cycle = 0; demo.st = null; drm.reset(true);
  setFields(FIELDS_RADIO310); S.headerSeen = true; clearData("demo");
  mapView.clear();
  setConn("on", "DEMO flight (made-up data)");
  logMsg("--- demo flight: made-up data, 20 rows a second, repeating ---");
  demo.timer = setInterval(demoStep, 50);
  $("btnDemo").classList.add("on");
}
function stopDemo() {
  if (!demo.on) return;
  demo.on = false; clearInterval(demo.timer);
  $("btnDemo").classList.remove("on");
  setConn("off", "Not connected (tap to connect)");
}
// The made-up rocket: its orientation at time T (board +Y along the rocket, spinning slowly,
// tipping over near the top and swinging under the parachute), and its acceleration (E, N, U)
const DEMO = { cyc: 75, pad: 8, burn: 1.6, acc: 45, lat0: 40.0005, lon0: -105.2685, alt0: 1600 };
function demoAttitude(T) {
  const t = T % DEMO.cyc - DEMO.pad, ta = DEMO.ta || 9, tl = DEMO.tl || 60;
  const swing = Math.max(0, Math.min(1, (tl - t) / 8));                // the swinging dies down as it lands
  const tilt = t <= 0 ? 2 : t < ta ? 2 + 25 * (t / ta) ** 3 : Math.max(0, 27 - (t - ta) * 2) + 8 * swing * Math.sin((t - ta) * 1.3);
  const spin = t > 0 ? Math.min(t, tl) * 40 - (t > tl - 8 ? 20 * (Math.min(t, tl) - (tl - 8)) ** 2 / 8 : 0) : 0;
  return mmul(mmul(rotZ(-(20 + spin) * D2R), rotX((90 - tilt) * D2R)), rotY((t > 0 ? 4 * Math.sin(t * 0.7) : 0) * D2R));
}
function demoAccel(t, st, g) {          // t: time since launch; st: {v:[e,n,u], u}
  const D = DEMO;
  if (t <= 0 || st.landed) return [0, 0, 0];
  if (t < D.burn) return [-1 / D.burn, 3 / D.burn, D.acc];              // motor burning (and weathercocking a little)
  if (st.v[2] > 0 && !st.chute) return [0, 0, -g];                      // coasting up: free fall
  st.chute = true;                                                      // parachute: 6 m/s down, drifting east
  return [(4 - st.v[0]) / 2, (0 - st.v[1]) / 2, (-6 - st.v[2]) / 1.5];
}
function demoStep() {
  const D = DEMO, T = (performance.now() - demo.t0) / 1000;
  const g = DRF.normalGravity(D.lat0, D.alt0);
  D.ta = D.burn + D.acc * D.burn / g;
  D.tl = D.ta + (0.5 * D.acc * D.burn ** 2 + (D.acc * D.burn) ** 2 / (2 * g)) / 6 + 1.5;   // about when it lands
  const cycle = Math.floor(T / D.cyc);
  if (!demo.st || demo.cycle !== cycle) {                               // (re)start on the pad
    if (demo.st) { S.track = []; S.dr = []; S.drGps = []; S.maxU = -Infinity; drm.reset(false); }
    demo.cycle = cycle; demo.st = { p: [0, 0, 0], v: [0, 0, 0], T: cycle * D.cyc, chute: false, landed: false };
  }
  const st = demo.st;
  for (; st.T < T; st.T += 0.001) {                                     // move it along in 1 ms steps
    const a = demoAccel(st.T % D.cyc - D.pad, st, g);
    for (let i = 0; i < 3; i++) { st.p[i] += st.v[i] * 0.001 + 0.5 * a[i] * 1e-6; st.v[i] += a[i] * 0.001; }
    if (st.chute && st.p[2] <= 0) { st.p[2] = 0; st.v = [0, 0, 0]; st.landed = true; }
  }
  const t = T % D.cyc - D.pad, flight = t > 0 && !st.landed;
  const [de, dn, u] = st.p, [ve, vn, vu] = st.v;
  // what the sensors feel: accelerometer = acceleration + gravity, in the board's axes; gyro = how
  // fast the orientation turns (from the orientation a moment before and after)
  const R = demoAttitude(T), aW = demoAccel(t, Object.assign({}, st), g);
  const fB = mT(R).map(row => row[0] * aW[0] + row[1] * aW[1] + row[2] * (aW[2] + g));
  const h = 0.005, dR = mmul(mT(demoAttitude(T - h)), demoAttitude(T + h));
  const wB = [dR[2][1] - dR[1][2], dR[0][2] - dR[2][0], dR[1][0] - dR[0][1]].map(x => x / (4 * h) * R2D);
  const noise = () => (Math.random() - 0.5) * 0.08;
  const tr = R[0][0] + R[1][1] + R[2][2], w = Math.sqrt(Math.max(1e-9, 1 + tr)) / 2;
  const q = [w, (R[2][1] - R[1][2]) / (4 * w), (R[0][2] - R[2][0]) / (4 * w), (R[1][0] - R[0][1]) / (4 * w)];
  const k = 111320, lat = D.lat0 + dn / k, lon = D.lon0 + de / (k * Math.cos(D.lat0 * D2R));
  const rssi = -48 - Math.min(40, Math.hypot(u, dn, de) / 12) + Math.sin(T) * 2;
  const row = {
    t_ms: T * 1000, flags: 7 | 32 | 16, ax: fB[0] + noise(), ay: fB[1] + noise(), az: fB[2] + noise(),
    gx: wB[0] + noise(), gy: wB[1] + noise(), gz: wB[2] + noise(), qw: q[0], qx: q[1], qy: q[2], qz: q[3],
    hgx: fB[0] / 9.80665, hgy: fB[1] / 9.80665, hgz: fB[2] / 9.80665, p_mbar: 840 - u * 0.1, temp_c: 18, alt_m: D.alt0 + u + Math.sin(T * 3) * 0.3,
    gps_fix: 1, gps_sats: 11, gps_lat: lat, gps_lon: lon, gps_alt: D.alt0 + u, gps_hdop: 0.9, gps_speed: Math.hypot(ve, vn), gps_course: (Math.atan2(ve, vn) * R2D + 360) % 360,
    nav_flags: NAV.RUNNING | NAV.HOME | NAV.HEADING | NAV.HEAD_BNO | (flight ? NAV.FLIGHT : NAV.STILL), pos_e: de, pos_n: dn, pos_u: u,
    vel_e: ve, vel_n: vn, vel_u: vu, nav_lat: lat, nav_lon: lon, nav_alt: D.alt0 + u, sig_h: 1.2, sig_v: 0.8, decl_deg: 7.9,
    mag_agree_deg: 2.1, mag_acc: 3, cal_flags: CAL.HG_OK | CAL.GMAG_FOUND | CAL.GMAG_OK, hz_acc: 100, hz_gyr: 100, hz_ori: 100, hz_mag: 25,
    hz_hg: 100, hz_baro: 50, hz_gps: 5, hz_gmag: 10, log_state: 1, log_kb: T * 20, rate_hz: 20, gps_lag_ms: 120, yaw_sig: 1.5,
    dr_e: NaN, dr_n: NaN, dr_u: NaN, rssi_dbm: Math.round(rssi), snr_db: 9.5, link_mode: 0,
  };
  const gam = 0.6, bq = DRF.qmul([Math.cos(-gam / 2), 0, 0, Math.sin(-gam / 2)], q);   // the BNO's own frame: turned by gam
  Object.assign(row, { bq_w: bq[0], bq_x: bq[1], bq_y: bq[2], bq_z: bq[3], mag_az: (gam * R2D + 7.9 + 360) % 360 + noise() * 20, mag_ut: 52 + noise() * 5 });
  // as over the radio: a full row every 250 ms; the fast rows between them repeat its slow columns
  if (!S.latest || (demo.n = (demo.n || 0) + 1) % 5 === 0) { demo.full = row; demo.n = 0; }
  else { row.flags &= ~F_GPS; row.link_mode = 1; for (const k in row) if (!FRESH_COLS[1].has(k)) row[k] = demo.full[k]; }
  onRow(S.fields.map(n => row[n] === undefined ? NaN : row[n]), null);
}
