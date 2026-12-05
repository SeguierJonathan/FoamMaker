// FoamMaker en application de bureau (Electron).
// Les fichiers de l'app sont servis par un petit serveur http sur 127.0.0.1 : la page n'est pas
// en https, le navigateur intégré laisse donc joindre la machine FluidNC sur le réseau local
// (ws:// et http:// vers 192.168.x.x), sans le blocage « contenu mixte » de la version en ligne.
const { app, BrowserWindow, shell, Menu, dialog } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');

// Port fixe : les projets, machines et matériaux sont rangés par adresse (origine) dans le navigateur.
const PORT = 47821;
const ROOT = path.join(__dirname, '..');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.wasm': 'application/wasm', '.stl': 'model/stl', '.txt': 'text/plain; charset=utf-8',
};

function startServer() {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.normalize(path.join(ROOT, p));
    if (!file.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end('Introuvable'); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1500, height: 920, minWidth: 1100, minHeight: 700,
    title: 'FoamMaker',
    icon: path.join(ROOT, 'build', 'icon.png'),
    backgroundColor: '#14171d',
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  win.removeMenu();
  // Liens externes (GitHub…) dans le navigateur du système
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`http://127.0.0.1:${PORT}/`)) { e.preventDefault(); shell.openExternal(url); }
  });
  // F12 : outils de développement, F5 : recharger
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F12') win.webContents.toggleDevTools();
    if (input.key === 'F5') win.webContents.reloadIgnoringCache();
  });
  win.loadURL(`http://127.0.0.1:${PORT}/index.html`);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const w = BrowserWindow.getAllWindows()[0];
    if (w) { if (w.isMinimized()) w.restore(); w.focus(); }
  });
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    try {
      await startServer();
    } catch (e) {
      dialog.showErrorBox('FoamMaker', `Le port ${PORT} est déjà utilisé sur cet ordinateur : FoamMaker ne peut pas démarrer.\n\n${e.message}`);
      app.quit();
      return;
    }
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
