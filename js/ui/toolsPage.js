// Page « Outils » : dresser un bloc brut, essai de vitesse et saignée, calcul de la chauffe,
// correction de la saignée d'après une pièce mesurée.
//
// La page a trois zones : à gauche le choix de l'outil et son formulaire, au centre la vue 3D de la
// machine (avec le bloc et le trajet pour les outils qui produisent un programme), à droite les
// résultats. Chaque outil a son module : toolsDress.js, toolsSpeedTest.js, toolsHeat.js, toolsKerf.js ;
// toolsProgram.js affiche le programme, toolsScene.js dessine la vue 3D, toolsState.js garde les saisies.
import * as THREE from 'three';
import { h, icon } from './dom.js';
import { formatDuration } from '../core/format.js';
import { Viewer } from '../viewer/viewer.js';
import { machines } from '../machine/machineStore.js';
import { MachineModel } from '../machine/machineModel.js';
import { materials } from '../cut/materials.js';
import { poseAt } from '../cut/path.js';
import { generateGcode } from '../cut/gcode.js';
import { fluidnc } from '../machine/fluidnc.js';
import { placeBlock, dressPath, testPath } from '../tools/toolPaths.js';
import { loadToolsState, saveToolsState } from './toolsState.js';
import { field, numberField, smallHint } from './toolsForm.js';
import { CUT_COLOR, clearGroup, buildToolScene } from './toolsScene.js';
import { currentDressOps, dressForm } from './toolsDress.js';
import { parseSpeeds, speedTestForm, measuresCard } from './toolsSpeedTest.js';
import { heatForm, heatResults } from './toolsHeat.js';
import { kerfForm, kerfResults } from './toolsKerf.js';
import { programCard, createCodeListing } from './toolsProgram.js';

const TOOLS = [
  { id: 'dress', label: 'Dresser un bloc', hint: 'Coupes horizontales, verticales ou en biais pour mettre un bloc brut aux cotes.' },
  { id: 'test', label: 'Essai de vitesse', hint: 'Encoches à plusieurs vitesses pour trouver la vitesse et mesurer la saignée.' },
  { id: 'heat', label: 'Calcul de la chauffe', hint: 'Courant, tension et réglage de chauffe selon ton fil et ton alimentation.' },
  { id: 'kerf', label: 'Corriger la saignée', hint: 'D’après la cote mesurée d’une pièce découpée.' },
];
/** Couleur du fil de la machine quand il ne coupe pas. */
const WIRE_IDLE_COLOR = '#9aa0a6';
/** Le curseur de lecture va de 0 à SLIDER_MAX, quelle que soit la durée du programme. */
const SLIDER_MAX = 1000;
/** Vitesses de lecture proposées (× le temps réel) et celle choisie au départ. */
const PLAYBACK_SPEEDS = [1, 5, 10, 25, 50, 100];
const DEFAULT_PLAYBACK_SPEED = 10;
/** Délai (ms) entre une saisie et le recalcul : on attend que l'utilisateur ait fini de taper. */
const RECOMPUTE_DELAY_MS = 120;
/** Chariots à l'origine (pose de la machine quand il n'y a pas de programme). */
const HOME_POSE = { x: 0, y: 0, u: 0, v: 0 };

/**
 * Construit la page « Outils ».
 * leftEl, viewEl, rightEl : les trois zones de la page (formulaire, vue 3D, résultats).
 * Rend { open, pause, viewer, setView } : open() à l'affichage de la page, pause() quand on la quitte,
 * setView(nom) pour cadrer la vue ('bloc' = sur le bloc, sinon un nom de vue du Viewer).
 */
