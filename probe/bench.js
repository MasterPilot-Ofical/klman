// bench.js - the speed tests behind probe.html: loads one model with one runtime ("backend") and times it.
// Runs as a Web Worker (so a slow or crashing test can't freeze the page), or, if this browser can't do
// that, straight in the page (then it's window.ProbeBench).
// Everything it loads comes from the lib/ and models/ folders beside it; nothing is sent anywhere.
(function () {
  "use strict";
  var IN_WORKER = typeof document === "undefined";
  var G = IN_WORKER ? self : window;
  var now = function () { return performance.now(); };

  function loadScript(url) {
    if (IN_WORKER) { importScripts(url); return Promise.resolve(); }
    return new Promise(function (ok, bad) {
      var s = document.createElement("script"); s.src = url; s.onload = ok;
      s.onerror = function () { bad(new Error("couldn't load " + url.split("/").pop())); };
      document.head.appendChild(s);
    });
  }
  async function getBytes(url, progress) {     // a file, with progress (bytes so far)
    var r = await fetch(url);
    if (!r.ok) throw new Error(url.split("/").pop() + ": HTTP " + r.status);
    if (!r.body || !r.body.getReader) return new Uint8Array(await r.arrayBuffer());
    var rd = r.body.getReader(), parts = [], n = 0;
    for (;;) { var c = await rd.read(); if (c.done) break; parts.push(c.value); n += c.value.length; if (progress) progress(n); }
    var out = new Uint8Array(n), k = 0;
    parts.forEach(function (p) { out.set(p, k); k += p.length; });
    return out;
  }
  async function getRuntime(base, name, progress) {   // a gzipped runtime file (.bin), unpacked
    var b = await getBytes(base + "lib/" + name, progress);
    if (b[0] !== 0x1f || b[1] !== 0x8b) return b;      // (the server already unpacked it)
    await loadScript(base + "lib/fflate.js");
    return G.fflate.gunzipSync(b);
  }
  function median(a) { var s = a.slice().sort(function (x, y) { return x - y; }); return s[s.length >> 1]; }
  function pct(a, p) { var s = a.slice().sort(function (x, y) { return x - y; }); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; }

  // ---------------------------------------------------------------- the two runtimes
  // Each opener returns { run(Float32Array) -> first output, close() }.
  async function openOrt(rt, base, model, progress) {
    var which = { "ort-cpu": "ort-cpu", "ort-webgpu": "ort-webgpu", "ort-webgl": "ort-webgl", "ort118-cpu": "ort118-cpu" }[rt];
    await loadScript(base + "lib/" + which + ".js");
    var ort = G.ort, ep = rt === "ort-webgpu" ? "webgpu" : rt === "ort-webgl" ? "webgl" : "wasm";
    ort.env.logLevel = "error";
    ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false;
    if (rt === "ort-cpu" || rt === "ort-webgpu") {
      ort.env.wasm.wasmBinary = (await getRuntime(base, which + ".bin", progress)).buffer;
      ort.env.wasm.wasmPaths = { mjs: base + "lib/" + which + "-glue.js" };
    } else if (rt === "ort118-cpu") {
      var bin = await getRuntime(base, "ort118-cpu.bin", progress);
      ort.env.wasm.wasmPaths = { "ort-wasm-simd.wasm": URL.createObjectURL(new Blob([bin], { type: "application/wasm" })) };
    }
    var bytes = await getBytes(base + "models/" + model.file, progress);
    var s = await ort.InferenceSession.create(bytes, { executionProviders: [ep], graphOptimizationLevel: "all" });
    var inp = s.inputNames[0], out = s.outputNames[0];
    return {
      run: async function (x) {
        var feeds = {}; feeds[inp] = new ort.Tensor("float32", x, model.shape);
        var r = await s.run(feeds), t = r[out];
        return t.getData ? await t.getData() : t.data;       // (from the GPU: wait until it's really back)
      },
      close: async function () { try { await s.release(); } catch (e) {} },
    };
  }
  async function openTf(rt, base, model, progress) {
    await loadScript(base + "lib/tf.js");
    var tf = G.tf, be = rt.slice(3);                          // tf-webgl / tf-wasm / tf-webgpu
    if (be === "wasm") { await loadScript(base + "lib/tf-wasm.js"); tf.wasm.setWasmPaths(base + "lib/"); tf.env().set("WASM_HAS_MULTITHREAD_SUPPORT", false); }
    if (be === "webgpu") await loadScript(base + "lib/tf-webgpu.js");
    if (!await tf.setBackend(be)) throw new Error("this browser can't start it");
    await tf.ready();
    if (tf.getBackend() !== be) throw new Error("fell back to " + tf.getBackend());
    var total = 0;
    var m = await tf.loadGraphModel(base + "models/" + model.file, { fetchFunc: async function (u, o) { var r = await fetch(u, o); progress(total += Number(r.headers.get("content-length")) || 1); return r; } });
    return {
      run: async function (x) {
        var img = tf.tensor(x, model.shape, "float32"), i8 = img.toInt();
        var r = await m.executeAsync(i8), arr = Array.isArray(r) ? r : [r];
        var d = await arr[0].data();
        for (var i = 1; i < arr.length; i++) await arr[i].data();
        arr.forEach(function (t) { t.dispose(); }); img.dispose(); i8.dispose();
        return d;
      },
      close: async function () { m.dispose(); },
    };
  }

  // ---------------------------------------------------------------- one speed test
  async function bench(job, post) {
    var t0 = now(), model = job.model, last = 0;
    var progress = function (n) { if (now() - last > 200) { last = now(); post({ kind: "progress", bytes: n }); } };
    var net = await (job.rt.slice(0, 3) === "tf-" ? openTf : openOrt)(job.rt, job.base, model, progress);
    var loadMs = now() - t0;
    post({ kind: "progress", bytes: 0 });
    var n = model.shape.reduce(function (a, b) { return a * b; }, 1), x = new Float32Array(n);
    for (var i = 0; i < n; i++) x[i] = ((i * 7919) % 255);    // made-up picture, 0..255
    var t1 = now(), y = await net.run(x), firstMs = now() - t1;
    await net.run(x);
    var ms = [], tStart = now();
    while (ms.length < 30 && (ms.length < 3 || now() - tStart < 4000)) { var a = now(); y = await net.run(x); ms.push(now() - a); }
    var ok = false; for (var k = 0; k < y.length; k += 97) if (y[k] !== 0) { ok = isFinite(y[k]); if (!ok) break; }
    await net.close();
    return { ms: +median(ms).toFixed(1), p90: +pct(ms, 0.9).toFixed(1), first: Math.round(firstMs), load: Math.round(loadMs), n: ms.length, sane: ok };
  }

  // ---------------------------------------------------------------- finding cars and people in a picture (YOLOX-nano)
  var NAMES = { 0: "person", 1: "bicycle", 2: "car", 3: "motorcycle", 5: "bus", 7: "truck" };
  function toInput(rgba) {                                     // 320x320 RGBA -> the network's order (blue, green, red planes, 0..255)
    var N = 320 * 320, x = new Float32Array(3 * N);
    for (var i = 0, j = 0; i < N; i++, j += 4) { x[i] = rgba[j + 2]; x[N + i] = rgba[j + 1]; x[2 * N + i] = rgba[j]; }
    return x;
  }
  function decode(y) {                                         // the network's numbers -> boxes [x0,y0,x1,y1,score,class], 0..320
    var out = [], k = 0;
    [8, 16, 32].forEach(function (st) {
      var g = 320 / st;
      for (var r = 0; r < g; r++) for (var c = 0; c < g; c++, k++) {
        var o = k * 85; if (y[o + 4] < 0.3) continue;
        var best = 0, cls = -1;
        for (var q in NAMES) { var s = y[o + 5 + Number(q)]; if (s > best) { best = s; cls = Number(q); } }
        var sc = best * y[o + 4]; if (sc < 0.35) continue;
        var cx = (y[o] + c) * st, cy = (y[o + 1] + r) * st, w = Math.exp(y[o + 2]) * st, h = Math.exp(y[o + 3]) * st;
        out.push([cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2, sc, cls]);
      }
    });
    out.sort(function (a, b) { return b[4] - a[4]; });
    var keep = [];                                             // drop boxes that mostly overlap a better one
    out.forEach(function (b) {
      for (var i = 0; i < keep.length; i++) {
        var a = keep[i], iw = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), ih = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
        if (iw > 0 && ih > 0 && iw * ih / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - iw * ih) > 0.45) return;
      }
      if (keep.length < 20) keep.push(b);
    });
    return keep;
  }
  var live = null, pad = null;
  async function liveOpen(job, post) { live = await openOrt(job.rt, job.base, job.model, function () {}); await live.run(new Float32Array(3 * 320 * 320)); await live.run(new Float32Array(3 * 320 * 320)); return {}; }
  async function liveFrame(m) {                                // m.bitmap (drawn here) or m.rgba (already 320x320)
    var t0 = now(), rgba = m.rgba;
    if (m.bitmap) {
      if (!pad) { pad = new OffscreenCanvas(320, 320).getContext("2d", { willReadFrequently: true }); }
      pad.fillStyle = "#727272"; pad.fillRect(0, 0, 320, 320); pad.drawImage(m.bitmap, 0, 0); if (m.bitmap.close) m.bitmap.close();
      rgba = pad.getImageData(0, 0, 320, 320).data;
    }
    var x = toInput(rgba), t1 = now(), y = await live.run(x), t2 = now(), boxes = decode(y);
    return { boxes: boxes, prep: t1 - t0, net: t2 - t1, post: now() - t2 };
  }
  async function liveClose() { if (live) await live.close(); live = null; return {}; }

  // ---------------------------------------------------------------- what this worker can do
  function webglInfo(canvas) {
    var gl = canvas.getContext("webgl2"); if (!gl) return { webgl2: false };
    var d = gl.getExtension("WEBGL_debug_renderer_info");
    return { webgl2: true, gpu: String(gl.getParameter(d ? d.UNMASKED_RENDERER_WEBGL : gl.RENDERER)), floatTarget: !!gl.getExtension("EXT_color_buffer_float"), halfFloatTarget: !!gl.getExtension("EXT_color_buffer_half_float"), maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE) };
  }
  async function caps() {
    var c = { offscreen2d: false, offscreenWebgl2: false, webgpu: false };
    try { c.offscreen2d = !!new OffscreenCanvas(8, 8).getContext("2d"); } catch (e) {}
    try { c.offscreenWebgl2 = webglInfo(new OffscreenCanvas(8, 8)).webgl2; } catch (e) {}
    try { c.webgpu = !!(G.navigator.gpu && await G.navigator.gpu.requestAdapter()); } catch (e) {}
    c.createImageBitmap = typeof createImageBitmap === "function"; c.videoFrame = typeof VideoFrame === "function";
    c.trackProcessor = typeof MediaStreamTrackProcessor === "function"; c.decompressionStream = typeof DecompressionStream === "function";
    c.syncFileAccess = typeof FileSystemFileHandle !== "undefined" && "createSyncAccessHandle" in FileSystemFileHandle.prototype;
    return c;
  }
  var api = { bench: bench, liveOpen: liveOpen, liveFrame: liveFrame, liveClose: liveClose, caps: caps, names: NAMES, webglInfo: webglInfo, toInput: toInput, decode: decode };
  if (!IN_WORKER) { G.ProbeBench = api; return; }
  self.onmessage = async function (e) {
    var m = e.data, post = function (x) { x.id = m.id; self.postMessage(x); };
    try { post({ kind: "done", result: await api[m.cmd](m.arg, post) }); }
    catch (err) { post({ kind: "error", message: String(err && err.message || err).slice(0, 300) }); }
  };
})();
