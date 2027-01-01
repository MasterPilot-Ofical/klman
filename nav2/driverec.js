"use strict";
// =====================================================================================
// Record drive: the camera's video, every row from the flight computer and the phone's own sensors, all
// on the phone's clock. Kept on the phone (IndexedDB) piece by piece while recording, so a crash, a call
// or a locked screen loses a few seconds at most. Nothing is sent anywhere: saving it is a button.
// =====================================================================================
const drec = {
  db: null, on: false, id: 0, meta: null, buf: { data: [], phone: [] }, n: 0, q: Promise.resolve(), mr: null, seg: 0, wantVideo: false, timer: 0,
  starting: false, lastFields: "", vidErr: "", segT: 0, partMs: 600000,
  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((ok, no) => {
      if (!window.indexedDB) { no(new Error("this browser can't keep files")); return; }
      const rq = indexedDB.open("nav2_drives", 1);
      rq.onupgradeneeded = () => { rq.result.createObjectStore("drives", { keyPath: "id" }); rq.result.createObjectStore("parts"); };
      rq.onsuccess = () => { this.db = rq.result; ok(this.db); }; rq.onerror = () => no(rq.error);
    });
  },
  async tx(store_, mode, fn) {              // one step in the database
    const db = await this.open();
    return new Promise((ok, no) => { const t = db.transaction(store_, mode), rq = fn(t.objectStore(store_)); t.oncomplete = () => ok(rq && rq.result); t.onerror = t.onabort = () => no(t.error || new Error("couldn't write")); });
  },
  parts(id, kind) { return IDBKeyRange.bound([id, kind, 0], [id, kind, 1e12]); },
  put(kind, blob) {                         // the next piece, in order
    const key = [this.id, kind, this.n++], m = this.meta; m.bytes += blob.size;
    this.q = this.q.then(() => this.tx("parts", "readwrite", s => s.put(blob, key))).catch(e => { if (this.on && this.meta === m) { logMsg("--- drive recording: couldn't store it: " + (e.message || e.name) + " ---"); this.stop("the phone's storage is full or blocked"); } });
  },
  flush() {
    for (const k of ["data", "phone"]) if (this.buf[k].length) { const t = this.buf[k].join("\n") + "\n"; this.buf[k] = []; this.put(k, new Blob([t], { type: "text/csv" })); }
    if (!this.meta) return;
    const m = this.meta; m.ms = performance.now() - m.t0; this.q = this.q.then(() => this.tx("drives", "readwrite", s => s.put(m))).catch(() => {});
  },
  phone(kind, a, at = performance.now()) { this.buf.phone.push(at.toFixed(1) + "," + kind + "," + a.map(x => typeof x === "number" ? (fin(x) ? +x.toFixed(6) : "") : x === null || x === undefined ? "" : x).join(",")); },

  // ---- start and stop ----
  async toggle() {
    if (this.starting) return;
    if (this.on) { await this.stop(); return; }
    this.starting = true;
    try {
      // straight from the tap: iOS only shows the permission question then
      const mot = typeof DeviceMotionEvent !== "undefined" && typeof DeviceMotionEvent.requestPermission === "function" ? DeviceMotionEvent.requestPermission().catch(() => "") : null;
      cam.startTilt(); pose.startPhone(); await mot;
      const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate().catch(() => null) : null;
      if (est && est.quota - est.usage < 300e6) { toast("Not enough room on the phone: delete old drives first (More > Drive recordings)", 5000); return; }
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      await this.open();
      const d = new Date(), t0 = performance.now();
      this.id = d.getTime(); this.n = 0; this.seg = 0; this.lastFields = ""; this.vidErr = ""; this.buf = { data: [], phone: [] };
      this.meta = { id: this.id, t0, ms: 0, bytes: 0, rows: 0, videos: [], done: false };
      this.buf.data.push(`# drive recording 1, started ${d.toISOString()} = ${t0.toFixed(1)} ms on the phone's clock (the phone_ms column)`);
      this.buf.phone.push("phone_ms,what,a,b,c,d,e,f");
      this.phone("start", [d.toISOString()], t0);
      this.phone("app", [update.v]);
      this.phone("car", [car.width, car.length, car.wheelbase, car.boardFwd, car.boardLeft]);
      this.phone("camera", [cal.height, cal.fov, cal.pitch, cal.roll, cal.yaw]);
      this.on = true; this.wantVideo = true; this.flush();
      addEventListener("devicemotion", this.onMot); addEventListener("deviceorientation", this.onOri);
      this.timer = setInterval(() => this.tick(), 1000);
      if (!cam.on) await cam.open();
      if (cam.on) this.startVideo(); else { this.vidErr = "no camera"; this.phone("note", ["no camera"]); }
      keepAwake(true); toast(cam.on ? "Recording the drive" : "Recording the drive without video (no camera)");
    } catch (e) { toast("Couldn't record: " + (e.message || e), 4000); if (this.on) await this.stop(); }
    finally { this.starting = false; this.ui(); }
  },
  async stop(why) {
    if (!this.on) return;
    this.on = false; clearInterval(this.timer); removeEventListener("devicemotion", this.onMot); removeEventListener("deviceorientation", this.onOri);
    await this.stopVideo();
    this.phone("end", [new Date().toISOString()]); this.meta.done = true; this.flush(); await this.q;
    if (cal.view !== "camera" && cam.on) cam.stop();                    // (it was only on for the recording)
    toast(why ? "Recording stopped: " + why : "Drive saved on this phone: More > Drive recordings", 4500);
    logMsg(`--- drive recorded: ${drvTime(this.meta.ms)}, ${this.meta.rows} rows, ${(this.meta.bytes / 1e6).toFixed(0)} MB${why ? " (stopped: " + why + ")" : ""} ---`);
    this.ui(); drvList();
  },
  async tick() {
    if (!this.on) return;
    this.ui(); this.flushN = (this.flushN || 0) + 1;
    if (this.flushN % 2 === 0) this.flush();
    if (this.flushN % 20 === 0 && navigator.storage && navigator.storage.estimate) { const e = await navigator.storage.estimate().catch(() => null); if (e && e.quota - e.usage < 150e6) { this.stop("the phone is nearly full"); return; } }
    // a new file every 10 minutes: one that's too big can't be saved from a phone
    if (this.mr && this.mr.state === "recording" && !this.segBusy && performance.now() - this.segT > this.partMs) { this.nextVideo("next part"); return; }
    // the camera was interrupted (a call, another app, the screen turned off): carry on in a new video file
    if (this.wantVideo && !this.segBusy && document.visibilityState === "visible" && !this.vidErr && (!this.mr || this.mr.state === "inactive")) this.nextVideo("the camera was interrupted");
  },

  // ---- the video, in one or more files (a new one after an interruption or when the phone is turned) ----
  startVideo() {
    if (typeof MediaRecorder === "undefined") { this.vidErr = "this browser can't record video"; this.phone("note", [this.vidErr]); return; }
    try {
      const type = ["video/mp4;codecs=avc1.640028", "video/mp4", "video/webm"].find(t => MediaRecorder.isTypeSupported(t)), seg = ++this.seg, kind = "video" + seg;
      const mr = this.mr = new MediaRecorder(cam.stream, Object.assign({ videoBitsPerSecond: 6e6, videoKeyFrameIntervalDuration: 2000 }, type ? { mimeType: type } : {})), id = this.id;
      const s = cam.stream.getVideoTracks()[0].getSettings ? cam.stream.getVideoTracks()[0].getSettings() : {};
      mr.onstart = () => this.phone("video", [seg, "start", s.width, s.height, screenAngle()]);
      mr.ondataavailable = e => { if (e.data && e.data.size && this.id === id) { if (!this.meta.videos[seg - 1]) this.meta.videos[seg - 1] = (mr.mimeType || type || "video/mp4").split(";")[0]; this.put(kind, e.data); } };
      mr.onerror = e => this.phone("note", ["video error " + ((e.error && e.error.name) || "")]);
      mr.start(2000); this.segT = performance.now(); this.watchFrames(seg);
    } catch (e) { this.vidErr = "the video didn't start: " + (e.message || e.name); this.phone("note", [this.vidErr.replace(/,/g, ";")]); logMsg("--- drive recording: " + this.vidErr + " ---"); }
  },
  stopVideo() {
    const mr = this.mr; this.mr = null;
    if (!mr || mr.state === "inactive") return Promise.resolve();
    return new Promise(ok => { const t = setTimeout(ok, 4000); mr.onstop = () => { clearTimeout(t); ok(); }; try { mr.stop(); } catch (e) { ok(); } });
  },
  async nextVideo(why) {
    if (this.segBusy || !this.on) return; this.segBusy = true;
    try {
      this.phone("note", [why]); await this.stopVideo();
      const tr = cam.stream && cam.stream.getVideoTracks()[0];
      if (!tr || tr.readyState !== "live") { cam.stop(true); await cam.open(); }
      if (this.on) { if (cam.on) this.startVideo(); else this.vidErr = cam.err || "the camera didn't come back"; }
    } finally { this.segBusy = false; }
  },
  watchFrames(seg) {                        // which video moment was seen when, once a second: to line it up with the rows later
    const vid = $("camVideo"); if (!("requestVideoFrameCallback" in HTMLVideoElement.prototype)) return;
    let n = 0; const tick = (now, m) => { if (!this.on || this.seg !== seg) return; if (n++ % 30 === 0) this.phone("frame", [seg, m.mediaTime, m.captureTime, m.presentedFrames], now); vid.requestVideoFrameCallback(tick); };
    vid.requestVideoFrameCallback(tick);
  },

  // ---- what goes in ----
  row(r, text, at) {                        // a flight computer row, as it came, plus when it arrived
    const f = S.fields.filter(n => n !== "phone_ms").join(",");
    if (f !== this.lastFields) { this.lastFields = f; this.buf.data.push("#FIELDS," + f + ",phone_ms"); }
    const body = text || "D," + S.fields.map((n, i) => n === "phone_ms" ? null : fin(r[i]) ? String(+r[i].toPrecision(10)) : "nan").filter(x => x !== null).join(",");
    this.buf.data.push(body + "," + at.toFixed(1)); this.meta.rows++;
  },
  message(t) { this.buf.data.push("# " + performance.now().toFixed(1) + " " + t); },
  phoneGps(p) { const c = p.coords; this.phone("gps", [c.latitude, c.longitude, c.accuracy, c.speed, c.heading, Date.now() - p.timestamp]); },
  onMot: e => { const a = e.accelerationIncludingGravity, g = e.rotationRate; if (a && a.x !== null) drec.phone("motion", [a.x, a.y, a.z, g && g.alpha, g && g.beta, g && g.gamma]); },
  onOri: e => { if (e.beta !== null) drec.phone("tilt", [e.alpha, e.beta, e.gamma, e.webkitCompassHeading, screenAngle()]); },

  ui() {
    const b = $("dvRec"), p = $("recPill"); b.classList.toggle("rec", this.on); b.textContent = this.starting ? "Starting..." : this.on ? "Stop recording" : "Record drive";
    p.style.display = this.on ? "" : "none";
    if (this.on) p.textContent = (this.vidErr ? "REC (no video) " : "REC ") + drvTime(performance.now() - this.meta.t0);
  },
};
const screenAngle = () => typeof window.orientation === "number" ? window.orientation : (screen.orientation && screen.orientation.angle) || 0;
const drvTime = ms => { const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(s % 60).padStart(2, "0"); };
addEventListener("orientationchange", () => { if (drec.on) { drec.phone("turned", [screenAngle()]); setTimeout(() => drec.on && drec.mr && drec.nextVideo("the phone was turned"), 700); } });
document.addEventListener("visibilitychange", () => { if (drec.on) { drec.phone("note", [document.visibilityState === "visible" ? "app in front again" : "app in the background"]); drec.flush(); } });

