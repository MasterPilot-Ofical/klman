"use strict";
// =====================================================================================
// Record what comes in, and save it as a CSV
// =====================================================================================
const rec = { on: false, lines: [] };
async function toggleRecord() {
  if (!rec.on) {
    rec.on = true; rec.lines = ["#FIELDS," + S.fields.join(",")];
    $("btnRecord").classList.add("on"); $("btnRecord").textContent = "Stop & save";
    toast("Recording");
    return;
  }
  rec.on = false;
  $("btnRecord").classList.remove("on"); $("btnRecord").textContent = "Record";
  const d = new Date(), p = n => String(n).padStart(2, "0");
  const name = `telemetry_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.csv`;
  const blob = new Blob([rec.lines.join("\n") + "\n"], { type: "text/csv" });
  try {
    const file = new File([blob], name, { type: "text/csv" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return; }
  } catch (e) { if (e && e.name === "AbortError") return; }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  toast("Saved " + name);
}
