// Page « Simulation & G-code » : lecture de la découpe sur le modèle de la machine.
// La saignée apparaît dans le bloc ; à droite, le G-code défile (pas à pas possible)
// ou, au choix, deux vues en bout montrent le travail en 2D.
//
// Ce fichier tient l'état de la lecture et relie les morceaux de la page :
//   simScene.js  scène 3D de la découpe (bloc, pièce, saignée, tracés)
//   simReal.js   pièce réelle (mousse restante) colorée selon l'écart au modèle, et sa légende
//   simInfo.js   colonne de gauche (résumé, fichier G-code, vérifications)
//   simSide.js   panneau de droite (position du fil, onglets), avec simCode.js (liste du G-code)
//                et simFaces.js (vues en bout)
import * as THREE from 'three';
import { h, icon } from './dom.js';
import { createDeferredQueue, deferredDot } from './deferred.js';
import { perfTime } from '../core/perfLog.js';
import { formatDuration } from '../core/format.js';
import { generateGcode, lineAt, gcodeFileName } from '../cut/gcode.js';
import { Viewer } from '../viewer/viewer.js';
import { store } from '../core/store.js';
import { machines } from '../machine/machineStore.js';
import { materials } from '../cut/materials.js';
import { poseAt } from '../cut/path.js';
import { worstLevel, cutSettings } from '../cut/job.js';
import { itemById, layoutItem, itemPath, isBlock, cutItems } from '../cut/items.js';
import { realPiece } from '../cut/realPiece.js';
import { current } from '../cut/current.js';
import {
  HOT_WIRE_COLOR, COLD_WIRE_COLOR, createMachineModelSlot, clearGroup, blockCenter,
} from './machineScene.js';
import { buildCutScene, updateCutScene, showRealMesh } from './simScene.js';
import { createRealMesh, realLegend } from './simReal.js';
import { renderCutInfo, downloadText, copyGcode } from './simInfo.js';
import { createSidePanel } from './simSide.js';

const PLAYBACK_SPEEDS = [1, 5, 10, 25, 50, 100];   // accélérations proposées (× temps réel)
const DEFAULT_SPEED = 10;
const SLIDER_STEPS = 1000;                         // le curseur de lecture va de 0 à 1000
/** Bouton pas à pas maintenu : attente avant de défiler, puis temps entre deux lignes (ms). */
const HOLD_DELAY = 400;
const HOLD_INTERVAL = 50;
const ARROW_KEYS = /^Arrow(Up|Down|Left|Right)$/;

/** Lance `action` à l'appui sur le bouton, puis en continu tant qu'il reste appuyé. */
function repeatWhileHeld(button, action) {
  let timer = 0;
  const stop = () => {
    clearTimeout(timer);
    timer = 0;
  };
  const repeat = () => {
    action();
    timer = setTimeout(repeat, HOLD_INTERVAL);
  };
  button.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    stop();
    button.setPointerCapture(event.pointerId); // le relâchement est reçu même hors du bouton
    action();
    timer = setTimeout(repeat, HOLD_DELAY);
  });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) button.addEventListener(name, stop);
  window.addEventListener('blur', stop);
  // Appui long au doigt : pas de menu du navigateur
  button.addEventListener('contextmenu', (event) => event.preventDefault());
  // Clic au clavier (detail 0) ; celui de la souris est déjà traité à l'appui
  button.addEventListener('click', (event) => {
    if (event.detail === 0) action();
  });
}

/**
 * Crée la page.
 * @param {object} elements
 * @param {HTMLElement} elements.listEl  liste des pièces (colonne de gauche)
 * @param {HTMLElement} elements.infoEl  résumé de la découpe (colonne de gauche)
 * @param {HTMLElement} elements.viewEl  vue 3D
 * @param {HTMLElement} elements.sideEl  panneau de droite
 * @param {() => void} elements.onEdit  bouton « Modifier les réglages »
 * @returns {{open: () => Promise<void>, pause: () => void, viewer: Viewer,
 *   setView: (name: string) => void, setShow: (key: 'machine'|'piece'|'real', on: boolean) => void}}
 *   open : à appeler quand la page s'affiche ; pause : arrête la lecture ; setView : vue 3D nommée
 *   (« bloc » cadre le bloc) ; setShow : montre ou cache la machine, le modèle 3D ou la pièce réelle
 */
