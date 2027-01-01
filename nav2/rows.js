"use strict";
// =====================================================================================
// The data: lines -> rows
// =====================================================================================
const S = {
  fields: FIELDS_RADIO.slice(), col: {}, headerSeen: false, rows: [], latest: null,
  track: [], gps: [], dr: [], drGps: [], lastTrackT: -1, homeLL: null, maxU: -Infinity, rowCount: 0, rate: 0,
  lastRowWall: 0, alt0: null, baroRef: null, lastFull: null, ver: { fw: "", via: "", text: "not known yet" }, rxAt: 0, source: "live",
};
// start afresh: another source of data (live, replay, demo), so nothing of the last one is left in the lines or the graphs
function clearData(source) {
  S.source = source; S.rows = []; S.latest = S.lastFull = null; S.track = []; S.gps = []; S.dr = []; S.drGps = []; S.lastTrackT = -1;
  S.maxU = -Infinity; S.homeLL = null; S.alt0 = S.baroRef = null;
  pose.src = "none"; pose.lat = NaN; pose.tData = NaN; pose.fixes = []; mapView.motion = null;
  mcal.clear(); mcal.t = NaN;
}
function setFields(names) {
  S.fields = names.slice();
  S.col = {};
  names.forEach((n, i) => S.col[n] = i);
  S.lastFull = null;
  // which version is running, from the columns it sends
  const has = n => S.col[n] !== undefined, fw = has("bq_w") ? "v3.10" : has("dr_e") ? "v3.9" : "older than v3.9", via = has("link_mode") ? "radio" : "card";
  S.ver = { fw, via, text: fw + (via === "radio" ? ", by radio" : ", USB cable or SD card") };
  S.rows = [];
}
setFields(FIELDS_RADIO);
// 0 full, 1 fast, 2 compact (see FRESH_COLS); rows that didn't come by radio are always full
const rowKind = r => { const i = S.col.link_mode; return i === undefined ? 0 : r[i] | 0; };
const fresh = (r, name) => { const k = rowKind(r); return k === 0 || FRESH_COLS[k].has(name); };
// a value that's only in some rows: [the newest one, how many seconds old it is]
function lastKnown(name) {
  const r = S.latest; if (!r) return [NaN, NaN];
  if (fresh(r, name)) return [v(r, name), 0];
  return S.lastFull ? [v(S.lastFull, name), (v(r, "t_ms") - v(S.lastFull, "t_ms")) / 1000] : [NaN, NaN];
}
// where it is in this row, only from columns that are as new as the row: [lat, lon, "nav" / "gps"], or null
function rowPosition(r) {
  const pe = v(r, "pos_e"), pn = v(r, "pos_n");
  if (S.homeLL && fin(pe) && fin(pn) && Math.abs(pe) < 1e5 && Math.abs(pn) < 1e5) { const p = enToLL(S.homeLL, pe, pn, v(r, "pos_u")); return [p[0], p[1], "nav"]; }
  const la = v(r, "nav_lat"); if (fresh(r, "nav_lat") && fin(la) && Math.abs(la) < 85) return [la, v(r, "nav_lon"), "nav"];
  const g = v(r, "gps_lat"); if (fresh(r, "gps_lat") && v(r, "gps_fix", 0) > 0 && fin(g) && g !== 0 && Math.abs(g) < 85) return [g, v(r, "gps_lon"), "gps"];
  return null;
}
const v = (r, name, d = NaN) => { const i = S.col[name]; return i === undefined || !r ? d : r[i]; };

