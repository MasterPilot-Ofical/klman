"use strict";
// The camera pictures are looked at here, beside the page, so the display and the radio never wait for it.
importScripts("roadeye.js" + self.location.search);
const job = new RoadEye.Job();
onmessage = e => { let r; try { r = job.run(e.data); } catch (x) { r = { err: String(x && x.message || x), t: e.data.m.t }; } postMessage(r); };
