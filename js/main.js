// FoamMaker — point d'entrée de l'application.
// Crée la vue 3D et les panneaux de la page Préparation, puis les autres pages (Découpe, Simulation,
// Commande, Outils, Machine), et branche ce qui est commun : navigation entre les pages, thème,
// projection, import de fichiers, annuler / rétablir, raccourcis clavier, avis de mise à jour.
//
// Ce fichier s'exécute de haut en bas au chargement : l'ordre des sections compte (les écouteurs
// sont appelés dans l'ordre où ils ont été posés).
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
import { createMaterialsPage } from './ui/materialsPage.js';
import { openImportDialog } from './ui/backupDialog.js';
import { openLibraryDialog } from './ui/libraryDialog.js';
import { BACKUP_EXT } from './io/backup.js';
import { createSimPage } from './ui/simPage.js';
import { createNestPage } from './ui/nestPage.js';
import { current } from './cut/current.js';
import { createControlPage } from './ui/controlPage.js';
import { createToolsPage } from './ui/toolsPage.js';
import { createAeroPage } from './ui/aeroPage.js';
import { openSettingsDialog } from './ui/settingsDialog.js';
import { openNewsDialog, showNewsIfUpdated } from './ui/newsDialog.js';
import { machines } from './machine/machineStore.js';
import { originFront } from './machine/machine.js';
import { countOpenEdges } from './geometry/mesh.js';

/** Pages de l'application : identifiant (aussi l'id de leur élément dans index.html) -> nom affiché. */
const PAGE_TITLES = {
  prep: 'Préparation',
  nest: 'Mise en bloc',
  cut: 'Découpe',
  sim: 'Simulation',
  control: 'Commande',
  outils: 'Outils',
  machine: 'Machine',
  materials: 'Matériaux',
  aero: 'Soufflerie',
};
const PAGE_IDS = ['prep', 'nest', 'cut', 'sim', 'control', 'outils', 'aero', 'machine', 'materials'];
/** Pages qui ne s'ouvrent pas sans machine enregistrée. */
const PAGES_NEEDING_MACHINE = ['cut', 'sim', 'control', 'outils'];

const STEP_EXT = ['step', 'stp', 'iges', 'igs'];
const UNGROUPED_COLOR = '#9aa1ad';   // pièce sans groupe, quand les couleurs de groupe sont affichées
const THEME_ICONS = { light: 'sun', dark: 'moon', system: 'monitor' };
/** Vue opposée de chaque bouton de vue (obtenue par double-clic). */
const OPPOSITE_VIEW = { face: 'arriere', dessus: 'dessous', droite: 'gauche' };

const UPDATE_CHECK_MIN_INTERVAL_MS = 5 * 60 * 1000;
const UPDATE_CHECK_POLL_MS = 60 * 1000;
const IDLE_TIMEOUT_MS = 3000;        // attente maximale d'un moment de repos du navigateur
const IDLE_FALLBACK_MS = 500;        // navigateurs sans requestIdleCallback

const $ = (id) => document.getElementById(id);

/** Pose le même écouteur de clic sur tous les éléments du sélecteur ; handler(element). */
function onClickAll(selector, handler) {
  document.querySelectorAll(selector).forEach((element) => {
    element.addEventListener('click', () => handler(element));
  });
}

// ------------------------------------------------------------ vue 3D
const viewer = new Viewer($('viewport'));
const visibleBounds = () => selectionBounds(store.pieces.filter((p) => p.visible));
/** Ce que cadrent les boutons de vue : la sélection, sinon tout ce qui est visible. */
const focusBounds = () => (store.selection.size ? selectionBounds(store.selected()) : visibleBounds());

viewer.onPick = (id, e) => {
  const multi = e.ctrlKey || e.metaKey || e.shiftKey;
  if (id === null) {
    if (!multi) store.select([]);
    return;
  }
  store.select([id], multi ? 'toggle' : 'replace');
};

// Couleurs d'affichage : celles des pièces, ou celles de leur groupe (gris si sans groupe)
let groupColors = localStorage.getItem('fm.groupColors') === '1';
const colorOf = (piece) => {
  if (!groupColors) return piece.color;
  const group = store.group(piece.groupId);
  return group ? group.color : UNGROUPED_COLOR;
};

