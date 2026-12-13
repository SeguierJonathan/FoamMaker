// FoamMaker — point d'entrée de la section 1 « Préparation ».
import { getThemeMode, setThemeMode, resolvedTheme } from './ui/theme.js';
import { createProjectMenu } from './ui/projectMenu.js';
import { initPerfLog, perfBegin, perfTime } from './core/perfLog.js';
import { store, makePiece } from './core/store.js';
import { selectionBounds } from './core/operations.js';
import { Viewer } from './viewer/viewer.js';
import { readStep } from './io/step.js';
import { h, icon, toast, busy, fmt, dimsText } from './ui/dom.js';
import { createPiecesPanel, newGroupFromSelection } from './ui/piecesPanel.js';
import { createToolsPanel } from './ui/toolsPanel.js';
import { openLoftDialog, readProfileFile, PROFILE_EXT } from './ui/loftDialog.js';
import { createCutPage } from './ui/cutPage.js';
import { createMachinePage } from './ui/machinePage.js';
import { createSimPage } from './ui/simPage.js';
import { createControlPage } from './ui/controlPage.js';
import { createToolsPage } from './ui/toolsPage.js';
import { openSettingsDialog } from './ui/settingsDialog.js';
import { openNewsDialog, showNewsIfUpdated } from './ui/newsDialog.js';
import { machines } from './machine/machineStore.js';
import { countOpenEdges } from './geometry/mesh.js';

const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------ vue 3D
const viewer = new Viewer($('viewport'));
const visibleBounds = () => selectionBounds(store.pieces.filter((p) => p.visible));
const focusBounds = () => (store.selection.size ? selectionBounds(store.selected()) : visibleBounds());

viewer.onPick = (id, e) => {
  const multi = e.ctrlKey || e.metaKey || e.shiftKey;
  if (id === null) { if (!multi) store.select([]); return; }
  store.select([id], multi ? 'toggle' : 'replace');
};

// Couleurs d'affichage : celles des pièces, ou celles de leur groupe (gris si sans groupe)
let groupColors = localStorage.getItem('fm.groupColors') === '1';
const colorOf = (p) => {
  if (!groupColors) return p.color;
  const g = store.group(p.groupId);
  return g ? g.color : '#9aa1ad';
};

function syncViewer() {
  viewer.sync(store.pieces, store.selection, colorOf);
  $('empty-state').classList.toggle('hidden', store.pieces.length > 0);
  updateStatus();
}
store.addEventListener('change', syncViewer);
store.addEventListener('selection', syncViewer);
document.addEventListener('fm:fit', () => viewer.fit(visibleBounds()));

function updateStatus() {
  const sel = store.selected();
  const bar = $('statusbar');
  bar.innerHTML = '';
  if (!store.pieces.length) return;
  const target = sel.length ? sel : store.pieces.filter((p) => p.visible);
  const tris = target.reduce((s, p) => s + p.mesh.indices.length / 3, 0);
  const b = selectionBounds(target);
  bar.append(
    h('span', {}, sel.length ? `${sel.length} sélectionnée(s)` : `${target.length} pièce(s)`),
    h('span', {}, h('b', {}, dimsText(b))),
    h('span', {}, `${fmt(tris, 0)} triangles`),
  );
}

// ------------------------------------------------------------ panneaux
createPiecesPanel({
  list: $('piece-list'), count: $('piece-count'), filter: $('piece-filter'),
  selectAll: $('btn-select-all'), selectNone: $('btn-select-none'), newGroupBtn: $('btn-new-group'),
});
const toolsPanel = createToolsPanel($('tools'), viewer);

// ------------------------------------------------------------ thème
const themeButtons = [...document.querySelectorAll('#theme-switch button')];
const themeIcons = { light: 'sun', dark: 'moon', system: 'monitor' };
themeButtons.forEach((b) => {
  b.append(icon(themeIcons[b.dataset.mode]));
  b.addEventListener('click', () => setThemeMode(b.dataset.mode));
});
const refreshTheme = () => {
  themeButtons.forEach((b) => b.classList.toggle('on', b.dataset.mode === getThemeMode()));
  for (const v of [viewer, cutPage.viewer, machinePage.viewer, simPage.viewer, controlPage.viewer, toolsPage.viewer]) v.setTheme(resolvedTheme());};
document.addEventListener('fm:theme', refreshTheme);