// ---------------------------------------------------------------- the list in More, and saving one
async function drvList() {
  const box = $("drvList"); let all = [];
  try { all = await drec.tx("drives", "readonly", s => s.getAll()); } catch (e) { box.textContent = "This browser can't keep recordings."; return; }
  box.textContent = "";
  if (!all.length) { const d = document.createElement("div"); d.className = "note"; d.style.margin = "0 0 8px"; d.textContent = "None yet. Drive tab > Record drive."; box.append(d); }
  for (const m of all.sort((a, b) => b.id - a.id)) {
    const live = drec.on && m.id === drec.id, b = document.createElement("button"); b.type = "button"; b.className = "destItem"; b.disabled = live; b.dataset.id = m.id;
    const t = document.createElement("b"), s = document.createElement("span"); t.textContent = new Date(m.id).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    s.textContent = `${drvTime(m.ms)}, ${(m.bytes / 1e6).toFixed(m.bytes < 1e7 ? 1 : 0)} MB, ${m.rows} rows` + (m.videos.length ? "" : ", no video") + (live ? ", recording now" : m.done ? "" : ", cut short");
    b.append(t, s); b.addEventListener("click", () => drvOpen(m)); box.append(b);
  }
  try { const e = await navigator.storage.estimate(); $("drvRoom").textContent = `Room for recordings in this browser: about ${((e.quota - e.usage) / 1e9).toFixed(1)} GB (an hour of video is about 3 GB).`; } catch (e) { $("drvRoom").textContent = ""; }
}
async function drvFiles(m) {                // the pieces put together: [{kind, file}]
  const d = new Date(m.id), p = n => String(n).padStart(2, "0"), base = `drive_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`, out = [];
  const get = (kind, name, type) => drec.tx("parts", "readonly", s => s.getAll(drec.parts(m.id, kind))).then(a => { if (a.length) out.push({ kind, file: new File(a, name, { type }) }); });
  for (let i = 0; i < m.videos.length; i++) { const ty = m.videos[i] || "video/mp4"; await get("video" + (i + 1), `${base}${m.videos.length > 1 ? "_part" + (i + 1) : ""}.${/webm/.test(ty) ? "webm" : "mp4"}`, ty); }
  await get("data", base + "_telemetry.csv", "text/csv"); await get("phone", base + "_phone.csv", "text/csv");
  return out;
}
function downloadFile(file) { const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = file.name; document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 60000); }
async function drvOpen(m) {                 // the files are made ready first: iOS only opens the share menu straight from a tap
  const box = $("drvBtns"), close = () => { $("drvModal").classList.remove("show"); box.textContent = ""; };
  $("drvTitle").textContent = "Drive of " + new Date(m.id).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  $("drvNote").textContent = "Getting it ready..."; box.textContent = ""; $("drvModal").classList.add("show");
  const btn = (label, fn, cls = "") => { const b = document.createElement("button"); b.type = "button"; b.className = "btn " + cls; b.textContent = label; b.addEventListener("click", fn); box.append(b); return b; };
  let files = []; try { files = await drvFiles(m); } catch (e) { $("drvNote").textContent = "Couldn't read it: " + (e.message || e.name); }
  const mb = f => (f.size / 1e6).toFixed(f.size < 1e7 ? 1 : 0) + " MB";
  const save = (list, share) => async () => {
    if (share && navigator.canShare && navigator.canShare({ files: list })) { try { await navigator.share({ files: list }); $("drvNote").textContent = "Passed on to the share menu. Check that it's really there before you delete it here."; return; } catch (e) { if (e.name === "AbortError") return; } }
    list.forEach((f, i) => setTimeout(() => downloadFile(f), i * 800)); $("drvNote").textContent = "Saving as a download. Look in the Files app, and check it's there before you delete it here.";
  };
  if (files.length) {
    $("drvNote").textContent = "The video goes to Photos or Files, the two data files to Files. They show where you drove: don't put them on your public GitHub page.";
    const vids = files.filter(f => /^video/.test(f.kind)), data = files.filter(f => !/^video/.test(f.kind)).map(f => f.file);
    vids.forEach((f, i) => btn(`Save the video${vids.length > 1 ? " part " + (i + 1) : ""} (${mb(f.file)})`, save([f.file], true), "primary"));
    if (data.length) btn(`Save the data (${mb({ size: data.reduce((a, f) => a + f.size, 0) })})`, save(data, true), "primary");
    btn("Save all as downloads instead", save(files.map(f => f.file), false));
    const tel = files.find(f => f.kind === "data"); if (tel && m.rows) btn("Replay it here", async () => { const t = await tel.file.text(); close(); startReplay(tel.file.name, t); showView("flight"); });
  }
  btn("Delete it", async () => { close(); if (!await ask("Delete this drive?", "The video and the data are removed from this phone. Save them first if you want to keep them.", "Delete")) return;
    for (const k of ["data", "phone", ...m.videos.map((_, i) => "video" + (i + 1))]) await drec.tx("parts", "readwrite", s => s.delete(drec.parts(m.id, k))); await drec.tx("drives", "readwrite", s => s.delete(m.id)); drvList(); toast("Deleted"); });
  btn("Close", close);
}
