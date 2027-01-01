"use strict";
// =====================================================================================
// Bluetooth (Web Bluetooth: Bluefy on the iPhone; Chrome on a computer)
// =====================================================================================
const bt = { device: null, rx: null, tx: null, wanted: false, connected: false, sendQ: [], sending: false, retry: 0 };
function setConn(state, text) {
  $("connDot").className = "dot" + (state === "on" ? " on" : state === "wait" ? " wait" : "");
  $("connText").textContent = text;
}
async function btConnect() {
  if (!navigator.bluetooth) {
    const box = $("noBt");
    box.style.display = "block";
    box.innerHTML = "<b>This browser can't use Bluetooth.</b> On the iPhone, open this page in the free <b>Bluefy</b> app " +
      "(App Store: \"Bluefy - Web BLE Browser\"). Safari can't do Bluetooth. Meanwhile: More &gt; Demo flight.";
    showView("flight");
    return;
  }
  try {
    stopReplay(); stopDemo();
    drm.reset(true);
    setConn("wait", "Choose RocketGS in the list...");
    bt.device = await navigator.bluetooth.requestDevice({ filters: [{ services: [NUS] }, { name: BLE_NAME }], optionalServices: [NUS] });
    bt.device.addEventListener("gattserverdisconnected", btLost);
    bt.wanted = true;
    if (S.source !== "live") { clearData("live"); mapView.clear(); }
    await btOpen();
  } catch (e) {
    setConn("off", bt.connected ? "Connected" : "Not connected (tap to connect)");
    if (e && e.name !== "NotFoundError") toast("Bluetooth: " + (e.message || e));
  }
}
function btData(e) {
  S.rxAt = performance.now();
  const dv = e.target.value;
  feed(new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength));
}
async function btOpen() {
  setConn("wait", "Connecting to " + (bt.device.name || BLE_NAME) + "...");
  const server = await bt.device.gatt.connect();
  const svc = await server.getPrimaryService(NUS);
  bt.tx = await svc.getCharacteristic(NUS_TX);
  bt.rx = await svc.getCharacteristic(NUS_RX);
  bt.tx.addEventListener("characteristicvaluechanged", btData);      // (a named function: after a reconnect it is still there only once)
  await bt.tx.startNotifications();
  bt.connected = true; bt.retry = 0; decoderBuf = ""; S.headerSeen = false; fcClock.reset(); link.reset();
  setConn("on", "Connected: " + (bt.device.name || BLE_NAME));
  logMsg("--- Bluetooth: connected to " + (bt.device.name || BLE_NAME) + " ---");
  send("d\n");                             // ask for the column names
  setTimeout(() => { if (bt.connected && !S.headerSeen) send("d\n"); }, 3000);      // (the first one got lost: ask again)
  keepAwake(true);
}
function btLost() {
  const was = bt.connected;
  bt.connected = false; bt.tx = bt.rx = null;
  if (was) logMsg("--- Bluetooth: disconnected ---");
  if (!bt.wanted) { setConn("off", "Not connected (tap to connect)"); return; }
  bt.retry++;
  const wait = Math.min(5000, 600 * bt.retry);
  setConn("wait", "Signal lost: reconnecting... (" + bt.retry + ")");
  setTimeout(async () => {
    if (!bt.wanted || bt.connected) return;
    try { await btOpen(); } catch (e) { btLost(); }
  }, wait);
}
function btDisconnect() {
  bt.wanted = false;
  if (bt.device && bt.device.gatt.connected) bt.device.gatt.disconnect();
  bt.connected = false;
  setConn("off", "Not connected (tap to connect)");
  keepAwake(false);
}
function send(text) {                     // a command for the flight computer (via the ground station)
  if (replay.on || demo.on) { toast("Not sent: this is a " + (replay.on ? "replay" : "demo")); return; }
  if (!bt.connected) { toast("Not connected to the ground station"); return; }
  bt.sendQ.push(text);
  pumpSend();
}
async function pumpSend() {
  if (bt.sending) return;
  bt.sending = true;
  try {
    while (bt.sendQ.length && bt.connected && bt.rx) {
      const data = new TextEncoder().encode(bt.sendQ.shift());
      for (let i = 0; i < data.length; i += 20) {
        const part = data.slice(i, i + 20);
        if (bt.rx.writeValueWithoutResponse && !bt.noWnr) {
          try { await bt.rx.writeValueWithoutResponse(part); continue; } catch (e) { bt.noWnr = true; }
        }
        await bt.rx.writeValue(part);
      }
    }
  } catch (e) { toast("Couldn't send: " + (e.message || e)); }
  bt.sending = false;
}
let wakeLock = null;
async function keepAwake(on) {            // keep the screen on while connected (where the browser allows it)
  try {
    if (on && "wakeLock" in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request("screen"); wakeLock.addEventListener("release", () => wakeLock = null); }
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (e) {}
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && (bt.connected || demo.on || replay.on)) keepAwake(true); });
