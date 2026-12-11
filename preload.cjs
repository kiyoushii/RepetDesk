const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("repet", {
  load: () => ipcRenderer.invoke("plan:load"),
  change: (command) => ipcRenderer.invoke("plan:change", command),
  copy: (text) => ipcRenderer.invoke("app:copy", text),
  reminder: () => ipcRenderer.invoke("app:reminder")
});
