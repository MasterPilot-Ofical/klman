"use strict";
buildCharts();
updateGsText();
if (!navigator.bluetooth) $("connNote").innerHTML = "<b>This browser can't use Bluetooth.</b> Open this page in the free <b>Bluefy</b> app (Safari can't do Bluetooth). Demo flight and Replay work anywhere.";
let lastPanels = 0, lastMap = 0;
function frame() {
  const now = performance.now();
  if (cubeView.anim) cubeView.anim();
  if (currentView === "flight") { drawHorizon($("horizon")); drawCube($("cube")); }
  if (currentView === "graphs" && !graphsPaused) CHARTS.forEach((ch, i) => drawChart($("chart" + i), ch));
  if (currentView === "map") { mapView.glide(); if (now - lastMap > 200) { lastMap = now; mapView.update(); } }
  if (currentView === "drive") { drawDrive($("driveCanvas")); driveHud(); }
  if (now - lastPanels > 250) { lastPanels = now; updatePanels(); navi.tick(); if (update.newer) update.show(); }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
carUi(); drec.ui(); notice.show();
window.NAV2_OK = true;                     // (everything loaded: see the end of nav2.html)