/** Met la vue 3D, l'écran vide et la barre d'état à jour avec le contenu du store. */
function syncViewer() {
  viewer.sync(store.pieces, store.selection, colorOf);
  $('empty-state').classList.toggle('hidden', store.pieces.length > 0);
  updateStatus();
}
store.addEventListener('change', syncViewer);
store.addEventListener('selection', syncViewer);
document.addEventListener('fm:fit', () => viewer.fit(visibleBounds()));

/** Barre d'état : nombre de pièces (sélectionnées, sinon visibles), encombrement et triangles. */
function updateStatus() {
  const selected = store.selected();
  const bar = $('statusbar');
  bar.innerHTML = '';
  if (!store.pieces.length) return;
  const target = selected.length ? selected : store.pieces.filter((p) => p.visible);
  const triangles = target.reduce((sum, p) => sum + p.mesh.indices.length / 3, 0);
  const bounds = selectionBounds(target);
  bar.append(
    h('span', {}, selected.length ? `${selected.length} sélectionnée(s)` : `${target.length} pièce(s)`),
    h('span', {}, h('b', {}, dimsText(bounds))),
    h('span', {}, `${fmt(triangles, 0)} triangles`),
  );
}

// ------------------------------------------------------------ panneaux
createPiecesPanel({
  list: $('piece-list'),
  count: $('piece-count'),
  filter: $('piece-filter'),
  selectAll: $('btn-select-all'),
  selectNone: $('btn-select-none'),
  newGroupBtn: $('btn-new-group'),
});
const toolsPanel = createToolsPanel($('tools'), viewer);

// ------------------------------------------------------------ thème
const themeButtons = [...document.querySelectorAll('#theme-switch button')];
themeButtons.forEach((button) => {
  button.append(icon(THEME_ICONS[button.dataset.mode]));
  button.addEventListener('click', () => setThemeMode(button.dataset.mode));
});

/** Les vues 3D de toutes les pages (Préparation en premier). */
function allViewers() {
  return [viewer, cutPage.viewer, machinePage.viewer, simPage.viewer, controlPage.viewer, toolsPage.viewer, aeroPage.viewer];
}

/** Applique le thème courant : bouton allumé dans la barre, couleurs des vues 3D. */
function refreshTheme() {
  themeButtons.forEach((button) => button.classList.toggle('on', button.dataset.mode === getThemeMode()));
  for (const pageViewer of allViewers()) pageViewer.setTheme(resolvedTheme());
}
document.addEventListener('fm:theme', refreshTheme);

// ------------------------------------------------------------ pages (Préparation / Découpe / Machine…)
let section = 'prep';

/** Affiche une page. Peut être refusé (machine modifiée non enregistrée) ou dévié vers Machine. */
async function showSection(name) {
  if (name === section) return;
  if (section === 'machine' && !(await machinePage.confirmLeave())) return;
  await machines.ready;
  if (PAGES_NEEDING_MACHINE.includes(name) && !machines.current) {
    toast('Aucune machine enregistrée : crée d’abord ta machine.', 'warn', 6000);
    name = 'machine';
  }
  if (section === 'sim') simPage.pause(); // on quitte la simulation : lecture en pause
  if (section === 'outils') toolsPage.pause();
  if (section === 'aero') aeroPage.pause();
  perfBegin(`Passage ${PAGE_TITLES[section]} → ${PAGE_TITLES[name]}`);
  section = name;
  perfTime('changement de page', () => {
    for (const id of PAGE_IDS) $(id).classList.toggle('hidden', id !== name);
    document.querySelectorAll('#steps .step').forEach((step) => {
      step.classList.toggle('active', step.dataset.step === name);
    });
  });
  perfTime('ouverture de la page', () => {
    if (name === 'cut') cutPage.open();
    if (name === 'nest') nestPage.open();
    if (name === 'machine') machinePage.open();
    if (name === 'materials') materialsPage.open();
    if (name === 'sim') simPage.open();
    if (name === 'control') controlPage.open();
    if (name === 'outils') toolsPage.open();
    if (name === 'aero') aeroPage.open();
  });
}