export function createSimPage({ listEl, infoEl, viewEl, sideEl, onEdit }) {
  const viewer = new Viewer(viewEl);
  const scene = new THREE.Group();
  viewer.scene.add(scene);
  const show = { machine: true, piece: true, real: false };
  const machineModel = createMachineModelSlot(viewer, (model) => {
    model.root.visible = show.machine;
  });

  // État de la lecture
  const sim = {
    path: null,        // trajectoire de la pièce affichée (null si elle est vide)
    job: null,         // travail mis en place (bloc, réglages)
    gcode: null,       // programme généré
    cutScene: null,    // objets 3D animés (voir simScene.js)
    pieceId: null,     // pièce affichée : en changer ramène la lecture au début
    time: 0,           // instant affiché (s depuis le départ)
    playing: false,
    speed: DEFAULT_SPEED,
    lastTick: 0,       // horloge du dernier pas de lecture (ms, performance.now)
    pickedLine: null,  // ligne de G-code choisie en pas à pas (null = déduite du temps)
  };
  const bar = createPlaybackBar();
  const legendSlot = h('div', { class: 'real-slot' });
  viewEl.append(bar.el, legendSlot);
  const side = createSidePanel(sideEl, sim, { machine, redraw, goToLine, currentLine });

  function machine() {
    return machines.current;
  }

  /** Pièce ou bloc choisi (voir cut/items.js). */
  function piece() {
    return itemById(current.id);
  }

  // ---------------------------------------------------------------- liste et résumé
  const statusQueue = createDeferredQueue();

  function renderList() {
    listEl.innerHTML = '';
    statusQueue.reset();
    if (!store.pieces.length) {
      listEl.append(h('li', { class: 'list-empty' }, 'Aucune pièce à simuler.'));
      return;
    }
    // Blocs de plusieurs pièces d'abord ; leurs pièces ne sont pas proposées seules
    const { blocks, pieces: free } = cutItems();
    if (blocks.length) {
      listEl.append(h('li', { class: 'group-row static' },
        h('span', { class: 'g-swatch empty' }),
        h('span', { class: 'g-name' }, 'Blocs'),
        h('span', { class: 'g-count' }, blocks.length)));
      for (const block of blocks) listEl.append(pieceRow(block, true));
    }
    const freeIds = new Set(free.map((p) => p.id));
    for (const group of store.groups) {
      const pieces = store.piecesOfGroup(group.id).filter((p) => freeIds.has(p.id));
      if (!pieces.length) continue;
      listEl.append(h('li', { class: 'group-row static' },
        h('span', { class: 'g-swatch', style: { background: group.color } }),
        h('span', { class: 'g-name' }, group.name),
        h('span', { class: 'g-count' }, pieces.length)));
      for (const p of pieces) listEl.append(pieceRow(p, true));
    }
    const loose = free.filter((p) => p.groupId === null);
    if (loose.length && (store.groups.length || blocks.length)) {
      listEl.append(h('li', { class: 'group-row static loose' },
        h('span', { class: 'g-swatch empty' }),
        h('span', { class: 'g-name' }, 'Sans groupe'),
        h('span', { class: 'g-count' }, loose.length)));
    }
    for (const p of loose) listEl.append(pieceRow(p, store.groups.length > 0 || blocks.length > 0));
  }

  /** Ligne d'une pièce dans la liste, avec sa pastille d'état. */
  function pieceRow(p, indent) {
    const m = machine();
    // État de chaque pièce (trajectoire complète) : calculé après l'affichage de la page
    const dot = m
      ? deferredDot(statusQueue, h, () => {
        const job = layoutItem(p, m);
        const path = itemPath(p, job, m);
        return worstLevel([...job.checks, ...path.checks]);
      })
      : h('span', { class: 'status-dot ok' });
    const row = h('li', { class: 'piece' + (indent ? ' indent' : '') + (p.id === current.id ? ' sel' : '') },
      h('span', { class: 'swatch', style: { background: p.color } }),
      h('div', { class: 'p-text' },
        h('div', { class: 'p-name' }, p.name),
        isBlock(p) ? h('div', { class: 'p-sub' }, `${p.members.length} pièce${p.members.length > 1 ? 's' : ''}`) : null),
      dot);
    row.addEventListener('click', () => {
      current.id = p.id;
      renderAll(); // la vue ne bouge pas
    });
    return row;
  }

  function renderInfo() {
    infoEl.innerHTML = '';
    const { path, job, gcode } = sim;
    const p = piece();
    if (!p || !path || !job) return;
    renderCutInfo(infoEl, { path, job, gcode, machine: machine() }, {
      onEdit,
      onDownload: () => {
        if (sim.gcode) downloadText(sim.gcode.text, gcodeFileName(piece().name));
      },
      onCopy: () => {
        if (sim.gcode) copyGcode(sim.gcode.text);
      },
      onSpindle: isBlock(p) ? null : (on) => setSpindle(p, on),
    });
  }

  /** Broche rotative activée ou non pour la pièce (machine 5 axes). */
  function setSpindle(p, on) {
    const cut = structuredClone(cutSettings(p));
    cut.spindle.on = on;
    sim.time = 0;
    sim.playing = false;
    store.updatePiece(p.id, { cut }, on ? 'Broche rotative' : 'Coupe normale');
  }

  // ---------------------------------------------------------------- scène
  /** Recalcule la trajectoire et le G-code de la pièce courante, et reconstruit la scène 3D. */
  function renderScene() {
    clearGroup(scene);
    sim.cutScene = null;
    const p = piece();
    const m = machine();
    sim.path = null;
    sim.job = null;
    if (!p || !m) {
      renderReal();
      applySim();
      return;
    }
    const job = layoutItem(p, m);
    const path = itemPath(p, job, m);
    if (p.id !== sim.pieceId) {
      sim.pieceId = p.id;
      sim.time = 0;
      sim.playing = false;
    }
    sim.job = job;
    sim.path = path.frames.length ? path : null;
    sim.pickedLine = null;
    sim.gcode = sim.path ? generateGcode(path, m, { name: p.name }) : null;
    side.setCode(sim.gcode);

    const material = materials.resolve(job.cut.materialId);
    if (machineModel.model) machineModel.model.setSpindleMounted(!!job.rotary);
    if (sim.path) sim.time = Math.min(sim.time, path.duration);
    sim.cutScene = buildCutScene(scene, {
      job,
      path,
      blockColor: material.color,
      pieceColor: isBlock(p) ? p.color : (store.group(p.groupId) || p).color,
      showPiece: show.piece,
    });

    renderReal();

    // Premier affichage : machine entière ; « Bloc » pour s'approcher
    if (!machineModel.fitted && machineModel.model) {
      setView('iso');
      machineModel.fitted = true;
    }
    applySim();
  }

  /** Montre ou retire la pièce réelle et sa légende, selon show.real. */
  function renderReal() {
    legendSlot.innerHTML = '';
    if (!sim.cutScene) return;
    const real = show.real ? perfTime('pièce réelle', () => realPiece(sim.job, sim.path)) : null;
    showRealMesh(sim.cutScene, real && createRealMesh(real));
    if (show.real) legendSlot.append(realLegend(real));
    // Sans pièce réelle à montrer, le modèle reste visible
    sim.cutScene.pieceMesh.visible = show.piece || (show.real && !real);
  }

  // ---------------------------------------------------------------- lecture
  /** Barre de lecture posée sur la vue 3D : début, pas à pas, lecture, fin, curseur, temps, vitesse. */
  function createPlaybackBar() {
    const play = h('button', { class: 'icon-btn sim-play', title: 'Lecture / pause (Espace)' });
    const slider = h('input', { type: 'range', min: 0, max: SLIDER_STEPS, step: 1, value: 0 });
    const time = h('span', { class: 'sim-time' });
    const speed = h('select', { title: 'Vitesse de lecture' },
      ...PLAYBACK_SPEEDS.map((v) => h('option', { value: v, selected: v === DEFAULT_SPEED }, `× ${v}`)));
    const restart = h('button', { class: 'icon-btn', title: 'Revenir au début' }, icon('undo'));
    const end = h('button', { class: 'icon-btn', title: 'Aller à la fin' }, icon('redo'));
    const previousLine = h('button', { class: 'icon-btn', title: 'Ligne de G-code précédente (↑)' },
      icon('chevronLeft'));
    const nextLine = h('button', { class: 'icon-btn', title: 'Ligne de G-code suivante (↓)' }, icon('chevron'));
    const el = h('div', { class: 'sim-bar hidden' }, restart, previousLine, play, nextLine, end, slider, time, speed);

    repeatWhileHeld(previousLine, () => stepLine(-1));
    repeatWhileHeld(nextLine, () => stepLine(1));
    play.addEventListener('click', () => togglePlay());
    restart.addEventListener('click', () => {
      sim.time = 0;
      sim.pickedLine = null;
      sim.playing = false;
      applySim();
    });
    end.addEventListener('click', () => {
      if (!sim.path) return;
      sim.time = sim.path.duration;
      sim.pickedLine = null;
      sim.playing = false;
      applySim();
    });
    slider.addEventListener('input', () => {
      if (!sim.path) return;
      sim.time = (slider.value / SLIDER_STEPS) * sim.path.duration;
      sim.pickedLine = null;
      applySim();
    });
    speed.addEventListener('change', () => {
      sim.speed = +speed.value;
      speed.blur();
    });
    return { el, play, slider, time };
  }

  /** Pas à pas : va à la fin de la ligne de G-code suivante / précédente. */
  function stepLine(direction) {
    if (!sim.gcode) return;
    const lastLine = sim.gcode.lines.length - 1;
    goToLine(Math.max(0, Math.min(lastLine, currentLine() + direction)));
  }

  /** Arrête la lecture et place la simulation à la fin de la ligne de G-code `index`. */
  function goToLine(index) {
    sim.playing = false;
    sim.pickedLine = index;
    sim.time = sim.gcode.lines[index].tEnd;
    applySim();
  }

  /** Indice de la ligne de G-code en cours : celle choisie en pas à pas, sinon celle de l'instant affiché. */
  function currentLine() {
    return sim.pickedLine ?? lineAt(sim.gcode.lines, sim.time);
  }

  function togglePlay() {
    if (!sim.path) return;
    sim.pickedLine = null;
    if (!sim.playing && sim.time >= sim.path.duration) sim.time = 0;
    sim.playing = !sim.playing;
    sim.lastTick = performance.now();
    if (sim.playing) requestAnimationFrame(tick);
    applySim();
  }

  /** Un pas de lecture : avance le temps selon l'horloge et la vitesse choisie, jusqu'à la fin. */
  function tick(now) {
    if (!sim.playing || !sim.path) return;
    sim.time = Math.min(sim.path.duration, sim.time + ((now - sim.lastTick) / 1000) * sim.speed);
    sim.pickedLine = null;
    sim.lastTick = now;
    if (sim.time >= sim.path.duration) sim.playing = false;
    applySim();
    if (sim.playing) requestAnimationFrame(tick);
  }

  /** Met tout à l'instant sim.time : machine, saignée, tracés, vues en bout, barre. */
  function applySim() {
    bar.el.classList.toggle('hidden', !sim.path);
    if (!sim.path) {
      side.draw(null);
      return;
    }
    const path = sim.path;
    const pose = poseAt(path, sim.time);
    const model = machineModel.model;
    if (model) {
      model.setPose({ x: pose.L.x, y: pose.L.y, u: pose.R.x, v: pose.R.y, a: pose.r || 0 });
      model.wire.material.color.set(pose.cut ? HOT_WIRE_COLOR : COLD_WIRE_COLOR);
    }
    const passed = updateCutScene(sim.cutScene, path, pose, sim.time);

    showPlayIcon(sim.playing ? 'pause' : 'play');
    bar.slider.value = path.duration ? Math.round((sim.time / path.duration) * SLIDER_STEPS) : 0;
    const time = `${formatDuration(sim.time)} / ${formatDuration(path.duration)}`;
    if (bar.time.textContent !== time) bar.time.textContent = time; // change une fois par seconde
    side.draw(pose, passed);
  }

  /**
   * Icône du bouton lecture / pause. Changée seulement quand il le faut : la recréer à chaque image de la
   * lecture ferait perdre le clic (l'icône pressée n'existerait plus au relâchement de la souris).
   */
  function showPlayIcon(name) {
    if (bar.play.dataset.icon === name) return;
    bar.play.dataset.icon = name;
    bar.play.replaceChildren(icon(name));
  }

  /** Redessine la simulation à l'instant courant, s'il y en a une (onglet changé, vue redimensionnée). */
  function redraw() {
    if (sim.path) applySim();
  }

  // ---------------------------------------------------------------- vues 3D
  function setView(name) {
    const model = machineModel.model;
    if (!model) return;
    const p = piece();
    if (name === 'bloc' && p) {
      const block = layoutItem(p, machine()).block;
      const blockBounds = { min: block.min, max: block.max, size: block.size, center: blockCenter(block) };
      viewer.setView('iso', blockBounds, model.bounds()); // grille à la taille de la machine
      return;
    }
    viewer.setView(name, model.bounds());
  }

  function setShow(key, on) {
    show[key] = on;
    if (key === 'machine' && machineModel.model) machineModel.model.root.visible = on;
    if (key === 'machine') return;
    renderReal();
    redraw();
  }

  // Espace : lecture / pause ; G-code : flèches pour le pas à pas
  document.addEventListener('keydown', (event) => {
    const isArrow = ARROW_KEYS.test(event.code);
    if (!isArrow && event.code !== 'Space') return;
    // Seulement si la page est affichée, hors saisie dans un champ et sans fenêtre ouverte par-dessus
    if (!viewEl.offsetParent) return;
    if (event.target.closest('input, select, textarea')) return;
    if (document.querySelector('.modal-backdrop')) return;
    event.preventDefault(); // pas de clic sur le bouton qui a le focus
    if (isArrow) {
      stepLine(event.code === 'ArrowUp' || event.code === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (event.target.closest('button')) event.target.blur();
    togglePlay();
  });

  function renderAll() {
    if (!piece() && store.pieces.length) current.id = store.blocks.length ? store.blocks[0].id : store.pieces[0].id;
    perfTime('scène 3D de la page', renderScene);
    renderList();
    renderInfo();
  }

  function renderAllIfShown() {
    if (viewEl.offsetParent) renderAll();
  }
  store.addEventListener('change', renderAllIfShown);
  materials.addEventListener('change', renderAllIfShown);
  machines.addEventListener('change', async () => {
    if (!viewEl.offsetParent) return;
    await machineModel.sync(machine());
    renderAll();
  });

  async function open() {
    await machines.ready;
    await machineModel.sync(machine());
    renderAll();
  }

  function pause() {
    sim.playing = false;
  }

  return { open, pause, viewer, setView, setShow };
}
