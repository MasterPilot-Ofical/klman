"use strict";
// =====================================================================================
// DRIVE: a destination, a route to it, and the route drawn ahead of the car on the camera
// picture (or on a drawn "chase" view), the way a Tesla shows its navigation path.
//   navi  - destination (search / tap on the map), route (OSRM), progress along it, rerouting
//   pose  - where the car is and which way it points: from the flight computer's rows (position,
//           speed, and the gyro turned into a turn rate about straight up), else the phone's GPS
//   cam   - the phone's rear camera and its tilt sensor
//   drawDrive() - projects the route onto the picture (a pinhole camera over a flat road)
// =====================================================================================
const ROUTERS = [                          // OSRM servers (free, OpenStreetMap roads, car profile)
  "https://routing.openstreetmap.de/routed-car/route/v1/driving/",
  "https://router.project-osrm.org/route/v1/driving/",
];
const GEOCODER = "https://nominatim.openstreetmap.org/search";
const wrapPi = a => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };

// metres <-> latitude/longitude near a point (accurate to a few cm over a few km)
function localFrame(lat0, lon0) {
  const [M, Nr] = radii(lat0), kx = Nr * Math.cos(lat0 * D2R) * D2R, ky = M * D2R;
  return { en: (lat, lon) => [(lon - lon0) * kx, (lat - lat0) * ky], ll: (e, n) => [lat0 + n / ky, lon0 + e / kx] };
}

// ---------------------------------------------------------------- distances and times, as text
function navDist(m) {                      // "0.3 mi" / "450 ft" / "1.2 km" / "300 m"
  if (!fin(m)) return "--";
  if (units === "ft") {
    const mi = m / 1609.344;
    if (mi >= 0.1) return (mi >= 10 ? mi.toFixed(0) : mi.toFixed(1)) + " mi";
    return Math.max(0, Math.round(m / 0.3048 / 50) * 50) + " ft";
  }
  if (m >= 1000) return (m >= 10000 ? (m / 1000).toFixed(0) : (m / 1000).toFixed(1)) + " km";
  return Math.max(0, Math.round(m / 10) * 10) + " m";
}
function navSpeed(ms) { return !fin(ms) ? ["--", ""] : units === "ft" ? [Math.round(ms * 2.23694), "mph"] : [Math.round(ms * 3.6), "km/h"]; }
function navDur(s) { if (!fin(s)) return "--"; const m = Math.round(s / 60); return m < 60 ? m + " min" : Math.floor(m / 60) + " h " + (m % 60) + " min"; }