const machinePage = createMachinePage({
  listEl: $('machine-list'),
  formEl: $('machine-form'),
  viewEl: $('machine-view'),
  axesEl: $('machine-axes'),
  onUse: () => {},
});
const materialsPage = createMaterialsPage({ listEl: $('materials-list'), formEl: $('materials-form') });
document.addEventListener('fm:restored', materialsPage.open);
const cutPage = createCutPage({
  machineEl: $('cut-machine'),
  listEl: $('cut-list'),
  toolsEl: $('cut-tools'),
  viewEl: $('cut-view'),
  onManageMachines: () => showSection('machine'),
  onSimulate: () => showSection('sim'),
  // Bloc de mousse : réglé dans Préparation (outil « Bloc de matière » sur la pièce)
  onEditBlock: (id) => {
    store.select([id], 'replace');
    toolsPanel.openTool('block');
    showSection('prep');
  },
  // Pièce rangée dans un bloc de plusieurs pièces : page Mise en bloc, sur ce bloc
  onNest: (id) => {
    current.id = id;
    showSection('nest');
  },
});
const nestPage = createNestPage({
  blocksEl: $('nest-blocks'),
  piecesEl: $('nest-pieces'),
  viewEl: $('nest-view'),
  toolsEl: $('nest-tools'),
  onCut: () => showSection('cut'),
});
const simPage = createSimPage({
  listEl: $('sim-list'),
  infoEl: $('sim-info'),
  viewEl: $('sim-view'),
  sideEl: $('sim-side'),
  // Modifier : réglages de coupe de la pièce ou du bloc, dans Découpe
  onEdit: () => showSection('cut'),
});
const controlPage = createControlPage({
  leftEl: $('ctl-left'),
  viewEl: $('ctl-view'),
  rightEl: $('ctl-right'),
  onMachine: () => showSection('machine'),
});
const toolsPage = createToolsPage({ leftEl: $('tools-left'), viewEl: $('tools-view'), rightEl: $('tools-right') });
const aeroPage = createAeroPage({ leftEl: $('aero-left'), viewEl: $('aero-view'), rightEl: $('aero-right') });

// Pages machine : vue de face = devant la machine (on voit les deux tours), droite = côté de la tour droite
for (const pageViewer of [cutPage.viewer, machinePage.viewer, simPage.viewer, controlPage.viewer, toolsPage.viewer]) {
  pageViewer.setViewMode('machine');
}
// Origine devant l'opérateur : les vues machine sont prises depuis l'origine (la page Machine suit la
// machine qu'elle affiche, voir machinePage.js)
const followMachineOrigin = () => {
  for (const pageViewer of [cutPage.viewer, simPage.viewer, controlPage.viewer, toolsPage.viewer]) {
    pageViewer.setMachineFront(originFront(machines.current));
  }
};
machines.addEventListener('change', followMachineOrigin);
followMachineOrigin();

// Boutons de vue (Iso, Face, Dessus…) et d'affichage de chaque page
onClickAll('[data-tools-view]', (button) => toolsPage.setView(button.dataset.toolsView));
onClickAll('[data-aero-view]', (button) => aeroPage.setView(button.dataset.aeroView));
onClickAll('[data-ctl-view]', (button) => controlPage.setView(button.dataset.ctlView));
onClickAll('[data-sim-view]', (button) => simPage.setView(button.dataset.simView));
onClickAll('[data-sim-show]', (button) => {
  const on = button.classList.toggle('on');
  // La pièce réelle remplace le modèle 3D ; on peut ensuite rallumer le modèle pour les superposer
  if (button.dataset.simShow === 'real') {
    document.querySelector('[data-sim-show="piece"]').classList.toggle('on', !on);
    simPage.setShow('piece', !on);
  }
  simPage.setShow(button.dataset.simShow, on);
});
onClickAll('#steps .step', (step) => {
  if (!step.disabled) showSection(step.dataset.step);
});
onClickAll('[data-cut-view]', (button) => cutPage.setView(button.dataset.cutView));
onClickAll('[data-machine-view]', (button) => machinePage.setView(button.dataset.machineView));

/**
 * Double-clic sur Face / Dessus / Droite : vue opposée (Arrière / Dessous / Gauche), le bouton garde son nom.
 * @param {string} key      nom de l'attribut data- des boutons, écrit comme dans `dataset` (ex. 'simView')
 * @param {Function} apply  apply(nomDeVue) : applique la vue à la page concernée
 */