export function createToolsPage({ leftEl, viewEl, rightEl }) {
  const viewer = new Viewer(viewEl);
  const scene = new THREE.Group(); // bloc, plans de coupe et trajet de l'outil courant
  viewer.scene.add(scene);
  let model = null;       // modèle 3D de la machine courante
  let modelKey = null;    // machine (et sa version) pour laquelle `model` a été construit
  let viewFitted = false; // la vue a déjà été cadrée sur la machine
  const state = loadToolsState();
  const save = () => saveToolsState(state);
  /**
   * Lecture du programme de l'outil courant.
   * path / gcode : trajet et G-code (null s'il n'y a rien à couper) ; t : instant courant (s) ;
   * lastTick : horodatage (ms) de la dernière image ; progress : voir buildToolScene.
   */
  const sim = {
    path: null,
    gcode: null,
    t: 0,
    playing: false,
    speed: DEFAULT_PLAYBACK_SPEED,
    lastTick: 0,
    progress: null,
  };
  const codeListing = createCodeListing();

  const machine = () => machines.current;
  const material = () => materials.resolve(state.materialId);
  /** L'outil courant produit-il un programme (trajet, G-code, lecture) ? */
  const isPathTool = () => state.tool === 'dress' || state.tool === 'test';
  /** Contexte passé aux formulaires des outils (voir toolsForm.js). */
  const ctx = { state, save, changed, machine, material, renderLeft };

  // ---------------------------------------------------------------- barre de lecture
  const bar = createPlaybackBar();
  viewEl.append(bar.el);

  /** Barre sous la vue 3D : retour au début, lecture / pause, curseur de temps, vitesse. */
  function createPlaybackBar() {
    const play = h('button', { class: 'icon-btn sim-play', title: 'Lecture / pause (Espace)' });
    const slider = h('input', { type: 'range', min: 0, max: SLIDER_MAX, step: 1, value: 0 });
    const time = h('span', { class: 'sim-time' });
    const speed = h('select', { title: 'Vitesse de lecture' }, ...PLAYBACK_SPEEDS.map((value) => (
      h('option', { value, selected: value === DEFAULT_PLAYBACK_SPEED }, `× ${value}`)
    )));
    const restart = h('button', { class: 'icon-btn', title: 'Revenir au début' }, icon('undo'));
    const el = h('div', { class: 'sim-bar hidden' }, restart, play, slider, time, speed);
    play.addEventListener('click', togglePlay);
    restart.addEventListener('click', () => {
      sim.t = 0;
      sim.playing = false;
      applySim();
    });
    slider.addEventListener('input', () => {
      if (!sim.path) return;
      sim.t = (slider.value / SLIDER_MAX) * sim.path.duration;
      applySim();
    });
    speed.addEventListener('change', () => {
      sim.speed = +speed.value;
      speed.blur(); // sinon la barre d'espace rouvrirait la liste au lieu de lancer la lecture
    });
    return { el, play, slider, time };
  }

  /** Lance ou arrête la lecture ; arrivée au bout, elle repart du début. */
  function togglePlay() {
    if (!sim.path) return;
    if (!sim.playing && sim.t >= sim.path.duration) sim.t = 0;
    sim.playing = !sim.playing;
    sim.lastTick = performance.now();
    if (sim.playing) requestAnimationFrame(tick);
    applySim();
  }

  /** Une image de la lecture : avance le temps selon la vitesse choisie. */
  function tick(now) {
    if (!sim.playing || !sim.path) return;
    sim.t = Math.min(sim.path.duration, sim.t + ((now - sim.lastTick) / 1000) * sim.speed);
    sim.lastTick = now;
    if (sim.t >= sim.path.duration) sim.playing = false;
    applySim();
    if (sim.playing) requestAnimationFrame(tick);
  }

  // Barre d'espace : lecture / pause, si la page est affichée et qu'on n'est pas en train de saisir.
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || !viewEl.offsetParent) return;
    if (e.target.closest('input, select, textarea')) return;
    if (document.querySelector('.modal-backdrop')) return;
    e.preventDefault();
    if (e.target.closest('button')) e.target.blur();
    togglePlay();
  });

  // ---------------------------------------------------------------- 3D
  /** Reconstruit le modèle 3D de la machine si elle a changé depuis la dernière fois. */
  async function syncModel() {
    const current = machine();
    const key = current ? current.id + (current.updatedAt || '') : null;
    if (key === modelKey) return;
    modelKey = key;
    if (model) {
      viewer.scene.remove(model.root);
      model.dispose();
      model = null;
    }
    if (!current) return;
    model = new MachineModel(current);
    viewer.scene.add(model.root);
    await model.ready;
    viewFitted = false;
  }

  /** Trajet de l'outil courant (dressage ou essai), ou null sans machine ou pour un autre outil. */
  function computePathForTool() {
    const current = machine();
    const mat = material();
    if (!current) return null;
    if (state.tool === 'dress') {
      return dressPath(state.raw, currentDressOps(state, mat), current, mat);
    }
    if (state.tool === 'test') {
      const testMaterial = { ...mat, heat: state.test.heat ?? mat.heat, name: `${mat.name} (essai)` };
      return testPath(state.raw, parseSpeeds(state.test.speeds), current, testMaterial, {
        depth: state.test.depth,
        notch: state.test.notch,
      });
    }
    return null;
  }

  /** Recalcule le programme de l'outil courant et redessine la vue 3D. */
  function renderScene() {
    clearGroup(scene);
    sim.path = null;
    sim.gcode = null;
    sim.progress = null;
    const current = machine();
    if (!current) return;
    if (isPathTool()) {
      const path = computePathForTool();
      const block = placeBlock(state.raw, current);
      sim.progress = buildToolScene(scene, block, material(), path);
      if (path.frames.length > 1) {
        sim.path = path;
        const name = state.tool === 'dress' ? 'dressage du bloc' : 'essai de vitesse';
        sim.gcode = generateGcode(path, current, { name });
        sim.t = Math.min(sim.t, path.duration);
      }
    }
    if (!viewFitted && model) {
      viewer.setView('iso', model.bounds());
      viewFitted = true;
    }
    applySim();
  }

  /** Met la vue, la barre de lecture et le listage dans l'état de l'instant sim.t. */
  function applySim() {
    bar.el.classList.toggle('hidden', !sim.path);
    if (!sim.path) {
      if (model) {
        model.setPose(HOME_POSE);
        model.wire.material.color.set(WIRE_IDLE_COLOR);
      }
      codeListing.follow(sim.gcode, sim.t);
      return;
    }
    const pose = poseAt(sim.path, sim.t);
    if (model) {
      model.setPose({ x: pose.L.x, y: pose.L.y, u: pose.R.x, v: pose.R.y });
      const cutting = sim.path.cuts.some(([start, end]) => pose.index >= start && pose.index < end);
      model.wire.material.color.set(cutting ? CUT_COLOR : WIRE_IDLE_COLOR);
    }
    // Partie déjà coupée (en rouge) : les segments terminés à l'image courante.
    const { lines, segmentEnds } = sim.progress;
    let doneCount = 0;
    while (doneCount < segmentEnds.length && segmentEnds[doneCount] <= pose.index) doneCount++;
    for (const line of lines) line.geometry.setDrawRange(0, doneCount * 2);
    bar.play.innerHTML = '';
    bar.play.append(icon(sim.playing ? 'pause' : 'play'));
    bar.slider.value = sim.path.duration ? Math.round((sim.t / sim.path.duration) * SLIDER_MAX) : 0;
    bar.time.textContent = `${formatDuration(sim.t)} / ${formatDuration(sim.path.duration)}`;
    codeListing.follow(sim.gcode, sim.t);
  }

  // ---------------------------------------------------------------- formulaires (gauche)
  let changeTimer = null;
  let rebuildPending = false; // le formulaire de gauche est à reconstruire au prochain recalcul

  /**
   * Une valeur a changé : on recalcule un peu plus tard (la saisie garde le focus).
   * rebuild : le formulaire de gauche dépend de cette valeur et doit être reconstruit.
   */
  function changed(rebuild = false) {
    save();
    rebuildPending = rebuildPending || rebuild;
    clearTimeout(changeTimer);
    changeTimer = setTimeout(() => {
      // Reconstruire pendant une saisie inachevée (« 0. » avant « 0.3 ») effacerait ce qui est tapé :
      // on attend la frappe suivante, ou la sortie du champ.
      if (rebuildPending && !isTypingNumber()) {
        rebuildPending = false;
        renderLeft();
      }
      renderScene();
      renderRight();
    }, RECOMPUTE_DELAY_MS);
  }

  /** Vrai si le champ numérique en cours de saisie contient un texte que sa valeur ne redonnerait pas. */
  function isTypingNumber() {
    const el = document.activeElement;
    if (!el || el.tagName !== 'INPUT' || el.type !== 'number' || !leftEl.contains(el)) return false;
    return String(parseFloat(el.value)) !== el.value;
  }

  // Sortie d'un champ (ou Entrée) : la reconstruction en attente peut se faire
  leftEl.addEventListener('change', () => {
    if (rebuildPending) changed();
  });

  /**
   * À appeler juste avant de reconstruire le formulaire : note le champ qui a le focus et le lui rend
   * (au champ de même rang) une fois le formulaire reconstruit.
   */
  function keepFocusAcrossRebuild() {
    const fieldsBefore = [...leftEl.querySelectorAll('input, select')];
    const focusIndex = fieldsBefore.indexOf(document.activeElement);
    queueMicrotask(() => {
      if (focusIndex < 0) return;
      const el = leftEl.querySelectorAll('input, select')[focusIndex];
      if (!el) return;
      el.focus();
      if (el.tagName === 'INPUT') {
        // Réécrire la valeur place le curseur à la fin de la saisie.
        const value = el.value;
        el.value = '';
        el.value = value;
      }
    });
  }

  /** Carte « Outils » : la liste des outils, celui en cours étant marqué. */
  function toolListCard() {
    const buttons = TOOLS.map((tool) => h('button', {
      class: 'tool-choice' + (tool.id === state.tool ? ' on' : ''),
      onclick: () => {
        state.tool = tool.id;
        sim.t = 0;
        sim.playing = false;
        viewFitted = false;
        save();
        renderAll();
      },
    }, h('b', {}, tool.label), h('span', {}, tool.hint)));
    return h('section', { class: 'card' }, h('h2', {}, 'Outils'), h('div', { class: 'tool-list' }, ...buttons));
  }

  /** Carte des cotes du bloc brut (dressage) ou du bloc d'essai. */
  function blockCard() {
    const current = machine();
    const machineInfo = current
      ? ` Fil de ${Math.round(current.span)} mm, table ${current.table.depth} × ${current.table.width} mm.`
      : '';
    return h('section', { class: 'card' },
      h('h2', {}, state.tool === 'dress' ? 'Bloc brut' : 'Bloc d’essai'),
      h('div', { class: 'grid3' },
        field('Profondeur X', numberField(ctx, state.raw, 'x', { step: 5 }), 'Le long du rail X'),
        field('Longueur', numberField(ctx, state.raw, 'w', { step: 10 }), 'Le long du fil'),
        field('Hauteur Y', numberField(ctx, state.raw, 'y', { step: 5 }))),
      smallHint('Le bloc est posé sur la table, centré.' + machineInfo));
  }

  /** Reconstruit la colonne de gauche : choix de l'outil puis son formulaire. */
  function renderLeft() {
    // Garde la saisie en cours (le formulaire est reconstruit quand une cote change la liste)
    keepFocusAcrossRebuild();
    leftEl.innerHTML = '';
    leftEl.append(toolListCard());
    if (isPathTool()) leftEl.append(blockCard());
    if (state.tool === 'dress') leftEl.append(dressForm(ctx));
    if (state.tool === 'test') leftEl.append(speedTestForm(ctx));
    if (state.tool === 'heat') leftEl.append(heatForm(ctx));
    if (state.tool === 'kerf') leftEl.append(kerfForm(ctx));
  }

  // ---------------------------------------------------------------- résultats (droite)
  /** Reconstruit la colonne de droite : programme et G-code, ou résultat du calcul. */
  function renderRight() {
    rightEl.innerHTML = '';
    codeListing.detach();
    if (!machine()) {
      rightEl.append(h('section', { class: 'card' }, h('p', { class: 'hint' }, 'Crée d’abord ta machine.')));
      return;
    }
    if (isPathTool()) {
      rightEl.append(programCard({
        path: sim.path || computePathForTool(),
        getGcode: () => sim.gcode,
        machine: machine(),
        tool: state.tool,
      }));
      if (state.tool === 'test') rightEl.append(measuresCard(ctx));
      const codeEl = h('div', { class: 'gc-lines tool-code' });
      codeListing.attach(codeEl);
      rightEl.append(h('section', { class: 'card gc-card' }, h('h2', {}, 'G-code'), codeEl));
      codeListing.fill(sim.gcode);
    }
    if (state.tool === 'heat') rightEl.append(heatResults(ctx));
    if (state.tool === 'kerf') rightEl.append(kerfResults(ctx));
  }

  // ---------------------------------------------------------------- page
  function renderAll() {
    renderLeft();
    renderScene();
    renderRight();
  }
  // Les changements venus d'ailleurs ne sont pris en compte que si la page est affichée ; sinon elle
  // sera de toute façon redessinée à sa prochaine ouverture.
  const isVisible = () => !!viewEl.offsetParent;
  materials.addEventListener('change', () => {
    if (!isVisible()) return;
    renderScene();
    renderRight();
  });
  machines.addEventListener('change', async () => {
    if (!isVisible()) return;
    await syncModel();
    renderAll();
  });
  // L'envoi direct à la machine dépend de sa connexion.
  fluidnc.addEventListener('state', () => {
    if (isVisible() && isPathTool()) renderRight();
  });

  /** À l'affichage de la page : attend les machines, puis dessine tout. */
  async function open() {
    await machines.ready;
    await syncModel();
    renderAll();
  }

  /** Cadre la vue : 'bloc' sur le bloc (outils à programme), sinon la vue nommée sur la machine. */
  function setView(name) {
    if (!model) return;
    if (name === 'bloc' && isPathTool()) {
      const block = placeBlock(state.raw, machine());
      const center = block.min.map((v, k) => v + block.size[k] / 2);
      viewer.setView('iso', { min: block.min, max: block.max, size: block.size, center }, model.bounds());
      return;
    }
    viewer.setView(name, model.bounds());
  }

  /** Arrête la lecture (appelé quand on quitte la page). */
  function pause() {
    sim.playing = false;
  }

  return { open, pause, viewer, setView };
}