// ------------------------------------------------------------ sections (Préparation / Découpe / Machine)
let section = 'prep';
async function showSection(name) {
  if (name === section) return;
  if (section === 'machine' && !(await machinePage.confirmLeave())) return;
  await machines.ready;
  if ((name === 'cut' || name === 'sim' || name === 'control' || name === 'outils') && !machines.current) {
    toast('Aucune machine enregistrée : crée d’abord ta machine.', 'warn', 6000);
    name = 'machine';
  }
  if (section === 'sim') simPage.pause(); // on quitte la simulation : lecture en pause
  if (section === 'outils') toolsPage.pause();
  const PAGE = { prep: 'Préparation', cut: 'Découpe', sim: 'Simulation', control: 'Commande', outils: 'Outils', machine: 'Machine' };
  perfBegin(`Passage ${PAGE[section]} → ${PAGE[name]}`);
  section = name;
  perfTime('changement de page', () => {
    for (const id of ['prep', 'cut', 'sim', 'control', 'outils', 'machine']) $(id).classList.toggle('hidden', id !== name);
    document.querySelectorAll('#steps .step').forEach((b) => b.classList.toggle('active', b.dataset.step === name));
  });
  perfTime('ouverture de la page', () => {
    if (name === 'cut') cutPage.open();
    if (name === 'machine') machinePage.open();
    if (name === 'sim') simPage.open();
    if (name === 'control') controlPage.open();
    if (name === 'outils') toolsPage.open();
  });
}
const machinePage = createMachinePage({
  listEl: $('machine-list'), formEl: $('machine-form'), viewEl: $('machine-view'), axesEl: $('machine-axes'),
  onUse: () => {},
});
const cutPage = createCutPage({
  machineEl: $('cut-machine'), listEl: $('cut-list'), toolsEl: $('cut-tools'), viewEl: $('cut-view'),
  onManageMachines: () => showSection('machine'),
  onSimulate: () => showSection('sim'),
  // Bloc de mousse : réglé dans Préparation (outil « Bloc de matière » sur la pièce)
  onEditBlock: (id) => { store.select([id], 'replace'); toolsPanel.openTool('block'); showSection('prep'); },
});
const simPage = createSimPage({
  listEl: $('sim-list'), infoEl: $('sim-info'), viewEl: $('sim-view'), sideEl: $('sim-side'),
  onEdit: () => showSection('cut'),
});
const controlPage = createControlPage({
  leftEl: $('ctl-left'), viewEl: $('ctl-view'), rightEl: $('ctl-right'),
  onMachine: () => showSection('machine'),
});
const toolsPage = createToolsPage({ leftEl: $('tools-left'), viewEl: $('tools-view'), rightEl: $('tools-right') });
// Pages machine : vue de face = devant la machine (on voit les deux tours), droite = côté de la tour droite
for (const v of [cutPage.viewer, machinePage.viewer, simPage.viewer, controlPage.viewer, toolsPage.viewer]) v.setViewMode('machine');
document.querySelectorAll('[data-tools-view]').forEach((b) => b.addEventListener('click', () => toolsPage.setView(b.dataset.toolsView)));
document.querySelectorAll('[data-ctl-view]').forEach((b) => b.addEventListener('click', () => controlPage.setView(b.dataset.ctlView)));
document.querySelectorAll('[data-sim-view]').forEach((b) => b.addEventListener('click', () => simPage.setView(b.dataset.simView)));
document.querySelectorAll('[data-sim-show]').forEach((b) => b.addEventListener('click', () => {
  b.classList.toggle('on');
  simPage.setShow(b.dataset.simShow, b.classList.contains('on'));
}));
document.querySelectorAll('#steps .step').forEach((b) => b.addEventListener('click', () => { if (!b.disabled) showSection(b.dataset.step); }));
document.querySelectorAll('[data-cut-view]').forEach((b) => b.addEventListener('click', () => cutPage.setView(b.dataset.cutView)));
document.querySelectorAll('[data-machine-view]').forEach((b) => b.addEventListener('click', () => machinePage.setView(b.dataset.machineView)));
// Double-clic sur Face / Dessus / Droite : vue opposée (Arrière / Dessous / Gauche), le bouton garde son nom
const OPPOSITE_VIEW = { face: 'arriere', dessus: 'dessous', droite: 'gauche' };
function bindOppositeView(key, apply) {
  document.querySelectorAll(`[data-${key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}]`).forEach((b) => {
    const opp = OPPOSITE_VIEW[b.dataset[key]];
    if (!opp) return;
    b.title = `${b.title ? b.title + ' · ' : ''}Double-clic : vue opposée`;
    b.addEventListener('dblclick', () => apply(opp));
  });
}
bindOppositeView('toolsView', (n) => toolsPage.setView(n));
bindOppositeView('ctlView', (n) => controlPage.setView(n));
bindOppositeView('simView', (n) => simPage.setView(n));
bindOppositeView('cutView', (n) => cutPage.setView(n));
bindOppositeView('machineView', (n) => machinePage.setView(n));