function bindOppositeView(key, apply) {
  const attribute = 'data-' + key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
  document.querySelectorAll(`[${attribute}]`).forEach((button) => {
    const opposite = OPPOSITE_VIEW[button.dataset[key]];
    if (!opposite) return;
    button.title = `${button.title ? button.title + ' · ' : ''}Double-clic : vue opposée`;
    button.addEventListener('dblclick', () => apply(opposite));
  });
}
bindOppositeView('toolsView', (name) => toolsPage.setView(name));
bindOppositeView('aeroView', (name) => aeroPage.setView(name));
bindOppositeView('ctlView', (name) => controlPage.setView(name));
bindOppositeView('simView', (name) => simPage.setView(name));
bindOppositeView('cutView', (name) => cutPage.setView(name));
bindOppositeView('machineView', (name) => machinePage.setView(name));

/** Perspective / parallèle ('perspective' | 'ortho') : un seul réglage pour toutes les vues, mémorisé. */
function setProjection(mode) {
  for (const pageViewer of allViewers()) pageViewer.setProjection(mode);
  document.querySelectorAll('[data-projection]').forEach((button) => {
    button.classList.toggle('on', button.dataset.projection === mode);
  });
  localStorage.setItem('fm.projection', mode);
}
onClickAll('[data-projection]', (button) => setProjection(button.dataset.projection));
setProjection(localStorage.getItem('fm.projection') === 'ortho' ? 'ortho' : 'perspective');
refreshTheme();

// ------------------------------------------------------------ projet
const project = createProjectMenu({
  viewer,
  nameEl: $('project-name'),
  newBtn: $('btn-new'),
  openBtn: $('btn-open'),
  saveBtn: $('btn-save'),
  getBounds: visibleBounds,
});

// ------------------------------------------------------------ import
/** Importe un fichier 3D (STEP, IGES) : une pièce par volume trouvé. */
async function importStepFile(file) {
  const quality = $('step-quality').value;
  const items = await busy(
    `Lecture de ${file.name}…`,
    async () => readStep(await file.arrayBuffer(), file.name, quality),
  );
  if (!items.length) {
    toast('Aucun volume trouvé dans ce fichier.', 'warn');
    return;
  }
  const pieces = items.map((item) => (
    makePiece({ name: item.name, mesh: item.mesh, color: item.color, source: item.group })
  ));
  store.addPieces(pieces, 'Import ' + file.name);
  viewer.fit(visibleBounds());
  const openCount = items.filter((item) => countOpenEdges(item.mesh) > 0).length;
  toast(`${file.name} : ${pieces.length} pièce(s) importée(s).`);
  if (openCount) {
    toast(`${openCount} volume(s) ne sont pas fermés (surfaces). Les coupes risquent d'avoir des faces manquantes.`, 'warn', 7000);
  }
}

/** Importe un fichier de profils (DXF, DWG, DAT, COR) : ouvre la fenêtre « volume depuis des profils ». */
async function importProfileFile(file) {
  const drawing = await busy(`Lecture de ${file.name}…`, async () => readProfileFile(file));
  if (!drawing.loops.length) {
    const extra = drawing.openChains.length
      ? ` (${drawing.openChains.length} tracé(s) ouvert(s) trouvés : vérifie que les profils sont bien fermés)`
      : '';
    toast(`Aucun contour fermé dans ${file.name}${extra}.`, 'error', 7000);
    return;
  }
  openLoftDialog({ fileName: file.name, drawing });
}

/** Importe un fichier choisi ou déposé, selon son extension (projet .foam, sauvegarde, 3D, profils). */
async function importFile(file) {
  const ext = file.name.toLowerCase().split('.').pop();
  try {
    if (ext === 'foam') {
      await project.openFile(file);
    } else if (ext === BACKUP_EXT) {
      await openImportDialog(file);
    } else if (STEP_EXT.includes(ext)) {
      await importStepFile(file);
    } else if (PROFILE_EXT.includes(ext)) {
      await importProfileFile(file);
    } else {
      toast('Format non pris en charge : .' + ext, 'error');
    }
  } catch (e) {
    console.error(e);
    toast(`Import de ${file.name} impossible : ${e.message}`, 'error', 8000);
  }
}

const fileInput = $('file-input');
fileInput.addEventListener('change', () => {
  for (const file of fileInput.files) importFile(file);
  fileInput.value = '';
});

