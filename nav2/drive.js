"use strict";
// ---------------------------------------------------------------- the words and buttons on top
const driveUi = { adjust: false, lastHud: 0 };
function driveHud(force) {
  const now = performance.now();
  if (!force && now - driveUi.lastHud < 250) return;
  driveUi.lastHud = now;
  const pz = pose.now(), [st, dist] = navi.next(), [left, sec] = navi.remaining();
  const card = $("dvTurn");
  if (navi.dest && navi.route && !navi.arrived) {
    card.style.display = "";
    $("dvArrow").innerHTML = arrowSvg(st);
    $("dvTurnDist").textContent = navDist(dist);
    $("dvTurnText").textContent = st ? stepText(st) : "";
    card.classList.toggle("off", !navi.onRoute);
    if (!navi.onRoute) $("dvTurnText").textContent = navi.fetching ? "Off the route: finding a new one..." : "Off the route (" + navDist(navi.off) + ")";
  } else card.style.display = "none";
  const sp = navSpeed(pz ? pz.speed : NaN);
  $("dvSpeed").innerHTML = `${sp[0]}<small>${sp[1]}</small>`;
  let eta = "";
  if (navi.arrived) eta = "Arrived";
  else if (navi.route) { const at = new Date(Date.now() + sec * 1000); eta = `${at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} · ${navDur(sec)} · ${navDist(left)}`; }
  else if (navi.dest) eta = navi.fetching ? "Finding a route..." : navi.err ? "No route: " + navi.err : "Route: waiting...";
  $("dvEta").textContent = eta;
  const msg = !navi.dest ? (drec.on || (cal.view === "camera" && cam.on && pz && (pz.speed > 2 || lane.shown)) ? "" : "No destination yet") : driveMsg || (cam.err && cal.view === "chase" && !driveUi.errShown ? cam.err : "");
  $("dvMsg").style.display = msg ? "" : "none";
  $("dvMsgText").textContent = msg;
  $("dvMsgBtn").style.display = !navi.dest ? "" : "none";
  $("dvSrc").textContent = !pz ? "no position" : (pz.src === "fc" ? "flight computer" : "phone GPS") + (pz.stale ? " (old)" : "") +
    (cal.view === "camera" && cam.on ? (cal.lines ? " · " + lane.text() : cam.tiltNow() ? " · tilt sensor" : " · fixed tilt") : "");
  if (driveUi.adjust) { $("calStat").textContent = lane.status(); camNote(); }
  $("dvView").textContent = cal.view === "camera" ? "Drawn view" : "Camera";
}
function setDriveView(mode) {
  if (mode === "camera") { cam.startTilt(); cam.start().then(() => driveHud(true)); }
  else { cal.view = "chase"; saveCal(); cam.stop(); }
  driveHud(true);
}
function driveOpened() {                   // the Drive tab was opened
  pose.startPhone();
  keepAwake(true);
  if (cal.view === "camera" && !cam.on && !cam.triedAuto) { cam.triedAuto = true; setDriveView("camera"); }
  driveHud(true);
}
function calUi() {                         // the Adjust panel's sliders
  const S_ = [["calPitch", "pitch", v => v.toFixed(1) + "°"], ["calRoll", "roll", v => v.toFixed(1) + "°"], ["calYaw", "yaw", v => v.toFixed(1) + "°"],
              ["calHeight", "height", v => units === "ft" ? (v / 0.3048).toFixed(1) + " ft" : v.toFixed(2) + " m"], ["calFov", "fov", v => v.toFixed(0) + "°"]];
  for (const [id, key, fmt] of S_) {
    const el = $(id); el.value = cal[key]; $(id + "V").textContent = fmt(cal[key]);
    el.oninput = () => { if (key !== "fov" && key !== "roll") byHand(); cal[key] = Number(el.value); $(id + "V").textContent = fmt(cal[key]); saveCal(); };
  }
  for (const [id, key] of [["calAuto", "auto"], ["calLines", "lines"], ["calShow", "show"]]) { $(id).checked = cal[key]; $(id).onchange = e => { cal[key] = e.target.checked; if (key === "auto") lane.reset(); saveCal(); calUi(); }; }
  $("calTilt").checked = cal.tilt; $("calTilt").onchange = e => { cal.tilt = e.target.checked; saveCal(); if (cal.tilt) cam.startTilt(); };
  $("calLane").checked = cal.lane; $("calLane").onchange = e => { cal.lane = e.target.checked; saveCal(); };
  $("calSrc").value = pose.want; $("calSrc").onchange = e => { pose.want = e.target.value; store.set("poseSrc", pose.want); pose.src = "none"; pose.lat = NaN; if (pose.want !== "fc") pose.startPhone(); };
}
// the sliders or a drag take over from the learning, starting from what it had learned
function byHand() {
  if (!cal.auto) return; const c = lane.camera(), t = cam.tiltNow() && cam.slow ? cam.slow.p : 0;
  if (c) { cal.pitch = Math.max(-25, Math.min(25, (c.pitch - t) * R2D)); cal.yaw = Math.max(-30, Math.min(30, c.yaw * R2D)); cal.height = c.height; }
  cal.auto = false; saveCal(); $("calAuto").checked = false;
}
async function camList() {                 // which camera (a computer, or a phone with more than one to choose from)
  const l = await cam.cameras(), names = l.filter(d => d.label), row = $("calCamRow"), sel = $("calCam"); row.style.display = names.length > 1 || (!ON_PHONE && names.length) ? "" : "none";
  sel.innerHTML = ""; for (const [v, t] of [["", ON_PHONE ? "Main camera on the back" : "By itself (Iriun first)"], ...names.map(d => [d.label, d.label])]) { const o = document.createElement("option"); o.value = v; o.textContent = t; sel.appendChild(o); }
  sel.value = cal.device; sel.onchange = e => cam.use(e.target.value);
}
function camNote() {
  const v = $("camVideo"), n = $("calCamNote"), on = cam.on && !ON_PHONE; n.style.display = on ? "" : "none";
  if (on) n.textContent = `${cam.name}: ${v.videoWidth} x ${v.videoHeight}${fin(cam.fps) ? `, ${cam.fps.toFixed(0)} pictures/s` : ""}.`;
}
function initDrive() {
  $("dvRec").addEventListener("click", () => { drec.toggle(); drec.ui(); });
  $("dvView").addEventListener("click", () => setDriveView(cal.view === "camera" ? "chase" : "camera"));
  $("dvAdjust").addEventListener("click", () => {
    driveUi.adjust = !driveUi.adjust; $("dvCal").style.display = driveUi.adjust ? "" : "none"; $("dvAdjust").classList.toggle("on", driveUi.adjust);
    $("view-drive").classList.toggle("adjusting", driveUi.adjust); calUi(); if (driveUi.adjust) { camList(); driveHud(true); }
  });
  $("dvFull").addEventListener("click", () => { document.body.classList.toggle("drivefull"); setTimeout(() => driveHud(true), 50); });
  $("dvMsgBtn").addEventListener("click", () => openDest());
  $("dvDest").addEventListener("click", () => openDest());
  $("calReset").addEventListener("click", () => { Object.assign(cal, { height: 1.3, fov: 66, pitch: 0, roll: 0, yaw: 0, auto: true }); lane.reset(true); saveCal(); calUi(); });
  $("calDone").addEventListener("click", () => $("dvAdjust").click());
  // in Adjust: drag the picture to line the path up with the road (up/down: tilt, sideways: heading)
  let drag = null;
  const cv = $("driveCanvas");
  cv.addEventListener("pointerdown", e => { if (driveUi.adjust && cal.view === "camera") { byHand(); drag = { x: e.clientX, y: e.clientY, p: cal.pitch, yw: cal.yaw }; cv.setPointerCapture(e.pointerId); } });
  cv.addEventListener("pointermove", e => {
    if (!drag) return;
    const f = cv.clientWidth / 2 / Math.tan(cal.fov / 2 * D2R);
    cal.pitch = Math.max(-25, Math.min(25, drag.p + Math.atan((e.clientY - drag.y) / f) * R2D));
    cal.yaw = Math.max(-30, Math.min(30, drag.yw - Math.atan((e.clientX - drag.x) / f) * R2D));
    calUi();
  });
  const end = () => { if (drag) { drag = null; saveCal(); } };
  cv.addEventListener("pointerup", end); cv.addEventListener("pointercancel", end);
}

