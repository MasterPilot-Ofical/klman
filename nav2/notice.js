"use strict";
// The safety notice, shown once; and errors on the page go to More > Messages, so they can be copied
const notice = {
  show() { if (store.get("nav2Notice", 0) < 1) $("noticeModal").classList.add("show"); },
  accept() { store.set("nav2Notice", 1); $("noticeModal").classList.remove("show"); },
};
$("noticeOk").addEventListener("click", () => notice.accept());
addEventListener("error", e => { if (e.message) logMsg(`!!! app error: ${e.message} (${String(e.filename).split("/").pop()}:${e.lineno})`); });
addEventListener("unhandledrejection", e => logMsg("!!! app error: " + ((e.reason && (e.reason.message || e.reason.name)) || e.reason)));
