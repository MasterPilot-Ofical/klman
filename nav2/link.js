"use strict";
// =====================================================================================
// How the data gets here: the flight computer's clock on the phone's clock, and the link check
// =====================================================================================
// The flight computer's clock against this phone's (performance.now()). Rows arrive late by a varying amount;
// the smallest (arrival - t_ms) of the last minute is the offset, so a row held up on the way still gets its
// true time. Only for live data: a replay runs on its own clock.
const fcClock = {
  b: [],                                    // [[start of 5 s, smallest arrival - t_ms in them], ...]
  reset() { this.b = []; },
  note(at, tMs) {
    const d = at - tMs; if (!fin(d)) return;
    const q = this.b, last = q[q.length - 1];
    if (last && at - last[0] < 5000) last[1] = Math.min(last[1], d);
    else { q.push([at, d]); if (q.length > 12) q.shift(); }
  },
  offset() { return this.b.length ? Math.min(...this.b.map(x => x[1])) : NaN; },
  toPhone(tMs) { return tMs + this.offset(); },           // ms on the phone's clock
};
// when this row was true, on the phone's clock (ms)
function rowWall(t) {
  const now = performance.now();
  if (!bt.connected || replay.on || demo.on) return now;
  const w = fcClock.toPhone(t * 1000);
  return fin(w) ? Math.min(now, w) : now;
}

const link = {
  rows: [], gs: null, skipped: 0, skippedAt: 0, headerAsk: 0,
  reset() { this.rows = []; this.gs = null; this.skipped = 0; },
  note(r, at, chars) {                      // every row that arrives over Bluetooth
    this.rows.push([at, v(r, "t_ms"), rowKind(r), chars]);
    while (this.rows.length && at - this.rows[0][0] > 15000) this.rows.shift();
  },
  message(t) {                              // the ground station's own reports (every 30 s)
    let m = t.match(/Link: ([\d.]+) packets\/s \(([\d.]+) data rows\/s.*?([\d.]+)% lost/);
    if (m) this.gs = { rows: +m[2], lost: +m[3], at: performance.now() };
    m = t.match(/Bluetooth couldn't keep up: (\d+) lines skipped/);
    if (m) { this.skipped += +m[1]; this.skippedAt = performance.now(); }
  },
  stats(sec = 10) {
    const now = performance.now(), q = this.rows.filter(x => now - x[0] <= sec * 1000); if (q.length < 5) return null;
    const span = Math.min(sec, (now - q[0][0]) / 1000), gaps = q.slice(1).map((x, i) => x[0] - q[i][0]).concat(now - q[q.length - 1][0]);
    const off = fcClock.offset(), late = q.map(x => x[0] - x[1] - off).sort((a, b) => a - b), kinds = [0, 0, 0]; q.forEach(x => kinds[x[2]]++);
    return { rate: q.length / span, sends: v(S.latest, "rate_hz"), kinds, gap: Math.max(...gaps), late: late[late.length >> 1], lateMost: late[Math.floor(late.length * 0.95)], chars: q[q.length >> 1][3] };
  },
  verdict(s) {                              // in words: is anything getting lost, and where
    if (!s) return "No rows are arriving.";
    if (!(s.sends > 0) || s.rate >= 0.85 * s.sends) return "Good: nearly every row arrives.";
    const gsNew = this.gs && performance.now() - this.gs.at < 40000;
    if (this.skipped && performance.now() - this.skippedAt < 40000) return "Bluetooth can't keep up: move the phone closer to the ground station.";
    if (gsNew && this.gs.rows < 0.85 * s.sends) return "Fewer rows come down the radio than the flight computer aims for (the ground station counts " + this.gs.rows + " a second).";
    return gsNew ? "The ground station hears more rows than reach this phone." : "Fewer rows arrive than the flight computer aims for. The ground station says more within 30 s.";
  },
  text() {                                  // for More > Link check, and to copy (no position in it)
    const s = this.stats(); if (!s) return "";
    return `App version ${update.v}. Flight computer: ${S.ver.text}\n${s.rate.toFixed(1)} rows a second arrive` + (fin(s.sends) ? `, it aims for ${s.sends.toFixed(0)}` : "") +
      `\nLast 10 s: ${s.kinds[0]} full, ${s.kinds[1]} fast, ${s.kinds[2]} compact\nLongest gap: ${Math.round(s.gap)} ms` +
      `\nHeld up on the way: ${Math.round(s.late)} ms (usual), ${Math.round(s.lateMost)} ms (worst 5%)` +
      (this.gs ? `\nGround station's own count: ${this.gs.rows} rows a second, ${this.gs.lost}% lost on the radio` : "") +
      (this.skipped ? `\nSkipped by Bluetooth so far: ${this.skipped} lines` : "") + (fin(v(S.latest, "rssi_dbm")) ? `\nSignal: ${v(S.latest, "rssi_dbm")} dBm` : "") + "\n" + this.verdict(s);
  },
};
