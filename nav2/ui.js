"use strict";
// =====================================================================================
// Tabs, buttons, the frame loop
// =====================================================================================
let currentView = "flight";
function showView(name) {
  currentView = name;
  document.querySelectorAll(".view").forEach(el => el.classList.toggle("active", el.id === "view-" + name));
  document.querySelectorAll("nav button").forEach(b => b.classList.toggle("active", b.dataset.view === name));
  if (name === "map") { mapView.start(); setTimeout(() => mapView.map && mapView.map.invalidateSize(), 50); mapView.update(); }
  if (name === "drive") driveOpened();
  if (name === "more") { drvList(); carUi(); }
  if (name !== "drive") document.body.classList.remove("drivefull");
}
document.querySelectorAll("nav button").forEach(b => b.addEventListener("click", () => showView(b.dataset.view)));
$("connBtn").addEventListener("click", () => { if (bt.connected || demo.on || replay.on) showView("more"); else btConnect(); });
$("btnConnect").addEventListener("click", btConnect);
$("btnDisconnect").addEventListener("click", () => { btDisconnect(); stopDemo(); stopReplay(); });
$("btnDemo").addEventListener("click", () => demo.on ? stopDemo() : (startDemo(), showView("flight")));
$("fileCsv").addEventListener("change", e => {
  const f = e.target.files[0]; if (!f) return;
  const rd = new FileReader(); rd.onload = () => { startReplay(f.name, rd.result); showView("flight"); }; rd.readAsText(f);
  e.target.value = "";
});
$("btnRecord").addEventListener("click", toggleRecord);
$("rpPlay").addEventListener("click", () => { if (!replay.playing && replay.pos >= replay.data.length) replaySeek(0); replay.playing = !replay.playing; replay.lastWall = 0; });
$("rpSpeed").addEventListener("change", e => replay.speed = Number(e.target.value));
$("rpSlider").addEventListener("input", () => replay.dragging = true);
$("rpSlider").addEventListener("change", e => { replay.dragging = false; replaySeek(e.target.value / 1000); });
$("rpStop").addEventListener("click", stopReplay);
document.querySelectorAll("[data-cmd]").forEach(b => b.addEventListener("click", () => send(b.dataset.cmd + "\n")));
$("btnCal").addEventListener("click", async () => {
  if (await ask("Calibrate the sensors?", "Like a die: rest the board still for about a second on each of its 6 sides (each X, Y, Z arrow straight up once and straight down once), turning it slowly in a big figure-8 in between. Away from metal and magnets. Takes 45 s to 2 minutes; progress shows under More > Messages.", "Start")) send("c\n");
});
// 3D view
document.querySelectorAll("#followSeg button").forEach(b => {
  b.classList.toggle("on", cubeView.follow.has(b.dataset.f));
  b.addEventListener("click", () => {
    const f = b.dataset.f; cubeView.follow.has(f) ? cubeView.follow.delete(f) : cubeView.follow.add(f);
    b.classList.toggle("on", cubeView.follow.has(f)); store.set("follow", [...cubeView.follow]);
  });
});
$("btnResetView").addEventListener("click", () => animateView(205, 24));
$("btnYfwd").addEventListener("click", () => {
  const r = S.latest, q = r ? attitudeQ(r) : null; if (!q) { toast("No orientation yet"); return; }
  const y = mvec(viewFrames(quatMatrix(...q))[0], [0, 1, 0]);
  if (Math.hypot(y[0], y[1]) < 0.15) { toast("+Y points almost straight " + (y[2] > 0 ? "up" : "down")); return; }
  animateView(Math.atan2(y[0], y[1]) * R2D + 180, 42);
});
$("btnLevel").addEventListener("click", () => {
  const r = S.latest; let q = r ? ["qw", "qx", "qy", "qz"].map(k => v(r, k)) : null;
  if (!q || !q.every(fin)) { toast("No orientation yet"); return; }
  const n = Math.hypot(...q); q = q.map(c => c / n);
  const [m, tilt] = levelCorrection(q); level = m; store.set("level", m);
  logMsg(`--- level set: the board was ${tilt.toFixed(1)}° from vertical; that now counts as 0° ---`); toast(`Level set (${tilt.toFixed(1)}° taken off)`);
});
$("btnUnlevel").addEventListener("click", () => { level = null; store.set("level", null); toast("Level cleared"); });
(() => {                                   // drag the 3D view to turn the camera
  const c = $("cube"); let last = null;
  c.addEventListener("pointerdown", e => { last = [e.clientX, e.clientY]; c.setPointerCapture(e.pointerId); });
  c.addEventListener("pointermove", e => {
    if (!last) return;
    cubeView.az = (cubeView.az - (e.clientX - last[0]) * 0.5 + 360) % 360;
    cubeView.el = Math.max(-80, Math.min(85, cubeView.el + (e.clientY - last[1]) * 0.4));
    last = [e.clientX, e.clientY];
  });
  c.addEventListener("pointerup", () => last = null);
  c.style.touchAction = "none";
})();
// graphs
document.querySelectorAll("#winSeg button").forEach(b => b.addEventListener("click", () => {
  graphWin = Number(b.dataset.w); document.querySelectorAll("#winSeg button").forEach(x => x.classList.toggle("on", x === b));
}));
$("btnPause").addEventListener("click", () => { graphsPaused = !graphsPaused; $("btnPause").textContent = graphsPaused ? "Resume" : "Pause"; $("btnPause").classList.toggle("on", graphsPaused); });
// map
$("mapStyle").addEventListener("change", e => mapView.applyStyle(e.target.value));
$("mapFollow").addEventListener("change", e => { mapView.setFollow(e.target.value); mapView.update(); });
$("mapRender").addEventListener("change", e => mapView.setRing(Number(e.target.value)));
$("btnFit").addEventListener("click", () => mapView.fit());
$("btnSaveArea").addEventListener("click", saveAreaOffline);
$("btnGsMap").addEventListener("click", () => showView("more"));
// ground station
$("btnGsTap").addEventListener("click", () => { showView("map"); mapView.placing = true; mapView.info(); toast("Tap where the ground station is"); });
$("btnGsClear").addEventListener("click", () => { setGroundStation(null); toast("Ground station removed"); });
$("btnGsHere").addEventListener("click", () => {
  if (!navigator.geolocation) { toast("This browser can't read the phone's position"); return; }
  toast("Reading the phone's GPS...");
  navigator.geolocation.getCurrentPosition(p => setGroundStation([p.coords.latitude, p.coords.longitude], `phone GPS, ±${p.coords.accuracy.toFixed(0)} m`),
    e => toast("Couldn't read the phone's position: " + e.message, 4000), { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 });
});
let gsUnit = units;
$("btnGsDist").addEventListener("click", () => {
  const pos = rocketPosition();
  if (!pos) { toast("The rocket has no position yet (no GPS fix)", 3500); return; }
  $("gsModalRocket").textContent = `Stand at the ground station and measure to the rocket. The rocket is at ${pos[0].toFixed(6)}, ${pos[1].toFixed(6)} (${pos[2]}).`;
  document.querySelectorAll("#gsUnitSeg button").forEach(b => b.classList.toggle("on", b.dataset.u === gsUnit));
  $("gsModal").classList.add("show");
});
document.querySelectorAll("#gsUnitSeg button").forEach(b => b.addEventListener("click", () => { gsUnit = b.dataset.u; document.querySelectorAll("#gsUnitSeg button").forEach(x => x.classList.toggle("on", x === b)); }));
$("gsCancel").addEventListener("click", () => $("gsModal").classList.remove("show"));
$("gsOk").addEventListener("click", () => {
  const pos = rocketPosition(); if (!pos) return;
  const d = Number($("gsDist").value) * (gsUnit === "ft" ? 0.3048 : 1);
  let ang = Number($("gsAngle").value);
  const decl = S.latest ? v(S.latest, "decl_deg") : NaN;
  if ($("gsNorth").value === "mag") { if (!fin(decl)) { toast("The rocket doesn't know the declination yet: use true north"); return; } ang += decl; }
  const ll = movePoint(pos[0], pos[1], d, (ang + 180) % 360);
  $("gsModal").classList.remove("show");
  setGroundStation(ll, `${fmtDist(d)} from the rocket, which is ${(((ang % 360) + 360) % 360).toFixed(0)}° from it`);
});
// display
document.querySelectorAll("#unitSeg button").forEach(b => {
  b.classList.toggle("on", b.dataset.u === units);
  b.addEventListener("click", () => { units = b.dataset.u; store.set("units", units); carUi(); document.querySelectorAll("#unitSeg button").forEach(x => x.classList.toggle("on", x === b)); });
});
document.querySelectorAll("#drSeg button").forEach(b => {
  b.classList.toggle("on", (b.dataset.m === "car") === drm.carSetting);
  b.addEventListener("click", () => {
    drm.setCar(b.dataset.m === "car");
    document.querySelectorAll("#drSeg button").forEach(x => x.classList.toggle("on", x === b));
    toast(drm.carSetting ? "Dead reckoning: car (no sliding sideways)" : "Dead reckoning: rocket / other");
  });
});
$("drGps").value = String(drm.gpsEvery);
$("drGps").addEventListener("change", e => { drm.setGpsEvery(Number(e.target.value)); toast(Number(e.target.value) ? "Dead reckoning: a GPS fix every " + e.target.selectedOptions[0].text.replace("every ", "") : "Dead reckoning: no GPS (pure)"); });
$("btnCutout").addEventListener("click", async () => {
  const was = !!(v(S.latest, "nav_flags", 0) & NAV.GPS_OFF);
  if (S.headerSeen && S.ver.fw && S.ver.fw !== "v3.10") { toast("The GPS cutout needs flight computer v3.10 (this is " + S.ver.fw + ")", 4000); return; }
  if (!was && !await ask("GPS cutout?", "The flight computer's own filter (the red line) stops using the GPS and carries on from its accelerometer, gyro and barometer. The GPS is still read and logged. Tap again to give it the GPS back.", "Cut the GPS")) return;
  send("n\n");
  if (bt.connected) cutWait = { t: performance.now(), was };
});
$("btnDrRestart").addEventListener("click", () => {
  if (!S.latest) { toast("No data yet"); return; }
  drm.restart("asked for on this phone"); toast("Dead reckoning starts again here");
});
$("btnClearTrack").addEventListener("click", () => { S.track = []; S.gps = []; S.dr = []; S.drGps = []; S.maxU = -Infinity; mapView.clear(); mapView.update(); toast("Track cleared"); });
$("btnClearTiles").addEventListener("click", async () => { if (await ask("Delete saved map pieces?", "The map pieces kept on this phone will be deleted; they download again when there's signal.", "Delete")) { await tileStore.clear(); toast("Saved map pieces deleted"); } });
// my car, the link check
$("carReset").addEventListener("click", () => { Object.assign(car, CAR_DEFAULT); carChanged(); carUi(); toast("Back to the built-in numbers"); });
$("linkCopy").addEventListener("click", async () => {
  const t = link.text(); if (!t) { toast("Nothing to copy yet"); return; }
  try { await navigator.clipboard.writeText(t); toast("Copied"); } catch (e) { toast("Couldn't copy: take a screenshot instead"); }
});
$("logCopy").addEventListener("click", async () => { try { await navigator.clipboard.writeText($("log").textContent); toast("Copied"); } catch (e) { toast("Couldn't copy: take a screenshot instead"); } });