// ---------------------------------------------------------------- turn instructions (OSRM steps)
const ORD = n => n + (n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th");
function stepText(st) {
  const onto = st.name ? " onto " + st.name : "", mod = st.modifier || "", side = /left/.test(mod) ? "left" : /right/.test(mod) ? "right" : "";
  const turnWord = mod === "straight" ? "Continue straight" : mod === "uturn" ? "Make a U-turn" :
    "Turn " + (mod.startsWith("slight") ? "slightly " : mod.startsWith("sharp") ? "sharp " : "") + side;
  switch (st.type) {
    case "depart": return "Head " + (st.dir || "") + (st.name ? " on " + st.name : "");
    case "arrive": return "Arrive at the destination" + (side ? ", on the " + side : "");
    case "merge": return "Merge " + (side || "") + onto;
    case "on ramp": return "Take the ramp" + (side ? " on the " + side : "") + (st.name ? " to " + st.name : "");
    case "off ramp": return "Take the exit" + (side ? " on the " + side : "") + (st.name ? ": " + st.name : "");
    case "fork": return "Keep " + (side || "straight") + " at the fork" + onto;
    case "end of road": return "At the end of the road, turn " + (side || "") + onto;
    case "roundabout": case "rotary": return "At the roundabout, take the " + ORD(st.exit || 1) + " exit" + onto;
    case "roundabout turn": return "At the roundabout, turn " + (side || "") + onto;
    case "exit roundabout": case "exit rotary": return "Leave the roundabout" + onto;
    case "new name": case "continue": return (mod === "straight" || !side ? "Continue" : "Keep " + side) + onto;
    case "notification": return "Continue" + onto;
    default: return turnWord + onto;
  }
}
function arrowSvg(st) {                    // the arrow in the top card
  const mod = st ? st.modifier || "straight" : "straight", type = st ? st.type : "";
  const P = 'fill="none" stroke="#fff" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"';
  if (type === "arrive") return `<svg viewBox="0 0 40 40"><path ${P} d="M12 35V6"/><path d="M12 6h17l-4 6 4 6H12z" fill="#fff"/></svg>`;
  if (/roundabout|rotary/.test(type)) return `<svg viewBox="0 0 40 40"><circle cx="20" cy="18" r="7" ${P}/><path ${P} d="M20 35V25M26 13l6-6M27 6h5v5"/></svg>`;
  const paths = {
    straight: "M20 35V7M12 15l8-8 8 8",
    "slight right": "M15 35V22l11-12M19 9h8v8", "slight left": "M25 35V22L14 10M21 9h-8v8",
    right: "M13 35V20a6 6 0 0 1 6-6h13M26 8l6 6-6 6", left: "M27 35V20a6 6 0 0 0-6-6H8M14 8l-6 6 6 6",
    "sharp right": "M13 35V14l14 14M28 20v8h-8", "sharp left": "M27 35V14L13 28M12 20v8h8",
    uturn: "M26 35V15a7 7 0 0 0-14 0v10M6 20l6 6 6-6",
  };
  return `<svg viewBox="0 0 40 40"><path ${P} d="${paths[mod] || paths.straight}"/></svg>`;
}

// ---------------------------------------------------------------- navigation
const navi = {
  dest: store.get("navDest", null),        // {lat, lon, name}
  route: null,                             // {pts, cum, steps, dist, dur, scale}
  ver: 0,                                  // bumps when the route or destination changes (the map redraws)
  idx: 0, along: 0, off: 0, offSide: 0, lane: 0, offSince: 0, onRoute: false, arrived: false,
  fetching: false, lastFetch: -1e9, err: "", picking: false,
  setDest(d, how) {
    this.dest = d; store.set("navDest", d); this.route = null; this.arrived = false; this.err = ""; this.ver++;
    if (d) { logMsg(`--- destination: ${d.name || d.lat.toFixed(5) + ", " + d.lon.toFixed(5)} (${how}) ---`); toast("Destination set: " + (d.name || "map point").split(",")[0]); this.fetchRoute("new destination"); }
    else toast("Destination cleared");
    mapView.update(); driveHud(true);
  },
  async fetchRoute(why) {
    const p = pose.now();
    if (!this.dest || this.fetching) return;
    if (!p) { this.err = "waiting for a position (the flight computer or the phone's GPS)"; return; }
    this.fetching = true; this.lastFetch = performance.now(); this.err = "";
    const coords = `${p.lon.toFixed(6)},${p.lat.toFixed(6)};${this.dest.lon.toFixed(6)},${this.dest.lat.toFixed(6)}`;
    let q = "?overview=full&geometries=geojson&steps=true&alternatives=false";
    if (p.speed > 2 && fin(p.h)) q += `&bearings=${Math.round(((p.h * R2D) % 360 + 360) % 360)},60;`;   // the way it's pointing
    let lastErr = null;
    for (const base of ROUTERS) {
      try {
        const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 12000);
        const res = await fetch(base + coords + q, { signal: ctl.signal });
        clearTimeout(timer);
        const j = await res.json();
        if (j.code !== "Ok" || !j.routes || !j.routes.length) throw new Error(j.message || j.code || ("HTTP " + res.status));
        this.useRoute(j.routes[0], why);
        this.fetching = false;
        return;
      } catch (e) { lastErr = e; }
    }
    this.fetching = false;
    this.err = "couldn't get a route (" + (lastErr && lastErr.name === "AbortError" ? "no answer" : lastErr ? lastErr.message : "?") + "): no internet?";
    toast("Couldn't get a route: " + this.err.replace(/^couldn't get a route /, ""), 4000);
  },
  useRoute(rt, why) {
    const pts = rt.geometry.coordinates.map(c => [c[1], c[0]]);
    if (pts.length < 2) throw new Error("empty route");
    const f = localFrame(pts[0][0], pts[0][1]), cum = [0];
    for (let i = 1; i < pts.length; i++) {
      const a = f.en(...pts[i - 1]), b = f.en(...pts[i]);
      cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    const total = cum[cum.length - 1], scale = rt.distance > 0 ? total / rt.distance : 1;
    const steps = []; let s = 0;
    for (const leg of rt.legs) for (const st of leg.steps) {
      const m = st.maneuver || {};
      const b = fin(m.bearing_after) ? m.bearing_after : 0;
      steps.push({ s: s * scale, type: m.type, modifier: m.modifier, exit: m.exit, name: st.name || st.ref || "", dist: st.distance, dur: st.duration,
                   dir: ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"][Math.round(b / 45) % 8] });
      s += st.distance;
    }
    this.route = { pts, cum, steps, dist: total, dur: rt.duration, t: performance.now() };
    this.idx = 0; this.along = 0; this.offSince = 0; this.arrived = false; this.ver++;
    this.progress(true);
    logMsg(`--- route${why ? " (" + why + ")" : ""}: ${navDist(total)}, about ${navDur(rt.duration)} ---`);
    mapView.update();
  },
  // where the car is along the route (m from its start), how far off it, and the next turn
  progress(full) {
    const r = this.route, p = pose.now();
    if (!r || !p) return;
    const f = localFrame(p.lat, p.lon), n = r.pts.length;
    let best = Infinity, bi = this.idx, bt = 0, side = 0;
    const lo = full ? 0 : Math.max(0, this.idx - 10), hi = full ? n - 1 : Math.min(n - 1, this.idx + 200);
    for (let i = lo; i < hi; i++) {
      const a = f.en(...r.pts[i]), b = f.en(...r.pts[i + 1]);
      const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1e-9;
      const t = Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / L2));
      const px = a[0] + t * dx, py = a[1] + t * dy, d = Math.hypot(px, py);
      // (a point on a segment pointing the other way than the car counts as further away: the road
      // back, right next to it)
      const segH = Math.atan2(dx, dy), pen = p.speed > 3 && fin(p.h) && Math.abs(wrapPi(segH - p.h)) > 2.2 ? 25 : 0;
      if (d + pen < best) { best = d + pen; bi = i; bt = t; side = (px * dy - py * dx) / Math.sqrt(L2) > 0 ? -1 : 1; this.off = d; }
    }
    if (!full && best > 60) return this.progress(true);
    this.idx = bi; this.along = r.cum[bi] + bt * (r.cum[bi + 1] - r.cum[bi]);
    this.offSide = side * this.off;        // + : the car is right of the route line
    // the car's sideways place on the road (its lane), kept smooth: the path on the picture is drawn there
    if (this.off < 8 && p.speed > 2) this.lane += 0.02 * (Math.max(-4, Math.min(4, this.offSide)) - this.lane);
    const now = performance.now();
    this.onRoute = this.off < 30 + Math.min(20, 2 * (fin(p.acc) ? p.acc : 5));
    if (this.onRoute) this.offSince = 0; else if (!this.offSince) this.offSince = now;
    if (!this.arrived && r.dist - this.along < 25 && this.off < 40) { this.arrived = true; logMsg("--- arrived at the destination ---"); toast("You have arrived", 4000); }
    if (!this.arrived && this.offSince && now - this.offSince > 5000 && p.speed > 1.5 && now - this.lastFetch > 10000) {
      logMsg(`--- off the route (${Math.round(this.off)} m): a new route ---`);
      this.fetchRoute("off the route");
    }
  },
  next() {                                 // [the next maneuver, m to it]
    const r = this.route; if (!r) return [null, NaN];
    for (const st of r.steps) if (st.s > this.along + 3 && st.type !== "depart") return [st, st.s - this.along];
    return [r.steps[r.steps.length - 1], r.dist - this.along];
  },
  remaining() {                            // [m, s] to the destination
    const r = this.route; if (!r) return [NaN, NaN];
    const left = Math.max(0, r.dist - this.along);
    let sec = 0;
    for (let i = 0; i < r.steps.length; i++) {
      const st = r.steps[i], end = i + 1 < r.steps.length ? r.steps[i + 1].s : r.dist, len = Math.max(1, end - st.s);
      if (end <= this.along) continue;
      sec += st.dur * Math.min(1, (end - Math.max(st.s, this.along)) / len);
    }
    return [left, sec];
  },
  tick() {                                 // a few times a second
    if (!this.dest) return;
    if (!this.route && !this.fetching && pose.now() && performance.now() - this.lastFetch > 15000) this.fetchRoute("");
    this.progress(false);
  },
};