// ---------------------------------------------------------------- the destination sheet
function openDest() {
  showView("map");
  $("destModal").classList.add("show");
  $("destQ").value = "";
  $("destCur").textContent = navi.dest ? "Now: " + (navi.dest.name || navi.dest.lat.toFixed(5) + ", " + navi.dest.lon.toFixed(5)) : "No destination yet.";
  $("destResults").innerHTML = "";
  setTimeout(() => $("destQ").focus(), 100);
}
let lastSearch = 0;
async function searchDest() {
  const q = $("destQ").value.trim(), box = $("destResults");
  if (!q) return;
  const m = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);       // "40.123, -75.456"
  if (m && Math.abs(+m[1]) <= 90 && Math.abs(+m[2]) <= 180) {
    $("destModal").classList.remove("show"); navi.setDest({ lat: +m[1], lon: +m[2], name: `${(+m[1]).toFixed(5)}, ${(+m[2]).toFixed(5)}` }, "typed in"); return;
  }
  if (performance.now() - lastSearch < 1100) return;               // (the search service allows one a second)
  lastSearch = performance.now();
  box.innerHTML = '<div class="note">Searching...</div>';
  const pz = pose.now(), c = pz || (mapView.map ? { lat: mapView.map.getCenter().lat, lon: mapView.map.getCenter().lng } : null);
  let url = `${GEOCODER}?format=jsonv2&limit=6&q=${encodeURIComponent(q)}`;
  if (c) url += `&viewbox=${(c.lon - 0.6).toFixed(3)},${(c.lat + 0.45).toFixed(3)},${(c.lon + 0.6).toFixed(3)},${(c.lat - 0.45).toFixed(3)}&bounded=0`;
  try {
    const res = await fetch(url, { headers: { "Accept-Language": navigator.language || "en" } });
    const js = await res.json();
    if (!Array.isArray(js) || !js.length) { box.innerHTML = '<div class="note">Nothing found. Try adding the town, or press and hold on the map instead.</div>'; return; }
    box.innerHTML = "";
    for (const it of js) {
      const b = document.createElement("button"); b.type = "button"; b.className = "destItem";
      const lat = +it.lat, lon = +it.lon, d = c ? distanceBearing(c.lat, c.lon, lat, lon)[0] : NaN;
      const parts = String(it.display_name).split(", ");
      b.innerHTML = `<b></b><span></span>`;
      b.querySelector("b").textContent = parts.slice(0, 2).join(", ") + (fin(d) ? "  ·  " + navDist(d) : "");
      b.querySelector("span").textContent = parts.slice(2).join(", ");
      b.addEventListener("click", () => { $("destModal").classList.remove("show"); navi.setDest({ lat, lon, name: parts.slice(0, 3).join(", ") }, "searched"); if (mapView.map) mapView.map.setView([lat, lon], Math.max(mapView.map.getZoom(), 14)); });
      box.appendChild(b);
    }
  } catch (e) { box.innerHTML = '<div class="note">The search didn\'t work (' + (e.message || e) + '). No internet? You can also press and hold on the map.</div>'; }
}

initDrive();
$("destForm").addEventListener("submit", e => { e.preventDefault(); searchDest(); });
$("destClose").addEventListener("click", () => $("destModal").classList.remove("show"));
$("destClear").addEventListener("click", () => { $("destModal").classList.remove("show"); navi.setDest(null); });
$("destPick").addEventListener("click", () => { $("destModal").classList.remove("show"); showView("map"); navi.picking = true; mapView.info(); toast("Tap the destination on the map"); });
$("btnDest").addEventListener("click", openDest);
