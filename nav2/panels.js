"use strict";
// =====================================================================================
// The Flight tab's numbers
// =====================================================================================
function updatePanels() {
  const r = S.latest;
  const now = performance.now();
  if (now - rateT0 >= 1000) { S.rate = frameCount * 1000 / (now - rateT0); frameCount = 0; rateT0 = now; }
  $("ratePill").textContent = S.rate.toFixed(0) + "/s";
  const quiet = (now - S.lastRowWall) / 1000;
  const rssi = r ? v(r, "rssi_dbm") : NaN, pill = $("sigPill");
  if (fin(rssi) && quiet < 3) { pill.textContent = rssi.toFixed(0) + " dBm"; pill.className = "pill " + (rssi >= -70 ? "good" : rssi > -85 ? "fair" : "bad"); }
  else { pill.textContent = r && quiet >= 3 && S.lastRowWall ? "LOST " + quiet.toFixed(0) + " s" : "-- dBm"; pill.className = "pill" + (r && quiet >= 3 ? " bad" : ""); }
  if (!r) return;
  const nf = v(r, "nav_flags", 0) | 0, homeSet = nf & NAV.HOME;
  setStat("sHeight", homeSet ? len(v(r, "pos_u"), 1) : ["--", ""]);
  setStat("sVs", spd(v(r, "vel_u")));
  setStat("sMax", fin(S.maxU) ? len(S.maxU, 0) : ["--", ""]);
  setStat("sSpeed", spd(Math.hypot(v(r, "vel_e"), v(r, "vel_n"))));
  const pos = rocketPosition();
  if (mapView.gs && pos) {
    const [d, b] = distanceBearing(mapView.gs[0], mapView.gs[1], pos[0], pos[1]);
    const up = v(r, "pos_u"), line = homeSet && fin(up) ? Math.hypot(d, up) : d;
    setStat("sDist", len(line, 0));
    $("sDistL").textContent = `From the GS: ${b.toFixed(0)}° ${COMPASS16[Math.floor((b + 11.25) / 22.5) % 16]}` + (homeSet && fin(up) ? " (straight line)" : "");
  } else { setStat("sDist", ["--", ""]); $("sDistL").textContent = "From the ground station (More > place it)"; }
  const fix = v(r, "gps_fix", 0) | 0;
  $("sGps").innerHTML = (fix > 0 ? "fix" : "no fix") + `<small>${fin(v(r, "gps_sats")) ? (v(r, "gps_sats") | 0) + " sats" : ""}</small>`;
  // status lines
  const cf = v(r, "cal_flags", 0) | 0, L_ = [];
  const north = cf & CAL.ALIGNING ? "finding... keep still" : nf & NAV.HEAD_GPS ? "kept right by the GPS track" : nf & NAV.HEADING ? "found" : "NOT FOUND (More > Find north)";
  const state = [["standing still", NAV.STILL], ["IN FLIGHT", NAV.FLIGHT], ["high-g accel in use", NAV.HIGHG], ["GPS fix rejected", NAV.GPS_REJECT], ["baro rejected", NAV.BARO_REJECT]].filter(([, b]) => nf & b).map(([s]) => s).join(", ") || "moving";
  if (S.ver.fw) L_.push(["Flight computer", S.ver.text]);
  L_.push(["State", nf & NAV.RUNNING ? state : "navigation not running"]);
  L_.push(["North", north]);
  L_.push(["Home", homeSet ? "set" : "waiting for a good GPS fix"]);
  if (nf & NAV.GPS_OFF) L_.push(["GPS CUTOUT", "ON: the flight computer's filter (red line) is running without the GPS"]);
  if (drm.flt.on) {
    const F = drm.flt, mins = (F.t - F.t0) / 60, gap = drm.gap(r);
    L_.push(["Dead reckoning", `${fmtDist(gap)} from the GPS position (its own guess: ±${fmtDist(DR_CIRCLE * F.sigH())}), ` +
      `${mins < 1 ? Math.round(mins * 60) + " s" : mins.toFixed(1) + " min"} since its start` +
      (F.coasting > 0.5 ? ", COASTING: no motion data in the radio rows" : F.still ? ", standing still" : "") +
      (!drm.carSetting ? " (rocket mode)" : F.car ? `; board ${(Math.acos(Math.max(-1, Math.min(1, F.mUp[2]))) * R2D).toFixed(0)}° from level on the car`
        : "; learning how the board sits on the car (speed up, brake, turn): car rules off until then")]);
    const g = drm.gpsEvery, ago = F.t - drm.lastGpsUpd;
    L_.push(["Its inputs", (F.useGrv ? "BNO086 orientation" + (F.magUsed || F.magRejected ? `, compass (${F.magUsed} used, ${F.magRejected} disturbed)` : ", no compass") : "gyro (flight computer v3.10 adds the BNO086 orientation + compass)") +
      "; " + (g ? `a GPS fix every ${g < 60 ? g + " s" : g / 60 + " min"}${F.gpsUsed && ago < 1e8 ? ` (last ${Math.round(ago)} s ago)` : ""}` : "no GPS (pure)")]);
  } else L_.push(["Dead reckoning", homeSet ? "starting..." : "starts when home is set"]);
  if (fin(rssi)) L_.push(["Radio", `${rssi.toFixed(0)} dBm, SNR ${fin(v(r, "snr_db")) ? v(r, "snr_db").toFixed(1) : "-"} dB, ${LINK_MODES[v(r, "link_mode") | 0] || ""}`]);
  const ls = v(r, "log_state");
  if (fin(ls)) L_.push(["SD card", (LOG_STATES[ls | 0] || "?") + ((ls | 0) === 1 && fin(v(r, "log_kb")) ? `, ${(v(r, "log_kb") / 1024).toFixed(1)} MB` : "")]);
  if (drm.carSetting && mcal.cal.drove > 0) L_.push(["Board on the car", mcal.cal.res && mcal.cal.res.ready ? mcal.words(mcal.cal.res) : "learning how it sits"]);
  const ls_ = bt.connected ? link.stats() : null;
  if (ls_) L_.push(["Link", `${ls_.rate.toFixed(0)}${fin(ls_.sends) ? " of " + ls_.sends.toFixed(0) : ""} rows/s, longest gap ${(ls_.gap / 1000).toFixed(1)} s`]);
  const old = a => a > 1.5 ? ` (${a.toFixed(0)} s old)` : "", at = rowPosition(r) || (S.lastFull && rowPosition(S.lastFull)), [mb, mbAge] = lastKnown("p_mbar");
  if (at) L_.push(["Position", `${at[0].toFixed(6)}, ${at[1].toFixed(6)}`]);
  if (fin(mb) && mb > 0) L_.push(["Barometer", `${mb.toFixed(1)} mbar, ${lastKnown("temp_c")[0].toFixed(1)} °C${old(mbAge)}`]);
  L_.push(["Calibration", (cf & CAL.RUNNING ? "RUNNING  " : "") + (cf & CAL.HG_OK ? "high-g ok" : "high-g not calibrated") + (cf & CAL.GMAG_FOUND ? (cf & CAL.GMAG_OK ? ", GPS compass ok" : ", GPS compass not calibrated") : "")]);
  if (nf & NAV.GYRO_ONLY) L_.push(["Orientation", "GYRO ONLY (no gravity)"]);
  $("statusKv").innerHTML = L_.map(([k, x]) => `<div>${k}</div><div>${x}</div>`).join("");
  if (currentView === "more") mcal.show();
  if (currentView === "more") $("linkText").textContent = bt.connected ? link.text() || "Waiting for rows..." : "Connect to the ground station first.";
  const gy = $("btnGyro"), on = !!(nf & NAV.GYRO_ONLY);
  gy.textContent = "Gyro only: " + (on ? "ON" : "off"); gy.classList.toggle("on", on);
  const cut = !!(nf & NAV.GPS_OFF), cb = $("btnCutout");
  cb.textContent = "GPS cutout: " + (cut ? "ON" : "off"); cb.classList.toggle("on", cut);
  $("cutPill").style.display = cut ? "" : "none";
  if (cutWait && cut !== cutWait.was) cutWait = null;
  if (cutWait && performance.now() - cutWait.t > 5000) { cutWait = null; toast("No change from the flight computer: the GPS cutout needs flight computer v3.10", 4500); }
}
let cutWait = null;                        // waiting for the flight computer to confirm a GPS cutout change
