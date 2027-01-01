"use strict";
// Rocket Telemetry for Windows: the same page as on the phone (nav2.html), in its own window, working without internet.
// What a browser would do around it is done here: picking the ground station, allowing the camera, saving files.
const { app, BrowserWindow, protocol, net, session, shell, Menu } = require("electron");
const path = require("path"), fs = require("fs"), { pathToFileURL } = require("url");
const PAGE = app.isPackaged ? path.join(process.resourcesPath, "page") : path.join(__dirname, "..");
const SITE = "https://masterpilot-ofical.github.io/klman/", HOME = "app://klman/nav2.html";
const smoke = (process.argv.find(a => a.startsWith("--smoke=")) || "").slice(8);      // (the self-test: see smoke())

protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
app.commandLine.appendSwitch("disable-renderer-backgrounding");                       // (keeps going while another window is in front)
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
if (!app.requestSingleInstanceLock()) app.quit();
let win = null;
app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

app.whenReady().then(() => {
  const ses = session.defaultSession, own = u => String(u || "").startsWith("app://klman");
  // the page's own files, and nothing outside its folder
  protocol.handle("app", q => {
    const f = path.normalize(path.join(PAGE, decodeURIComponent(new URL(q.url).pathname))), ok = /^(nav2\.html|nav2[\\/][\w.-]+)$/.test(path.relative(PAGE, f));
    return ok && fs.existsSync(f) ? net.fetch(pathToFileURL(f).toString()) : new Response("not found", { status: 404 });
  });
  const may = new Set(["media", "geolocation", "fullscreen", "screen-wake-lock", "clipboard-sanitized-write", "clipboard-read", "bluetooth", "persistent-storage"]);
  ses.setPermissionRequestHandler((wc, p, done, d) => done(may.has(p) && own(d.requestingUrl || wc.getURL())));
  ses.setPermissionCheckHandler((wc, p, origin) => may.has(p) && own(origin));
  // the map, route and search services ask programs to say where they come from: the same page as on the phone
  ses.webRequest.onBeforeSendHeaders({ urls: ["https://*/*"] }, (d, done) => done({ requestHeaders: { ...d.requestHeaders, Referer: SITE } }));
  // recordings go to the Downloads folder without a question for each file
  ses.on("will-download", (e, it) => { const dir = app.getPath("downloads"), n = path.parse(it.getFilename()); let f = path.join(dir, n.base); for (let i = 2; fs.existsSync(f); i++) f = path.join(dir, `${n.name} (${i})${n.ext}`); it.setSavePath(f); });

  Menu.setApplicationMenu(null);
  win = new BrowserWindow({ width: 1366, height: 860, minWidth: 420, minHeight: 500, backgroundColor: "#15171c", title: "Rocket Telemetry", webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } });
  const wc = win.webContents;
  wc.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: "deny" }; });
  wc.on("will-navigate", (e, url) => { if (!own(url)) { e.preventDefault(); if (/^https:\/\//.test(url)) shell.openExternal(url); } });
  wc.on("before-input-event", (e, k) => { if (k.type !== "keyDown") return; if (k.key === "F11") win.setFullScreen(!win.isFullScreen()); else if (k.key === "F5" || (k.control && k.key.toLowerCase() === "r")) e.preventDefault(); else if (k.key === "F12") wc.toggleDevTools(); });
  // "Connect": takes the ground station as soon as it's heard; gives up after 30 s
  // (the list only holds what the page asked for; Windows sometimes doesn't know the name, then the one that's there is it)
  let found = null, timer = 0, soon = 0, heard = [];
  wc.on("select-bluetooth-device", (e, list, done) => {
    e.preventDefault(); found = done; heard = list; const d = list.find(x => x.deviceName === "RocketGS");
    const end = id => { clearTimeout(timer); clearTimeout(soon); timer = soon = 0; const f = found; found = null; if (f) f(id); };
    if (d) return end(d.deviceId);
    if (list.length && !soon) soon = setTimeout(() => { if (heard.length === 1) end(heard[0].deviceId); else soon = 0; }, 5000);
    if (!timer) timer = setTimeout(() => { end(""); wc.executeJavaScript("toast('RocketGS was not found. Is the ground station on, and no phone connected to it?', 6000)").catch(() => {}); }, 30000);
  });
  win.loadURL(HOME);
  if (smoke) wc.once("did-finish-load", () => test(wc));
});
app.on("window-all-closed", () => app.quit());

// ---- the self-test run where the program is built: does everything the page needs work in here?
async function test(wc) {
  const out = { electron: process.versions.electron, chrome: process.versions.chrome, system: process.platform + " " + process.getSystemVersion() };
  try {
    await new Promise(r => setTimeout(r, 1500));
    Object.assign(out, await wc.executeJavaScript(`(async () => {
      const r = { page: window.NAV2_OK === true, version: update.v, desktop: !!window.desktop, secure: isSecureContext, bluetooth: !!navigator.bluetooth && await navigator.bluetooth.getAvailability().catch(e => String(e)) };
      store.set("smoke", 7); r.storage = store.get("smoke", 0) === 7; notice.close && notice.close();
      r.camera = await cam.open(); r.cameraName = cam.name; r.cameraErr = cam.err; await new Promise(f => setTimeout(f, 4500)); r.picture = $("camVideo").videoWidth + "x" + $("camVideo").videoHeight; r.rate = Math.round(cam.fps);
      pose.want = "fc"; pose.update("fc", 40, -75, 0, 10, 0, 1, 1); currentView = "drive"; cal.view = "camera"; const t = performance.now(), k = setInterval(() => pose.update("fc", 40, -75, 0, 10, 0, 1 + (performance.now() - t) / 1000, 1), 50);
      await new Promise(f => setTimeout(f, 3000)); clearInterval(k); r.lanePictures = Math.round(lane.rate()); r.laneMs = +lane.ms.toFixed(1); r.worker = !!lane.worker; r.laneErr = lane.err; r.screen = Math.round(lane.drawn.length / 2); return r; })()`));
    fs.writeFileSync(smoke.replace(/\.json$/, ".png"), (await wc.capturePage()).toPNG());
  } catch (e) { out.error = String(e); }
  out.ok = !!(out.page && out.secure && out.storage && out.camera && out.worker && out.lanePictures > 5 && !out.error);
  fs.writeFileSync(smoke, JSON.stringify(out, null, 1)); app.exit(out.ok ? 0 : 1);
}