// Perspective / parallèle : un seul réglage pour toutes les vues, mémorisé
function setProjection(mode) {
  for (const v of [viewer, cutPage.viewer, machinePage.viewer, simPage.viewer, controlPage.viewer, toolsPage.viewer]) v.setProjection(mode);
  document.querySelectorAll('[data-projection]').forEach((b) => b.classList.toggle('on', b.dataset.projection === mode));
  localStorage.setItem('fm.projection', mode);
}
document.querySelectorAll('[data-projection]').forEach((b) => b.addEventListener('click', () => setProjection(b.dataset.projection)));
setProjection(localStorage.getItem('fm.projection') === 'ortho' ? 'ortho' : 'perspective');
refreshTheme();

// ------------------------------------------------------------ projet
const project = createProjectMenu({
  viewer, nameEl: $('project-name'), newBtn: $('btn-new'), openBtn: $('btn-open'), saveBtn: $('btn-save'),
  getBounds: visibleBounds,
});

// ------------------------------------------------------------ import
async function importFile(file) {
  const ext = file.name.toLowerCase().split('.').pop();
  try {
    if (ext === 'foam') {
      await project.openFile(file);
    } else if (['step', 'stp', 'iges', 'igs'].includes(ext)) {
      const quality = $('step-quality').value;
      const items = await busy(`Lecture de ${file.name}…`, async () => readStep(await file.arrayBuffer(), file.name, quality));
      if (!items.length) return toast('Aucun volume trouvé dans ce fichier.', 'warn');
      const pieces = items.map((it) => makePiece({ name: it.name, mesh: it.mesh, color: it.color, source: it.group }));
      store.addPieces(pieces, 'Import ' + file.name);
      viewer.fit(visibleBounds());
      const open = items.filter((it) => countOpenEdges(it.mesh) > 0).length;
      toast(`${file.name} : ${pieces.length} pièce(s) importée(s).`);
      if (open) toast(`${open} volume(s) ne sont pas fermés (surfaces). Les coupes risquent d'avoir des faces manquantes.`, 'warn', 7000);
    } else if (PROFILE_EXT.includes(ext)) {
      const drawing = await busy(`Lecture de ${file.name}…`, async () => readProfileFile(file));
      if (!drawing.loops.length) {
        const extra = drawing.openChains.length ? ` (${drawing.openChains.length} tracé(s) ouvert(s) trouvés : vérifie que les profils sont bien fermés)` : '';
        return toast(`Aucun contour fermé dans ${file.name}${extra}.`, 'error', 7000);
      }
      openLoftDialog({ fileName: file.name, drawing });
    } else {
      toast('Format non pris en charge : .' + ext, 'error');
    }
  } catch (e) {
    console.error(e);
    toast(`Import de ${file.name} impossible : ${e.message}`, 'error', 8000);
  }
}

const input = $('file-input');
input.addEventListener('change', () => { for (const f of input.files) importFile(f); input.value = ''; });
const dz = $('dropzone');
$('dropzone').querySelector('.dz-icon').append(icon('upload'));
['dragenter', 'dragover'].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
['dragleave', 'drop'].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); if (t === 'drop' || !e.relatedTarget) dz.classList.remove('drag'); }));
document.addEventListener('drop', (e) => { for (const f of e.dataTransfer.files) importFile(f); });

$('btn-loft').prepend(icon('wing'));
$('btn-loft').addEventListener('click', () => openLoftDialog());

// ------------------------------------------------------------ barre de vue
document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => viewer.setView(b.dataset.view, focusBounds())));
bindOppositeView('view', (n) => viewer.setView(n, focusBounds()));
$('btn-fit').addEventListener('click', () => viewer.fit(focusBounds()));
const wire = $('btn-wire');
wire.addEventListener('click', () => { wire.classList.toggle('on'); viewer.setWireframe(wire.classList.contains('on')); });
const gc = $('btn-group-colors');
gc.classList.toggle('on', groupColors);
gc.addEventListener('click', () => {
  groupColors = !groupColors;
  gc.classList.toggle('on', groupColors);
  localStorage.setItem('fm.groupColors', groupColors ? '1' : '0');
  syncViewer();
  if (groupColors && !store.groups.length) toast('Aucun groupe pour l’instant : sélectionne des pièces puis clique sur « Groupe » (Ctrl+G).', 'warn', 6000);
});

