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
const HOST = '127.0.0.1';
const APP_URL = `http://${HOST}:${PORT}/`;
/** Dossier de l'application (celui d'index.html). */
const ROOT = path.join(__dirname, '..');

/** Type MIME servi pour chaque extension de fichier. */
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.stl': 'model/stl',
  '.txt': 'text/plain; charset=utf-8',
};
const DEFAULT_TYPE = 'application/octet-stream';

/** Répond à une requête http par le fichier de l'application demandé (index.html pour un dossier). */
function serveFile(req, res) {
  let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (urlPath.endsWith('/')) urlPath += 'index.html';
  const file = path.normalize(path.join(ROOT, urlPath));
  // Jamais de fichier hors du dossier de l'application (adresse avec « .. »)
  if (!file.startsWith(ROOT)) {
    res.writeHead(403);
    res.end();
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('Introuvable');
      return;
    }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] || DEFAULT_TYPE,
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

/** Démarre le serveur local. Rend une promesse du serveur, rejetée si le port est déjà pris. */
function startServer() {
  const server = http.createServer(serveFile);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, HOST, () => resolve(server));
  });
}

/** Ouvre la fenêtre de l'application sur la page servie localement. */
function createWindow() {
  const win = new BrowserWindow({
    width: 1500,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    title: 'FoamMaker',
    icon: path.join(ROOT, 'build', 'icon.png'),
    backgroundColor: '#14171d',
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  win.removeMenu();
  // Liens externes (GitHub…) dans le navigateur du système
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(APP_URL)) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });
  // F12 : outils de développement, F5 : recharger
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F12') win.webContents.toggleDevTools();
    if (input.key === 'F5') win.webContents.reloadIgnoringCache();
  });
  win.loadURL(`${APP_URL}index.html`);
}

/** Une deuxième instance a été lancée : on ramène la fenêtre existante au premier plan. */
function focusExistingWindow() {
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
}

/** Démarre le serveur puis ouvre la fenêtre ; quitte avec un message si le port est occupé. */
async function start() {
  Menu.setApplicationMenu(null);
  try {
    await startServer();
  } catch (e) {
    dialog.showErrorBox('FoamMaker', `Le port ${PORT} est déjà utilisé sur cet ordinateur : FoamMaker ne peut pas démarrer.\n\n${e.message}`);
    app.quit();
    return;
  }
  createWindow();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', focusExistingWindow);
  app.whenReady().then(start);
  app.on('window-all-closed', () => app.quit());
}
