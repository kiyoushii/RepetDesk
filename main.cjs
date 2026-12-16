const { app, BrowserWindow, clipboard, dialog, ipcMain, net, protocol, session } = require("electron");
const { randomUUID } = require("node:crypto");
const { readFile, rename, rm, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

app.setName("RepetDesk");
protocol.registerSchemesAsPrivileged([{ scheme: "repet", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const testData = process.env.REPETDESK_TEST_DATA;
if (!app.isPackaged && testData) app.setPath("userData", testData);

let window;
let plan;
let saving = Promise.resolve();

async function open() {
  const model = await import("./planner.mjs");
  const data = path.join(app.getPath("userData"), "schedule.json");
  let loadError;
  try {
    plan = model.checkPlan(JSON.parse(await readFile(data, "utf8")));
  } catch (error) {
    if (error.code === "ENOENT") plan = model.emptyPlan();
    else loadError = "Не удалось открыть schedule.json. Расписание на диске сохранено.";
  }

  ipcMain.handle("plan:load", () => loadError ? { error: loadError } : { plan });
  ipcMain.handle("plan:change", (event, command) => {
    const result = saving.then(async () => {
      if (loadError) return { error: loadError };
      let updated;
      try {
        updated = model.changePlan(plan, command, randomUUID);
      } catch (error) {
        return { error: error.message };
      }
      const pending = data + ".tmp";
      try {
        await writeFile(pending, JSON.stringify(updated, null, 2) + "\n", { encoding: "utf8", flush: true });
        await rename(pending, data);
        plan = updated;
        return { plan };
      } catch {
        await rm(pending, { force: true }).catch(() => {});
        return { error: "Не удалось сохранить расписание. Попробуй ещё раз." };
      }
    });
    saving = result.catch(() => {});
    return result;
  });
  ipcMain.handle("app:copy", (event, text) => {
    if (typeof text === "string" && text.length <= 4000) clipboard.writeText(text);
  });
  ipcMain.handle("app:reminder", async () => {
    const result = await dialog.showSaveDialog(window, {
      defaultPath: path.join(app.getPath("downloads"), "RepetDesk-недельное-напоминание.ics"),
      filters: [{ name: "Событие календаря", extensions: ["ics"] }]
    });
    if (result.canceled) return { cancelled: true };
    try {
      await writeFile(result.filePath, model.weeklyReminder(), "utf8");
      return { saved: true };
    } catch {
      return { error: "Не удалось сохранить файл напоминания." };
    }
  });

  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => callback(false));
  const assets = new Set(["/index.html", "/styles.css", "/renderer.mjs", "/planner.mjs", "/pickers.mjs"]);
  protocol.handle("repet", (request) => {
    const url = new URL(request.url);
    if (url.hostname !== "app" || !assets.has(url.pathname)) return new Response(null, { status: 404 });
    const location = pathToFileURL(path.join(__dirname, url.pathname.slice(1)));
    return net.fetch(location.href);
  });
  window = new BrowserWindow({
    width: 1210, height: 850, minWidth: 650, minHeight: 550,
    title: "RepetDesk", backgroundColor: "#171922", autoHideMenuBar: true,
    titleBarStyle: "hidden", titleBarOverlay: { color: "#171922", symbolColor: "#d7d7e5", height: 44 },
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), sandbox: true, contextIsolation: true }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  const contents = window.webContents;
  contents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || !input.control || input.alt || input.meta) return;
    const level = contents.getZoomLevel();
    let next;
    if (input.code === "Equal" || input.code === "NumpadAdd" || input.key === "+") {
      next = Math.min(5, level + 0.5);
    } else if (input.code === "Minus" || input.code === "NumpadSubtract" || input.key === "-") {
      next = Math.max(-3, level - 0.5);
    } else if (input.key === "0") {
      next = 0;
    } else return;
    event.preventDefault();
    contents.setZoomLevel(next);
  });
  await window.loadURL("repet://app/index.html");
}

if (app.requestSingleInstanceLock()) {
  app.on("second-instance", () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.whenReady().then(open).catch((error) => {
    dialog.showErrorBox("RepetDesk", error.message);
    app.quit();
  });
  app.on("window-all-closed", () => app.quit());
} else {
  app.quit();
}