// ------------------------------------------------------------ annuler / rétablir
const undoBtn = $('btn-undo'), redoBtn = $('btn-redo');
undoBtn.append(icon('undo'));
redoBtn.append(icon('redo'));
$('btn-settings').append(icon('sliders'));
$('btn-settings').addEventListener('click', openSettingsDialog);
$('btn-news').append(icon('gift'));
$('btn-news').addEventListener('click', () => openNewsDialog());
initPerfLog();
// Nouvelle version publiée pendant que le site est ouvert : on le signale (pas de rechargement forcé,
// le projet en cours n'est peut-être pas enregistré). Vérifié au retour sur l'onglet, au plus toutes les 5 min.
if (window.fmCheckUpdate) {
  let lastCheck = Date.now(), shown = false;
  const check = () => {
    if (shown || document.hidden || Date.now() - lastCheck < 5 * 60 * 1000) return;
    lastCheck = Date.now();
    window.fmCheckUpdate(() => {
      if (shown) return;
      shown = true;
      const bar = h('div', { class: 'update-bar' },
        h('span', {}, 'Une nouvelle version de FoamMaker est disponible.'),
        h('button', { class: 'btn primary', onclick: () => {
          const u = new URL(location.href);
          u.searchParams.set('fmv', Date.now().toString(36));
          location.replace(u.toString()); // le navigateur demande confirmation si le projet n'est pas enregistré
        } }, 'Recharger'),
        h('button', { class: 'btn', onclick: () => bar.remove() }, 'Plus tard'));
      document.body.append(bar);
    });
  };
  document.addEventListener('visibilitychange', check);
  window.addEventListener('focus', check);
  setInterval(check, 60 * 1000);
}
// Shaders des autres pages compilés en arrière-plan, une page après l'autre, quand l'application est au repos :
// le premier passage sur Découpe, Simulation… ne bloque plus l'écran.
(async () => {
  const idle = () => new Promise((r) => (window.requestIdleCallback ? requestIdleCallback(r, { timeout: 3000 }) : setTimeout(r, 500)));
  await idle();
  for (const v of [cutPage.viewer, simPage.viewer, machinePage.viewer, toolsPage.viewer, controlPage.viewer]) {
    await v.prewarm();
    await idle();
  }
})();
showNewsIfUpdated();
const refreshHistory = () => {
  undoBtn.disabled = !store.undoStack.length;
  redoBtn.disabled = !store.redoStack.length;
  undoBtn.title = store.undoStack.length ? `Annuler : ${store.undoStack[store.undoStack.length - 1].label} (Ctrl+Z)` : 'Annuler (Ctrl+Z)';
  redoBtn.title = store.redoStack.length ? `Rétablir : ${store.redoStack[store.redoStack.length - 1].label} (Ctrl+Y)` : 'Rétablir (Ctrl+Y)';
};
store.addEventListener('change', refreshHistory);
undoBtn.addEventListener('click', () => store.undo());
redoBtn.addEventListener('click', () => store.redo());

// ------------------------------------------------------------ raccourcis clavier
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea') || $('modal-root').childElementCount || document.querySelector('.modal-backdrop')) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (e.key.toLowerCase() === 'p' && !e.ctrlKey && !e.metaKey && !e.altKey) { setProjection(viewer.projection === 'ortho' ? 'perspective' : 'ortho'); return; }
  if (section === 'machine') return; // la machine se modifie en brouillon, sans historique
  // Annuler / rétablir : Préparation et Découpe
  if (ctrl && k === 'z' && !e.shiftKey) { e.preventDefault(); store.undo(); return; }
  if (ctrl && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); store.redo(); return; }
  if (section !== 'prep') return;
  if (ctrl && k === 'a') { e.preventDefault(); store.select(store.pieces.filter((p) => p.visible).map((p) => p.id)); }
  else if (k === 'delete' && store.selection.size) store.removePieces([...store.selection]);
  else if (k === 'escape') store.select([]);
  else if (k === 'f') viewer.fit(focusBounds());
  else if (k === 'w') wire.click();
  else if (k === 'g' && ctrl) { e.preventDefault(); newGroupFromSelection(); }
  else if (k === 'g') gc.click();
  else if (k === 'h' && store.selection.size) store.setVisible([...store.selection], false);
  else if (k === 'h' && e.altKey) store.setVisible(store.pieces.map((p) => p.id), true);
});

syncViewer();
refreshHistory();
