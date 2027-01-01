"use strict";
// =====================================================================================
// Map: Leaflet with saved tiles, render distance, the tracks, ground station, smooth follow
// =====================================================================================
const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/";
const MAP_STYLES = {
  clarity: { name: "Satellite", url: "https://clarity.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?blankTile=false", maxNative: 19, light: false, bg: "#20232a",
             attr: "Imagery © Esri, Maxar, Earthstar Geographics" },
  satellite: { name: "Satellite (newest)", url: ESRI + "World_Imagery/MapServer/tile/{z}/{y}/{x}?blankTile=false", maxNative: 19, light: false, bg: "#20232a",
               attr: "Imagery © Esri, Maxar, Earthstar Geographics" },
  streets: { name: "Streets", url: ESRI + "World_Street_Map/MapServer/tile/{z}/{y}/{x}?blankTile=false", maxNative: 19, light: true, bg: "#f3f1ec",
             attr: "Tiles © Esri: Esri, HERE, Garmin, USGS, © OpenStreetMap" },
  osm: { name: "OpenStreetMap", url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png", maxNative: 19, light: true, bg: "#f2efe9", ringCap: 1, noBulk: true,
         attr: "© OpenStreetMap contributors" },
};
const RENDER = [[0, "Screen only"], [1, "+1 tile around"], [2, "+2 tiles"], [4, "+4 tiles"]];

