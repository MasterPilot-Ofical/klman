"use strict";
// tells the page it runs as a Windows program (update.js: a new version is a download, not a reload)
require("electron").contextBridge.exposeInMainWorld("desktop", { windows: true });
