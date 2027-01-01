"use strict";
// =====================================================================================
// The car: its size and where the board sits on it (More > My car), in metres
// =====================================================================================
const CAR_DEFAULT = { width: 2.01, length: 5.15, wheelbase: 3.0, boardFwd: 1.61, boardLeft: 0 };   // boardFwd: ahead of the rear wheels
const car = Object.assign({}, CAR_DEFAULT, store.get("car", {}));
if (car.boardFwd === 1 || car.boardFwd === 1.63) car.boardFwd = CAR_DEFAULT.boardFwd;      // (1.0 was the first guess, 1.63 came from a drawing; 1.61 is measured)
function carChanged() {
  store.set("car", car);
  drm.flt.cfg.leverArm = car.boardFwd;      // the dead reckoning: the board swings sideways in turns, the rear wheels don't
}
function carUi() {                          // the boxes in More > My car, in the units picked under Display
  const k = units === "ft" ? 1 / 0.3048 : 1;
  for (const [id, key, lo, hi] of [["carW", "width", 1.2, 3], ["carL", "length", 2.5, 9], ["carWb", "wheelbase", 1.5, 6], ["carFwd", "boardFwd", -2, 6], ["carLeft", "boardLeft", -1.5, 1.5]]) {
    const el = $(id); el.value = +(car[key] * k).toFixed(2); el.step = units === "ft" ? 0.1 : 0.05;
    el.onchange = () => {
      const x = Number(el.value) / k;
      if (el.value.trim() === "" || !(x >= lo && x <= hi)) { toast("That doesn't look right: between " + (lo * k).toFixed(1) + " and " + (hi * k).toFixed(1) + " " + units); carUi(); return; }
      car[key] = x; carChanged();
    };
  }
  document.querySelectorAll(".carUnit").forEach(e => e.textContent = units);
}