// Glisser-déposer : toute la fenêtre accepte les fichiers, la zone de dépôt s'allume pendant le survol
const dropzone = $('dropzone');
dropzone.querySelector('.dz-icon').append(icon('upload'));
['dragenter', 'dragover'].forEach((type) => document.addEventListener(type, (e) => {
  e.preventDefault();
  dropzone.classList.add('drag');
}));
['dragleave', 'drop'].forEach((type) => document.addEventListener(type, (e) => {
  e.preventDefault();
  // dragleave est aussi émis en passant d'un élément à l'autre : seule la sortie de la fenêtre compte
  if (type === 'drop' || !e.relatedTarget) dropzone.classList.remove('drag');
}));
document.addEventListener('drop', (e) => {
  for (const file of e.dataTransfer.files) importFile(file);
});

// ------------------------------------------------------------ bibliothèque de projets
$('btn-library').append(icon('library'));
$('btn-library').addEventListener('click', () => openLibraryDialog(project));
$('btn-library-import').prepend(icon('library'));
$('btn-library-import').addEventListener('click', () => openLibraryDialog(project));
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'b' || document.querySelector('#modal-root > *, .modal-backdrop')) return;
  const tag = document.activeElement && document.activeElement.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  e.preventDefault();
  openLibraryDialog(project);
});

$('btn-loft').prepend(icon('wing'));
$('btn-loft').addEventListener('click', () => openLoftDialog());

// ------------------------------------------------------------ barre de vue
onClickAll('[data-view]', (button) => viewer.setView(button.dataset.view, focusBounds()));
bindOppositeView('view', (name) => viewer.setView(name, focusBounds()));
$('btn-fit').addEventListener('click', () => viewer.fit(focusBounds()));

const wireButton = $('btn-wire');
wireButton.addEventListener('click', () => {
  wireButton.classList.toggle('on');
  viewer.setWireframe(wireButton.classList.contains('on'));
});

const groupColorsButton = $('btn-group-colors');
groupColorsButton.classList.toggle('on', groupColors);
groupColorsButton.addEventListener('click', () => {
  groupColors = !groupColors;
  groupColorsButton.classList.toggle('on', groupColors);
  localStorage.setItem('fm.groupColors', groupColors ? '1' : '0');
  syncViewer();
  if (groupColors && !store.groups.length) {
    toast('Aucun groupe pour l’instant : sélectionne des pièces puis clique sur « Groupe » (Ctrl+G).', 'warn', 6000);
  }
});

// ------------------------------------------------------------ barre du haut : réglages, nouveautés
const undoBtn = $('btn-undo');
const redoBtn = $('btn-redo');
undoBtn.append(icon('undo'));
redoBtn.append(icon('redo'));
$('btn-settings').append(icon('sliders'));
$('btn-settings').addEventListener('click', openSettingsDialog);
$('btn-news').append(icon('gift'));
$('btn-news').addEventListener('click', () => openNewsDialog());
initPerfLog();

// ------------------------------------------------------------ mise à jour du site
/** Recharge la page en contournant le cache (paramètre `fmv` différent à chaque fois). */
function reloadForUpdate() {
  const url = new URL(location.href);
  url.searchParams.set('fmv', Date.now().toString(36));
  location.replace(url.toString()); // le navigateur demande confirmation si le projet n'est pas enregistré
}

/** Bandeau « nouvelle version disponible », avec les boutons Recharger et Plus tard. */
function showUpdateBar() {
  const bar = h('div', { class: 'update-bar' },
    h('span', {}, 'Une nouvelle version de FoamMaker est disponible.'),
    h('button', { class: 'btn primary', onclick: reloadForUpdate }, 'Recharger'),
    h('button', { class: 'btn', onclick: () => bar.remove() }, 'Plus tard'));
  document.body.append(bar);
}

/**
 * Nouvelle version publiée pendant que le site est ouvert : on le signale (pas de rechargement forcé,
 * le projet en cours n'est peut-être pas enregistré). Vérifié au retour sur l'onglet, au plus toutes
 * les 5 min. `window.fmCheckUpdate` est posé par index.html (seulement quand la page est servie en http).
 */
