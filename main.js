'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { extractPoints, extractFlights } = require('./parse');

// Without this the menu bar and dock read "Electron" when running from source;
// a packaged build takes the name from productName instead.
app.setName('Fun with Maps');
const ICON = path.join(__dirname, 'build', 'icon.png');

const NAMES = ['Timeline.json', 'timeline.json'];

/**
 * The one place we look for the data file: the folder containing the app. On macOS
 * the executable sits inside Foo.app/Contents/MacOS, so the folder the user actually
 * sees is three levels up from process.execPath.
 */
function dataDir() {
  if (!app.isPackaged) return __dirname;
  const exeDir = path.dirname(process.execPath);
  const bundle = exeDir.match(/^(.*)[/\\][^/\\]+\.app[/\\]Contents[/\\]MacOS$/);
  return bundle ? bundle[1] : exeDir;
}

function findTimeline() {
  const dir = dataDir();
  for (const name of NAMES) {
    const p = path.join(dir, name);
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch { /* not there */ }
  }
  return null;
}

/** Optional side files: bad fixes to drop, and visits Google missed. */
function sidecar(name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'data', name), 'utf8'));
  } catch {
    return null;
  }
}

function load(file) {
  console.log(`[timeline] reading ${file}`);
  const started = Date.now();
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  const pts = extractPoints(doc, sidecar('exclusions.json'), sidecar('additions.json'));
  if (pts.dropped) console.log(`[timeline] excluded ${pts.dropped} points`);
  if (pts.added) console.log(`[timeline] added ${pts.added} points`);
  if (!pts.total) throw new Error('No GPS points found in that file.');
  const flights = extractFlights(doc, sidecar('exclusions.json'), sidecar('additions.json'));
  console.log(`[timeline] ${flights.length} flights`);
  return {
    file,
    flights,
    counts: pts.counts,
    total: pts.total,
    dropped: pts.dropped,
    added: pts.added,
    ms: Date.now() - started,
    // Transferred as ArrayBuffers via structured clone -- cheap even at 250k points.
    lat: pts.lat.buffer,
    lng: pts.lng.buffer,
    kind: pts.kind.buffer,
    time: pts.time.buffer,
  };
}

let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 640,
    minHeight: 480,
    backgroundColor: '#0d1117',
    icon: ICON,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  if (!app.isPackaged) {
    // Surface renderer errors in the terminal during development.
    win.webContents.on('console-message', (e) => {
      if (e.level === 'error' || e.level === 'warning') {
        console.log(`[renderer:${e.level}] ${e.message}`);
      }
    });
  }

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

ipcMain.handle('timeline:load', (_e, explicitPath) => {
  const file = explicitPath || findTimeline();
  if (!file) {
    return { error: 'notfound', searched: dataDir() };
  }
  try {
    return load(file);
  } catch (err) {
    return { error: 'parse', message: err.message, file };
  }
});

// Administrative boundaries: borders traced onto the fog, and the EUIV
// basemap's country shapes. Shipped with the app rather than user data, so it
// resolves against the app path in both development and a packaged build
// (asar reads transparently).
ipcMain.handle('regions:load', () => {
  const file = path.join(app.getAppPath(), 'map', 'regions.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return { error: 'regions', message: err.message };
  }
});

ipcMain.handle('timeline:pick', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Choose your Timeline export',
    filters: [{ name: 'JSON', extensions: ['json'] }],
    properties: ['openFile'],
  });
  if (canceled || !filePaths.length) return null;
  try {
    return load(filePaths[0]);
  } catch (err) {
    return { error: 'parse', message: err.message, file: filePaths[0] };
  }
});

app.whenReady().then(() => {
  // Same reason as the name: in development the dock would show Electron's icon.
  if (!app.isPackaged && app.dock) {
    try {
      app.dock.setIcon(ICON);
    } catch { /* no dock, or the file is missing */ }
  }
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