// tiles kept on the phone (IndexedDB), so a launch site looked at once works without signal
const tileStore = {
  db: null,
  open() {
    if (this.db || !window.indexedDB) return Promise.resolve(this.db);
    return new Promise(res => {
      const rq = indexedDB.open("rocket_tiles", 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore("t");
      rq.onsuccess = () => { this.db = rq.result; res(this.db); };
      rq.onerror = () => res(null);
    });
  },
  async get(k) { const db = await this.open(); if (!db) return null; return new Promise(res => { try { const g = db.transaction("t").objectStore("t").get(k); g.onsuccess = () => res(g.result || null); g.onerror = () => res(null); } catch (e) { res(null); } }); },
  async put(k, blob) { const db = await this.open(); if (!db) return; try { db.transaction("t", "readwrite").objectStore("t").put(blob, k); } catch (e) {} },
  async clear() { const db = await this.open(); if (!db) return; return new Promise(res => { const t = db.transaction("t", "readwrite"); t.objectStore("t").clear(); t.oncomplete = res; t.onerror = res; }); },
};
async function fetchTile(style, z, x, y) {   // saved copy, else the internet (saved for next time); null if neither
  const key = `${style}/${z}/${x}/${y}`;
  const saved = await tileStore.get(key);
  if (saved) return saved;
  const url = MAP_STYLES[style].url.replace("{z}", z).replace("{x}", x).replace("{y}", y);
  const r = await fetch(url, { mode: "cors" });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const b = await r.blob();
  if (!/^image\//.test(b.type)) throw new Error("not a picture");
  tileStore.put(key, b);
  return b;
}
let SavedTiles = null;
function makeTileClass() {
  SavedTiles = L.TileLayer.extend({
    options: { edgeBufferTiles: 1, styleKey: "clarity" },
    _getTiledPixelBounds(center) {            // render distance: load tiles past the edges of the screen too
      const b = L.TileLayer.prototype._getTiledPixelBounds.call(this, center);
      const e = this.options.edgeBufferTiles * this.getTileSize().x;
      return new L.Bounds(b.min.subtract([e, e]), b.max.add([e, e]));
    },
    createTile(coords, done) {
      const img = document.createElement("img");
      img.alt = ""; img.setAttribute("role", "presentation");
      const z = this._getZoomForUrl();
      fetchTile(this.options.styleKey, z, coords.x, coords.y).then(blob => {
        const u = URL.createObjectURL(blob);
        img.onload = () => { URL.revokeObjectURL(u); done(null, img); };
        img.onerror = e => { URL.revokeObjectURL(u); done(e, img); };
        img.src = u;
      }).catch(() => {                          // no copy and the server won't share it: a plain picture (not saved)
        img.onload = () => done(null, img);
        img.onerror = e => done(e, img);
        img.src = this.getTileUrl(coords);
      });
      return img;
    },
  });
}

const mapView = {
  map: null, base: null, under: null, style: store.get("mapStyle", "clarity"), follow: store.get("mapFollow", "smooth"),
  ring: store.get("mapRing", 1), placing: false, gs: store.get("gs", null), started: false, gpsDirty: false,
  motion: null, rate: 1, cam: null, glideT: 0, programmatic: false,
  start() {
    if (this.started || !window.L) return;
    this.started = true;
    makeTileClass();
    const m = this.map = L.map("map", { zoomControl: false, preferCanvas: true, attributionControl: true, zoomSnap: 0.25, maxZoom: 21, tapHold: true });
    m.setView([40, -105.27], 3);
    L.control.zoom({ position: "bottomleft" }).addTo(m);
    this.routeCase = L.polyline([], { color: "#0b2a66", weight: 9, opacity: 0.9, interactive: false }).addTo(m);
    this.routeLine = L.polyline([], { color: "#3e82f7", weight: 6, opacity: 0.95, interactive: false }).addTo(m);
    this.destMarker = L.marker([0, 0], { icon: L.divIcon({ className: "", html: '<svg width="26" height="34" viewBox="0 0 26 34"><path d="M13 33C13 33 2 19 2 12a11 11 0 0 1 22 0c0 7-11 21-11 21z" fill="#ff4d4d" stroke="#000" stroke-width="1.5"/><circle cx="13" cy="12" r="4" fill="#fff"/></svg>', iconSize: [26, 34], iconAnchor: [13, 33] }) });
    this.routeVer = -1;
    this.track = L.polyline([], { color: "#ff3b3b", weight: 3 }).addTo(m);
    this.drLine = L.polyline([], { color: "#9085e9", weight: 2.5, dashArray: "6 6" }).addTo(m);
    this.drGpsLayer = L.layerGroup().addTo(m); this.drGpsN = -1;
    this.drCircle = L.circle([0, 0], { radius: 1, color: "#9085e9", weight: 1.5, dashArray: "4 5", fillColor: "#9085e9", fillOpacity: 0.08, interactive: false });
    this.gpsLayer = L.layerGroup().addTo(m);
    this.gsLine = L.polyline([], { color: "#4dd0e1", weight: 2, dashArray: "2 6" }).addTo(m);
    this.home = L.marker([0, 0], { icon: L.divIcon({ className: "", html: '<svg width="18" height="16" viewBox="0 0 18 16"><path d="M9 1L17 15H1z" fill="#7bd88f" stroke="#000" stroke-width="1.5"/></svg>', iconSize: [18, 16], iconAnchor: [9, 10] }) });
    this.gsMarker = L.marker([0, 0], { icon: L.divIcon({ className: "", html: '<div style="width:16px;height:16px;background:#4dd0e1;border:2px solid #000;border-radius:3px"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }) });
    this.here = L.circleMarker([0, 0], { radius: 9, color: "#000", weight: 2, fillColor: "#ffd166", fillOpacity: 1 });
    m.on("dragstart", () => this.setFollow("off"));
    m.on("click", e => {
      if (this.placing) { this.placing = false; $("map").style.cursor = ""; setGroundStation([e.latlng.lat, e.latlng.lng], "tapped on the map"); }
      else if (navi.picking) { navi.picking = false; navi.setDest({ lat: e.latlng.lat, lon: e.latlng.lng, name: `${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}` }, "tapped on the map"); }
    });
    m.on("contextmenu", async e => {       // press and hold: a destination here?
      const ll = [e.latlng.lat, e.latlng.lng];
      if (await ask("Go here?", `Set ${ll[0].toFixed(5)}, ${ll[1].toFixed(5)} as the destination?`, "Set destination"))
        navi.setDest({ lat: ll[0], lon: ll[1], name: `${ll[0].toFixed(5)}, ${ll[1].toFixed(5)}` }, "pressed on the map");
    });
    m.on("move zoom", () => this.info());
    this.applyStyle(this.style);
    this.showGs();
    for (const [k, s] of Object.entries(MAP_STYLES)) $("mapStyle").add(new Option(s.name, k));
    $("mapStyle").value = this.style;
    for (const [n, lb] of RENDER) $("mapRender").add(new Option("Render: " + lb, n));
    $("mapRender").value = this.ring;
    $("mapFollow").value = this.follow;
  },
  applyStyle(key) {
    if (!MAP_STYLES[key]) key = "clarity";
    this.style = key; store.set("mapStyle", key);
    const st = MAP_STYLES[key], m = this.map;
    if (this.base) m.removeLayer(this.base);
    if (this.under) m.removeLayer(this.under);
    const ring = Math.min(this.ring, st.ringCap ?? 8);
    // a coarser copy underneath: shows at once, and fills places with no close-up photos
    this.under = new SavedTiles(st.url, { styleKey: key, maxNativeZoom: Math.max(2, st.maxNative - 3), maxZoom: 21, edgeBufferTiles: 0, zIndex: 1, attribution: "" }).addTo(m);
    this.base = new SavedTiles(st.url, { styleKey: key, maxNativeZoom: st.maxNative, maxZoom: 21, edgeBufferTiles: ring, zIndex: 2, attribution: st.attr }).addTo(m);
    $("map").style.background = st.bg;
    $("mapInfo").classList.toggle("light", st.light);
  },
  setRing(n) { this.ring = n; store.set("mapRing", n); this.applyStyle(this.style); },
  setFollow(mode) { this.follow = mode; store.set("mapFollow", mode); $("mapFollow").value = mode; this.cam = null; },
  clear() { if (!this.started) return; this.track.setLatLngs([]); this.drLine.setLatLngs([]); this.gpsLayer.clearLayers(); this.drGpsLayer.clearLayers(); this.drGpsN = -1; this.motion = null; if (this.map.hasLayer(this.drCircle)) this.map.removeLayer(this.drCircle); },
  // ---- what's drawn: called a few times a second ----
  update() {
    if (!this.started) return;
    if (this.routeVer !== navi.ver) {
      this.routeVer = navi.ver;
      const pts = navi.route ? navi.route.pts : [];
      this.routeLine.setLatLngs(pts); this.routeCase.setLatLngs(pts);
      if (navi.dest) { this.destMarker.setLatLng([navi.dest.lat, navi.dest.lon]); if (!this.map.hasLayer(this.destMarker)) this.destMarker.addTo(this.map); }
      else if (this.map.hasLayer(this.destMarker)) this.map.removeLayer(this.destMarker);
    }
    this.track.setLatLngs(S.track);
    const dr = []; let seg = [];
    for (const pt of S.dr) { if (pt) seg.push(pt); else if (seg.length) { dr.push(seg); seg = []; } }
    if (seg.length) dr.push(seg);
    this.drLine.setLatLngs(dr);
    if (S.drGps.length !== this.drGpsN) {
      this.drGpsN = S.drGps.length; this.drGpsLayer.clearLayers();
      for (const g of S.drGps.slice(-300)) L.circleMarker(g, { radius: 4, weight: 2, color: "#fff", fillColor: "#9085e9", fillOpacity: 1, interactive: false }).addTo(this.drGpsLayer);
    }
    const drEnd = drm.flt.on && seg.length ? seg[seg.length - 1] : null;
    if (drEnd) {
      this.drCircle.setLatLng(drEnd); this.drCircle.setRadius(Math.max(2, DR_CIRCLE * drm.flt.sigH()));
      if (!this.map.hasLayer(this.drCircle)) this.drCircle.addTo(this.map);
    } else if (this.map.hasLayer(this.drCircle)) this.map.removeLayer(this.drCircle);
    if (this.gpsDirty) {
      this.gpsDirty = false;
      this.gpsLayer.clearLayers();
      for (const g of S.gps.slice(-400)) L.circleMarker(g, { radius: 3, weight: 1, color: "#143060", fillColor: "#50a0ff", fillOpacity: 0.9 }).addTo(this.gpsLayer);
    }
    const r = S.latest, here = r && rowPosition(r) ? rowPosition(r).slice(0, 2) : S.gps.length ? S.gps[S.gps.length - 1] : null;
    if (here) {
      this.here.setLatLng(here); if (!this.map.hasLayer(this.here)) this.here.addTo(this.map);
      if (!this.viewSet) { this.viewSet = true; this.map.setView(here, 17.5); }
      if (this.follow === "view") {
        const b = this.map.getBounds(), pad = 0.25, la = b.getNorth() - b.getSouth(), lo = b.getEast() - b.getWest();
        if (here[0] < b.getSouth() + la * pad || here[0] > b.getNorth() - la * pad || here[1] < b.getWest() + lo * pad || here[1] > b.getEast() - lo * pad)
          this.map.panTo(here, { animate: true, duration: 0.4 });
      }
    }
    if (S.homeLL && fin(S.homeLL[0])) { this.home.setLatLng(S.homeLL); if (!this.map.hasLayer(this.home)) this.home.addTo(this.map); }
    if (this.gs && here) this.gsLine.setLatLngs([this.gs, here]); else this.gsLine.setLatLngs([]);
    this.hereLL = here;
    this.info();
  },
  info() {
    if (!this.started) return;
    if (this.placing) { $("mapInfo").textContent = "Tap where the ground station is"; return; }
    if (navi.picking) { $("mapInfo").textContent = "Tap the destination"; return; }
    const b = this.map.getBounds(), c = this.map.getCenter();
    const wide = b.getEast() - b.getWest();
    let t = "view " + fmtDist(wide * 111320 * Math.cos(c.lat * D2R)) + " wide";
    if (this.gs && this.hereLL) { const [d, br] = distanceBearing(this.gs[0], this.gs[1], this.hereLL[0], this.hereLL[1]); t += "  |  rocket " + fmtDist(d) + " from the GS, " + br.toFixed(0) + "°"; }
    if (S.latest && (v(S.latest, "nav_flags", 0) & NAV.GPS_OFF)) t += "  |  GPS CUTOUT ON";
    if (drm.flt.on && S.latest) t += "  |  purple (" + (drm.gpsEvery ? "GPS every " + drm.gpsEvery + " s" : "no GPS") + "): " + fmtDist(drm.gap(S.latest)) + " off";
    if (tilesSaving) t += "  |  saving map: " + tilesSaving;
    if (navi.dest) { const [dl, ds] = navi.remaining(); t += "  |  " + (navi.arrived ? "arrived" : navi.route ? "destination: " + navDist(dl) + ", " + navDur(ds) : navi.fetching ? "finding a route..." : "destination set" + (navi.err ? ": " + navi.err : "")); }
    $("mapInfo").textContent = t;
  },
  showGs() {
    if (!this.started) return;
    if (this.gs) { this.gsMarker.setLatLng(this.gs); if (!this.map.hasLayer(this.gsMarker)) this.gsMarker.addTo(this.map); }
    else if (this.map.hasLayer(this.gsMarker)) this.map.removeLayer(this.gsMarker);
  },
  fit() {
    const pts = S.gps.length ? S.gps : S.track;
    if (!pts.length) return;
    this.setFollow("off");
    this.map.fitBounds(L.latLngBounds(pts).pad(0.2), { maxZoom: 19 });
  },
  // ---- Smooth follow: predict where the rocket is now from its last position and velocity, and glide
  // there like a spring that also matches its speed (as telemetry_viewer.py does) ----
  noteMotion(r) {
    const at = rowPosition(r), t = v(r, "t_ms") / 1000; if (!at) return;
    const [la, lo, from] = at;
    let ve = v(r, "vel_e"), vn = v(r, "vel_n");
    if (from === "gps") {
      const sp = v(r, "gps_speed"), co = v(r, "gps_course") * D2R; ve = sp * Math.sin(co); vn = sp * Math.cos(co);
      if (!fin(ve) && pose.src === "fc") { ve = pose.ve; vn = pose.vn; }          // (compact rows have no speed: see pose.fromRow)
    }
    if (!fin(t) || Math.abs(la) > 85) return;
    const now = rowWall(t) / 1000, P = L && L.CRS ? L.CRS.EPSG3857.project(L.latLng(la, lo)) : null;
    if (!P) return;
    const k = 1 / Math.cos(la * D2R);
    let m = this.motion;
    if (m && !(t - m.t >= 0 && t - m.t < 30)) m = null;
    if (m) { const dtw = now - m.wall, dtd = t - m.t; if (dtw > 0.02) this.rate += 0.3 * (Math.min(dtd / dtw, 100) - this.rate); }
    let vel;
    if (fin(ve) && fin(vn)) vel = [ve * k, vn * k];
    else if (m && t - m.t > 0.05) vel = [0.5 * m.v[0] + 0.5 * (P.x - m.p[0]) / (t - m.t), 0.5 * m.v[1] + 0.5 * (P.y - m.p[1]) / (t - m.t)];
    else vel = m ? m.v : [0, 0];
    this.motion = { p: [P.x, P.y], v: vel, wall: now, t };
  },
  glide() {
    const now = performance.now() / 1000, dt = Math.min(0.1, now - (this.glideT || now));
    this.glideT = now;
    if (this.follow !== "smooth" || !this.viewSet || !this.motion || currentView !== "map") { this.cam = null; return; }
    const m = this.motion, age = now - m.wall, lead = Math.min(age, 0.75) * this.rate;
    const px = m.p[0] + m.v[0] * lead, py = m.p[1] + m.v[1] * lead;
    const pvx = age > 0.75 ? 0 : m.v[0] * this.rate, pvy = age > 0.75 ? 0 : m.v[1] * this.rate;
    const ctr = L.CRS.EPSG3857.project(this.map.getCenter());
    const b = this.map.getBounds(), width = Math.abs(L.CRS.EPSG3857.project(b.getNorthEast()).x - L.CRS.EPSG3857.project(b.getSouthWest()).x);
    if (!this.cam || Math.hypot(ctr.x - this.cam[0], ctr.y - this.cam[1]) > width * 0.02) this.cam = [ctr.x, ctr.y, 0, 0];
    const c = this.cam, ex = px - c[0], ey = py - c[1];
    if (Math.hypot(ex, ey) > width * 2.5) { c[0] = px; c[1] = py; c[2] = pvx; c[3] = pvy; }
    else {
      const w = 2.2;
      c[2] += (w * w * ex + 2 * w * (pvx - c[2])) * dt; c[3] += (w * w * ey + 2 * w * (pvy - c[3])) * dt;
      c[0] += c[2] * dt; c[1] += c[3] * dt;
    }
    this.map.setView(L.CRS.EPSG3857.unproject(L.point(c[0], c[1])), this.map.getZoom(), { animate: false });
  },
};

// ---- ground station ----
function setGroundStation(ll, how) {
  mapView.gs = ll; store.set("gs", ll);
  mapView.showGs(); mapView.update(); updateGsText();
  if (ll) { logMsg(`--- ground station placed at ${ll[0].toFixed(6)}, ${ll[1].toFixed(6)} (${how}) ---`); toast("Ground station placed (" + how + ")"); }
}
function updateGsText() {
  const g = mapView.gs;
  $("gsText").textContent = g ? `At ${g[0].toFixed(6)}, ${g[1].toFixed(6)}. Rocket distance and direction show on Flight and Map.` : "Not placed yet.";
}
function rocketPosition() {
  const r = S.latest;
  if (r) {
    if (v(r, "gps_fix", 0) > 0 && fin(v(r, "gps_lat")) && v(r, "gps_lat") !== 0) return [v(r, "gps_lat"), v(r, "gps_lon"), "GPS fix"];
    if (fin(v(r, "nav_lat"))) return [v(r, "nav_lat"), v(r, "nav_lon"), "navigation filter"];
  }
  return S.gps.length ? [...S.gps[S.gps.length - 1], "last GPS fix"] : null;
}
let tilesSaving = "";
async function saveAreaOffline() {
  const m = mapView.map, st = MAP_STYLES[mapView.style];
  if (!m) return;
  if (st.noBulk) { toast("OpenStreetMap's rules don't allow saving areas in bulk: switch to Satellite or Streets", 4000); return; }
  const b = m.getBounds().pad(0.15), z0 = Math.max(2, Math.floor(m.getZoom()) - 3), z1 = Math.min(st.maxNative, Math.floor(m.getZoom()) + 1);
  const list = [];
  for (let z = z0; z <= z1; z++) {
    const n = 2 ** z, tx = lon => Math.floor((lon + 180) / 360 * n), ty = lat => Math.floor((1 - Math.log(Math.tan(lat * D2R) + 1 / Math.cos(lat * D2R)) / Math.PI) / 2 * n);
    for (let x = tx(b.getWest()); x <= tx(b.getEast()); x++) for (let y = ty(b.getNorth()); y <= ty(b.getSouth()); y++) list.push([z, x, y]);
  }
  if (list.length > 1500) { toast(`That's ${list.length} map pieces: zoom in a little first (at most 1500)`, 4000); return; }
  if (!await ask("Save this area offline?", `So the map works at the launch site without phone signal: ${list.length} map pieces (about ${Math.max(1, list.length * 0.02).toFixed(0)} MB), zoom levels ${z0} to ${z1}. Do it at home on Wi-Fi.`, "Save")) return;
  let done = 0, failed = 0;
  const work = list.slice();
  const worker = async () => { while (work.length) { const [z, x, y] = work.pop(); try { await fetchTile(mapView.style, z, x, y); } catch (e) { failed++; } done++; tilesSaving = `${done} / ${list.length}`; } };
  await Promise.all([worker(), worker(), worker(), worker()]);
  tilesSaving = ""; mapView.info();
  toast(`Saved ${done - failed} map pieces` + (failed ? ` (${failed} not available)` : "") + ": this area now works without signal", 4000);
}