function watchForUpdate() {
  let lastCheck = Date.now();
  let shown = false;
  const check = () => {
    if (shown || document.hidden || Date.now() - lastCheck < UPDATE_CHECK_MIN_INTERVAL_MS) return;
    lastCheck = Date.now();
    window.fmCheckUpdate(() => {
      if (shown) return;
      shown = true;
      showUpdateBar();
    });
  };
  document.addEventListener('visibilitychange', check);
  window.addEventListener('focus', check);
  setInterval(check, UPDATE_CHECK_POLL_MS);
}
if (window.fmCheckUpdate) watchForUpdate();

// ------------------------------------------------------------ préparation des shaders
/** Attend que le navigateur soit au repos. */
function whenIdle() {
  return new Promise((resolve) => {
    if (window.requestIdleCallback) requestIdleCallback(resolve, { timeout: IDLE_TIMEOUT_MS });
    else setTimeout(resolve, IDLE_FALLBACK_MS);
  });
}

/**
 * Shaders des autres pages compilés en arrière-plan, une page après l'autre, quand l'application est au
 * repos : le premier passage sur Découpe, Simulation… ne bloque plus l'écran.
 */
async function prewarmOtherPages() {
  await whenIdle();
  const viewers = [cutPage.viewer, simPage.viewer, machinePage.viewer, toolsPage.viewer, controlPage.viewer, aeroPage.viewer];
  for (const pageViewer of viewers) {
    await pageViewer.prewarm();
    await whenIdle();
  }
}
prewarmOtherPages();
showNewsIfUpdated();

// ------------------------------------------------------------ annuler / rétablir
/** Boutons Annuler / Rétablir : actifs s'il y a quelque chose à défaire, avec le nom de l'action en bulle. */
function refreshHistory() {
  const lastUndo = store.undoStack[store.undoStack.length - 1];
  const lastRedo = store.redoStack[store.redoStack.length - 1];
  undoBtn.disabled = !store.undoStack.length;
  redoBtn.disabled = !store.redoStack.length;
  undoBtn.title = store.undoStack.length ? `Annuler : ${lastUndo.label} (Ctrl+Z)` : 'Annuler (Ctrl+Z)';
  redoBtn.title = store.redoStack.length ? `Rétablir : ${lastRedo.label} (Ctrl+Y)` : 'Rétablir (Ctrl+Y)';
}
store.addEventListener('change', refreshHistory);
undoBtn.addEventListener('click', () => store.undo());
redoBtn.addEventListener('click', () => store.redo());

// ------------------------------------------------------------ raccourcis clavier
/** Raccourcis de la page Préparation (`key` en minuscules, `ctrl` : Ctrl ou Cmd enfoncée). */
function handlePrepShortcut(e, key, ctrl) {
  if (ctrl && key === 'a') {
    e.preventDefault();
    store.select(store.pieces.filter((p) => p.visible).map((p) => p.id));
  } else if (key === 'delete' && store.selection.size) {
    store.removePieces([...store.selection]);
  } else if (key === 'escape') {
    store.select([]);
  } else if (key === 'f') {
    viewer.fit(focusBounds());
  } else if (key === 'w') {
    wireButton.click();
  } else if (key === 'g' && ctrl) {
    e.preventDefault();
    newGroupFromSelection();
  } else if (key === 'g') {
    groupColorsButton.click();
  } else if (key === 'h' && store.selection.size) {
    store.setVisible([...store.selection], false);
  } else if (key === 'h' && e.altKey) {
    store.setVisible(store.pieces.map((p) => p.id), true);
  }
}

document.addEventListener('keydown', (e) => {
  // Pas de raccourci pendant une saisie ni quand une fenêtre est ouverte
  const typing = e.target.closest('input, select, textarea');
  if (typing || $('modal-root').childElementCount || document.querySelector('.modal-backdrop')) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (key === 'p' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    setProjection(viewer.projection === 'ortho' ? 'perspective' : 'ortho');
    return;
  }
  if (section === 'machine') return; // la machine se modifie en brouillon, sans historique
  // Annuler / rétablir : Préparation et Découpe
  if (ctrl && key === 'z' && !e.shiftKey) {
    e.preventDefault();
    store.undo();
    return;
  }
  if (ctrl && (key === 'y' || (key === 'z' && e.shiftKey))) {
    e.preventDefault();
    store.redo();
    return;
  }
  if (section !== 'prep') return;
  handlePrepShortcut(e, key, ctrl);
});

syncViewer();
refreshHistory();
