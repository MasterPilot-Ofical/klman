"use strict";
// =====================================================================================
// Replay a CSV (an SD card log, or one recorded here)
// =====================================================================================
const replay = { on: false, fields: null, data: [], rt: [], pos: 0, clock: 0, speed: 1, playing: true, lastWall: 0, timer: 0 };
function loadRecording(text) {
  let fields = null; const rows = []; let skipped = 0;
  for (let raw of text.split(/\r?\n/)) {
    let line = raw.replace(/\0/g, "").trim();
    if (!line) continue;
    if (line.startsWith("#FIELDS,")) { if (!fields) fields = line.slice(8).split(","); else if (line.slice(8) !== fields.join()) break; continue; }
    if (line.startsWith("#")) continue;
    if (line.startsWith("D,")) line = line.slice(2);
    if (/^[A-Za-z]/.test(line)) { if (!fields) fields = line.split(","); continue; }
    if (!fields) { skipped++; continue; }
    const p = line.split(",");
    if (p.length !== fields.length) { skipped++; continue; }
    rows.push(p.map(Number));
  }
  if (!fields || !rows.length) throw new Error("no data rows found");
  if (!fields.includes("t_ms")) throw new Error("this isn't a flight computer recording (no t_ms column)");
  return { fields, rows, skipped };
}
function startReplay(name, text) {
  if (drec.on) { toast("Stop the drive recording first"); return; }
  let rec_;
  try { rec_ = loadRecording(text); } catch (e) { toast("Couldn't replay " + name + ": " + e.message, 4000); return; }
  btDisconnect(); stopDemo();
  replay.on = true; replay.fields = rec_.fields; replay.data = rec_.rows; replay.pos = 0; replay.clock = 0; replay.playing = true; replay.lastWall = 0;
  const ti = rec_.fields.indexOf("t_ms");
  replay.rt = [0];
  for (let i = 1; i < rec_.rows.length; i++) {
    let dt = (rec_.rows[i][ti] - rec_.rows[i - 1][ti]) / 1000;
    if (!(dt >= 0 && dt <= 5)) dt = 0.01;                  // restarts and long gaps: skip ahead
    replay.rt.push(replay.rt[i - 1] + dt);
  }
  setFields(rec_.fields); S.headerSeen = true; clearData("replay");
  drm.reset(true);
  mapView.clear();
  $("replayBar").classList.add("show"); document.body.classList.add("replaying"); setTimeout(() => mapView.map && mapView.map.invalidateSize(), 50);
  setConn("on", "REPLAY: " + name);
  logMsg(`--- replaying ${name}: ${rec_.rows.length} rows, ${replay.rt[replay.rt.length - 1].toFixed(0)} s` + (rec_.skipped ? `, ${rec_.skipped} damaged lines skipped` : "") + " ---");
  replay.timer = setInterval(replayStep, 33);
}
function replayStep() {
  const now = performance.now();
  if (replay.playing && replay.lastWall) replay.clock = Math.min(replay.clock + (now - replay.lastWall) / 1000 * replay.speed, replay.rt[replay.rt.length - 1]);
  replay.lastWall = replay.playing ? now : 0;
  let n = 0;
  while (replay.pos < replay.data.length && replay.rt[replay.pos] <= replay.clock && n < 3000) { onRow(replay.data[replay.pos].slice(), null); replay.pos++; n++; }
  if (replay.pos >= replay.data.length) replay.playing = false;
  $("rpPlay").textContent = replay.playing ? "Pause" : replay.pos >= replay.data.length ? "Again" : "Play";
  if (!replay.dragging) $("rpSlider").value = Math.round(1000 * replay.pos / Math.max(1, replay.data.length));
}
function replaySeek(frac) {
  const idx = Math.max(0, Math.min(replay.data.length - 1, Math.round(frac * (replay.data.length - 1))));
  const target = replay.rt[idx];
  S.rows = []; S.latest = null; S.track = []; S.gps = []; S.dr = []; S.drGps = []; S.lastTrackT = -1; S.maxU = -Infinity;
  let start = 0;
  while (start < idx && replay.rt[start] < target - HISTORY_S) start++;
  drm.pause = true;                                                           // (dead reckoning starts again from there)
  for (let i = 0; i < start; i += 10) onRow(replay.data[i].slice(), null);   // the map track up to there
  drm.pause = false; drm.reset(false); drm.want = "the replay jumped";
  S.rows = [];
  replay.pos = start; replay.clock = target; replay.lastWall = 0;
}
function stopReplay() {
  if (!replay.on) return;
  replay.on = false; clearInterval(replay.timer);
  $("replayBar").classList.remove("show"); document.body.classList.remove("replaying"); setTimeout(() => mapView.map && mapView.map.invalidateSize(), 50);
  setConn("off", "Not connected (tap to connect)");
}