function handleLine(text) {
  if (text.startsWith("D,")) {
    const parts = text.split(",").slice(1);
    if (parts.length !== S.fields.length && !S.headerSeen) {
      for (const alt of [FIELDS_RADIO310, FIELDS_V310, FIELDS_RADIO, FIELDS_V35, FIELDS_V34, DEFAULT_FIELDS])
        if (parts.length === alt.length) { setFields(alt); break; }
    }
    if (parts.length !== S.fields.length) return;
    const r = parts.map(Number);
    if (r.some(x => Number.isNaN(x) && false)) return;
    onRow(r, text);
  } else if (text.startsWith("#FIELDS,")) {
    const names = text.slice(8).split(",");
    S.headerSeen = true;
    if (names.join() !== S.fields.join()) setFields(names);
    if (rec.on) rec.lines.push(text);
  } else if (text.length) {
    link.message(text);
    const t = text.replace(/^#\s?/, "");
    logMsg(t);
    if (/Home set here|Dead reckoning restarted/.test(t)) drm.restart(/Home/.test(t) ? "home moved (Zero position)" : "asked for on the flight computer");
    if (rec.on) rec.lines.push("# " + t);
    if (drec.on) drec.message(t);
  }
}
let decoderBuf = "";
function feed(bytes) {                    // bytes from Bluetooth, in any size pieces
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  decoderBuf += s;
  let nl;
  while ((nl = decoderBuf.indexOf("\n")) >= 0) {
    const line = decoderBuf.slice(0, nl).trim();
    decoderBuf = decoderBuf.slice(nl + 1);
    if (/[^\x20-\x7e\t]/.test(line)) continue;            // noise
    handleLine(line);
  }
  if (decoderBuf.length > 4096) decoderBuf = "";
}

let level = store.get("level", null);    // "Set level" correction quaternion, or null
let frameCount = 0, rateT0 = performance.now();
function onRow(r, text) {
  const at = text && bt.connected ? S.rxAt : performance.now();
  const t = v(r, "t_ms", 0) / 1000;
  const last = S.latest;
  if (last && t < v(last, "t_ms", 0) / 1000 - 1) {       // the flight computer restarted
    fcClock.reset(); S.lastFull = null;
    S.rows = []; S.lastTrackT = -1; S.alt0 = S.baroRef = null; S.dr.push(null);
    drm.reset(true);
    logMsg("--- the flight computer restarted (its clock went back to 0) ---");
  }
  const qi = ["qw", "qx", "qy", "qz"].map(k => S.col[k]);
  if (last && qi.every(i => i !== undefined)) {            // q and -q are the same: keep the graph continuous
    if (qi.reduce((a, i) => a + last[i] * r[i], 0) < 0) qi.forEach(i => r[i] = -r[i]);
  }
  S.rows.push(r);
  while (S.rows.length && t - v(S.rows[0], "t_ms") / 1000 > HISTORY_S) S.rows.shift();
  S.latest = r;
  if (rowKind(r) === 0) S.lastFull = r;
  if (text && bt.connected) { fcClock.note(at, t * 1000); link.note(r, at, text.length); }
  S.rowCount++;
  frameCount++;
  S.lastRowWall = performance.now();
  const lat = v(r, "nav_lat"), lon = v(r, "nav_lon"), pe = v(r, "pos_e"), pn = v(r, "pos_n"), pu = v(r, "pos_u");
  const navOk = fin(lat) && fin(lon) && Math.abs(lat) < 85 && fin(pe) && fin(pn) && Math.abs(pe) < 1e5 && Math.abs(pn) < 1e5;
  // Where home is: from latitude/longitude and the East/North position of the SAME moment, so only from rows
  // where both are fresh (full ones). In between, the latitude/longitude is the last full row's while the
  // position moves on. (Mixing them made home jump about at speed, and the purple line restart 2-4 times
  // a second: the "stagger".)
  if (navOk && fresh(r, "nav_lat")) {
    const h = homeFrom(lat, lon, v(r, "nav_alt"), pe, pn, pu), o = S.homeLL;
    if (o) {
      const off = llToEN(h, o[0], o[1]);           // the old home, in metres from the new one
      if (Math.hypot(off[0], off[1]) > 0.5) {
        if (drm.flt.on) { drm.flt.p[0] += off[0]; drm.flt.p[1] += off[1]; }   // keep the purple line where it was
        S.homeLL = h;
      }
    } else S.homeLL = h;
  }
  drm.onRow(r);
  mcal.row(r);
  if ((v(r, "nav_flags", 0) & NAV.HOME) && fin(pu)) S.maxU = Math.max(S.maxU, pu);
  if (t - S.lastTrackT >= 0.1) {
    let added = false;
    if (S.homeLL && navOk) { S.track.push(enToLL(S.homeLL, pe, pn, pu)); added = true; }    // (the position is fresh in every row)
    else if (fresh(r, "nav_lat") && fin(lat) && fin(lon) && Math.abs(lat) < 85) { S.track.push([lat, lon]); added = true; }
    const dp = drm.flt.p;
    if (S.homeLL && drm.flt.on && !drm.pause && Math.abs(dp[0]) < 2e6 && Math.abs(dp[1]) < 2e6) {
      const ll = enToLL(S.homeLL, dp[0], dp[1]); ll.push(t); S.dr.push(ll); added = true;     // [lat, lon, time]
    }
    if (added) S.lastTrackT = t;
    if (S.track.length > 30000) S.track.splice(0, 5000);
    if (S.dr.length > 30000) S.dr.splice(0, 5000);
  }
  if (fresh(r, "gps_lat") && (v(r, "flags", 0) & F_GPS) && v(r, "gps_fix", 0) > 0 && v(r, "gps_lat", 0) !== 0) {
    const g = [v(r, "gps_lat"), v(r, "gps_lon")], p = S.gps[S.gps.length - 1];
    if (!p || p[0] !== g[0] || p[1] !== g[1]) { S.gps.push(g); if (S.gps.length > 5000) S.gps.splice(0, 1000); mapView.gpsDirty = true; }
  }
  if (S.alt0 === null && v(r, "p_mbar", 0) > 0) S.alt0 = v(r, "alt_m");
  if (S.baroRef === null && v(r, "p_mbar", 0) > 0 && fin(pu)) S.baroRef = v(r, "alt_m") - pu;
  if (rec.on) rec.lines.push(text || ("D," + r.map(x => fin(x) ? +x.toPrecision(10) : "nan").join(",")));
  if (drec.on) drec.row(r, text, at);
  mapView.noteMotion(r);
  pose.fromRow(r);
}
