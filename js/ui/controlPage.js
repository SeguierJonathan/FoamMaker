// Page « Commande » : piloter la machine FluidNC en WiFi.
// Position en direct sur le modèle 3D, déplacements manuels, chauffe, envoi du programme
// (fichier sur la carte SD / la mémoire flash puis lancement, ou envoi ligne par ligne), console.
//
// Ce fichier tient la vue 3D, le programme de la pièce courante et les actions sur les fichiers ;
// il relie les morceaux de la page :
//   controlLeft.js      panneau de gauche (connexion, position du fil, chauffe)
//   controlRight.js     panneau de droite (déplacements manuels, programme, fichiers, console)
//   controlCommands.js  commandes envoyées à la machine (origine, déplacements, arrêt)
import * as THREE from 'three';
import { h, icon, toast, choiceDialog } from './dom.js';
import { Viewer } from '../viewer/viewer.js';
import { store } from '../core/store.js';
import { machines } from '../machine/machineStore.js';
import { materials } from '../cut/materials.js';
import { itemById, layoutItem, itemPath } from '../cut/items.js';
import { generateGcode, gcodeFileName } from '../cut/gcode.js';
import { current } from '../cut/current.js';
import { fluidnc } from '../machine/fluidnc.js';
import { modelPose } from '../machine/machine.js';
import {
  HOT_WIRE_COLOR, COLD_WIRE_COLOR, createMachineModelSlot, clearGroup, foamBlockMeshes,
} from './machineScene.js';
import { axisIndex, hasRightCarriage, emergencyStop } from './controlCommands.js';
import { createLeftPanel } from './controlLeft.js';
import { createRightPanel } from './controlRight.js';

const DEFAULT_CONNECTION = { host: '', port: 80, storage: 'sd' };
const FOAM_OPACITY = 0.3;
const FACE_LINE_OFFSET = 1;        // mm : les tracés sont décollés des faces de la pièce pour rester visibles
const STREAM_REPAINT_MS = 200;     // la progression de l'envoi n'est pas redessinée plus souvent
const ERROR_TOAST_MS = 9000;       // durée d'affichage des erreurs de liaison
const RUN_TOAST_MS = 8000;         // durée d'affichage des messages de lancement et de fin d'envoi

/**
 * Crée la page.
 * @param {object} elements
 * @param {HTMLElement} elements.leftEl  panneau de gauche
 * @param {HTMLElement} elements.viewEl  vue 3D
 * @param {HTMLElement} elements.rightEl  panneau de droite
 * @param {() => void} elements.onMachine  ouvre les réglages de la machine
 * @returns {{open: () => Promise<void>, viewer: Viewer, setView: (name: string) => void}}
 *   open : à appeler quand la page s'affiche ; setView : vue 3D nommée, cadrée sur la machine
 */
export function createControlPage({ leftEl, viewEl, rightEl, onMachine }) {
  const viewer = new Viewer(viewEl);
  const scene = new THREE.Group();
  viewer.scene.add(scene);
  const machineModel = createMachineModelSlot(viewer);

  const state = {
    program: null,      // programme de la pièce courante : { name, gcode, path, errors }
    files: null,        // liste des fichiers sur la machine (null : pas encore lue)
    streamInfo: null,   // progression de l'envoi ligne par ligne
  };

  const machine = () => machines.current;
  const piece = () => itemById(current.id); // pièce ou bloc (cut/items.js)
  const connection = () => machine()?.connection || DEFAULT_CONNECTION;
  const isShown = () => viewEl.offsetParent;

  // Barre d'arrêt au-dessus de la vue
  const stopBar = h('div', { class: 'ctl-stopbar' },
    h('button', { class: 'btn', title: 'Pause (!)', onclick: () => fluidnc.realtime('hold') },
      icon('pause'), 'Pause'),
    h('button', { class: 'btn', title: 'Reprendre (~)', onclick: () => fluidnc.realtime('resume') },
      icon('play'), 'Reprendre'),
    h('button', {
      class: 'btn danger',
      title: 'Arrêt immédiat : réinitialise le contrôleur et coupe la chauffe',
      onclick: () => emergencyStop(machine()),
    }, 'ARRÊT'));
  viewEl.append(stopBar);

  const left = createLeftPanel(leftEl, {
    machine,
    piece,
    connection,
    onMachine,
    onToggleConnect: toggleConnect,
  });
  const right = createRightPanel(rightEl, state, {
    machine,
    piece,
    connection,
    isShown,
    onPieceChange: renderAll,
    uploadProgram,
    streamProgram,
    refreshFiles,
    runFile,
    deleteFile,
  });

  // ---------------------------------------------------------------- 3D
  /** Bloc et tracés de la pièce courante ; prépare aussi son programme (state.program). */
  function renderScene() {
    clearGroup(scene);
    const p = piece();
    const m = machine();
    state.program = null;
    if (p && m) {
      const job = layoutItem(p, m);
      const path = itemPath(p, job, m);
      const foam = foamBlockMeshes(job.block, {
        color: materials.resolve(job.cut.materialId).color,
        transparent: true,
        opacity: FOAM_OPACITY,
        depthWrite: false,
      });
      scene.add(foam.mesh, foam.edges);
      if (path.frames.length) {
        addFaceLines(path);
        const gcode = generateGcode(path, m, { name: p.name });
        const errors = [...job.checks, ...path.checks].filter((check) => check.level === 'error');
        state.program = { name: gcodeFileName(p.name), gcode, path, errors };
      }
    }
    if (!machineModel.fitted && machineModel.model) {
      viewer.setView('iso', machineModel.model.bounds());
      machineModel.fitted = true;
    }
    applyStatus();
  }

  /** Tracé du fil sur les deux faces de la pièce : un trait par cycle de chauffe. */
  function addFaceLines(path) {
    const faces = [
      ['a', path.faces.wA - FACE_LINE_OFFSET, -FACE_LINE_OFFSET],
      ['b', path.faces.wB + FACE_LINE_OFFSET, FACE_LINE_OFFSET],
    ];
    for (const [side, faceW, offset] of faces) {
      for (const [start, end] of path.cuts) {
        const points = path.frames.slice(start, end + 1).map((frame) => {
          const point = frame[side];
          // point.w : position propre du point le long du fil, quand elle diffère de la face
          return new THREE.Vector3(point.x, point.w != null ? point.w + offset : faceW, point.y);
        });
        scene.add(new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(points),
          new THREE.LineBasicMaterial({ color: HOT_WIRE_COLOR }),
        ));
      }
    }
  }

  /** Machine 3D à la position reçue de FluidNC (coordonnées de travail). */
  function applyStatus() {
    const status = fluidnc.status;
    const m = machine();
    const model = machineModel.model;
    if (!model || !m) return;
    if (!status || !status.wpos || !fluidnc.online) {
      model.wire.material.color.set(COLD_WIRE_COLOR);
      return;
    }
    const position = (letter) => status.wpos[axisIndex(letter)] ?? 0;
    const fourAxes = hasRightCarriage(m);
    const x = position(m.axes.x);
    const y = position(m.axes.y);
    // Machine 2 axes : le chariot droit suit le gauche
    model.setPose(modelPose(m, { x, y, u: fourAxes ? position(m.axes.u) : x, v: fourAxes ? position(m.axes.v) : y }));
    model.wire.material.color.set(status.spindle > 0 ? HOT_WIRE_COLOR : COLD_WIRE_COLOR);
  }

  // ---------------------------------------------------------------- liaison et fichiers
  async function toggleConnect() {
    if (fluidnc.online) {
      fluidnc.disconnect();
      return;
    }
    const conn = connection();
    try {
      await fluidnc.connect(conn.host, { port: conn.port });
      toast('Machine connectée.');
      refreshFiles();
    } catch (error) {
      toast(error.message, 'error', ERROR_TOAST_MS);
    }
  }

  /** Relit la liste des fichiers de la machine et la réaffiche. */
  async function refreshFiles() {
    if (!fluidnc.online) {
      right.renderFiles();
      return;
    }
    state.files = null;
    right.renderFiles();
    try {
      state.files = await fluidnc.listFiles(connection().storage);
    } catch (error) {
      state.files = [];
      toast('Liste des fichiers : ' + error.message, 'warn');
    }
    right.renderFiles();
  }

  async function deleteFile(name) {
    const confirmed = await choiceDialog({
      title: 'Supprimer',
      message: `Supprimer ${name} de la machine ?`,
      buttons: [{ label: 'Annuler', value: false }, { label: 'Supprimer', value: true, kind: 'danger' }],
    });
    if (!confirmed) return;
    try {
      await fluidnc.remove(name, connection().storage);
      refreshFiles();
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  // ---------------------------------------------------------------- lancement du programme
  /**
   * Dernières confirmations avant de lancer le programme de la pièce courante.
   * @returns {Promise<boolean|null>}  vrai si l'utilisateur confirme
   */
  async function readyToRun() {
    if (state.program.errors.length) {
      const runAnyway = await choiceDialog({
        title: 'Le programme a des erreurs',
        message: 'Les vérifications signalent que la découpe ne passe pas sur la machine. Lancer quand même ?',
        buttons: [
          { label: 'Annuler', value: false, kind: 'primary' },
          { label: 'Lancer quand même', value: true, kind: 'danger' },
        ],
      });
      if (!runAnyway) return false;
    }
    return choiceDialog({
      title: 'Lancer la découpe',
      message: 'Avant de lancer : le bloc est en place, le fil est à l’origine du programme (X0 Y0, en bas devant le bloc), rien ne gêne les chariots. La chauffe s’allumera automatiquement.',
      buttons: [{ label: 'Annuler', value: false }, { label: 'Lancer', value: true, kind: 'primary' }],
    });
  }

  /** Copie le programme sur la machine, puis propose de le lancer. */
  async function uploadProgram() {
    const storage = connection().storage;
    try {
      state.files = await fluidnc.upload(state.program.name, state.program.gcode.text, storage);
      right.renderFiles();
      // state.program est relu après chaque attente : la pièce courante a pu changer entre-temps
      const runNow = await choiceDialog({
        title: 'Fichier envoyé',
        message: `${state.program.name} est sur la machine. Le lancer maintenant ?`,
        buttons: [{ label: 'Plus tard', value: false }, { label: 'Lancer', value: true, kind: 'primary' }],
      });
      if (runNow) runFile(state.program.name, true);
    } catch (error) {
      toast(error.message, 'error', ERROR_TOAST_MS);
    }
  }

  /**
   * Lance un fichier présent sur la machine.
   * @param {string} name
   * @param {boolean} [isCurrentProgram]  vrai quand le fichier est le programme qui vient d'être envoyé :
   *   les confirmations sont alors celles du programme (erreurs comprises), au lieu de la question simple
   */
  async function runFile(name, isCurrentProgram = false) {
    if (!isCurrentProgram) {
      const confirmed = await choiceDialog({
        title: 'Lancer ' + name,
        message: 'Le bloc est en place et le fil à l’origine du programme ?',
        buttons: [{ label: 'Annuler', value: false }, { label: 'Lancer', value: true, kind: 'primary' }],
      });
      if (!confirmed) return;
    }
    if (isCurrentProgram && state.program && !(await readyToRun())) return;
    try {
      await fluidnc.run(name, connection().storage);
      toast(`${name} lancé.`);
    } catch (error) {
      toast(error.message, 'error', RUN_TOAST_MS);
    }
  }

  /** Envoie le programme ligne par ligne depuis le navigateur. */
  async function streamProgram() {
    if (!(await readyToRun())) return;
    try {
      fluidnc.startStream(state.program.gcode.text);
      state.streamInfo = { done: false, acked: 0, total: state.program.gcode.lines.length };
      right.renderProgram();
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  // ---------------------------------------------------------------- événements
  fluidnc.addEventListener('state', () => {
    left.update();
    right.renderProgram();
    if (!fluidnc.online) {
      state.files = null;
      right.renderFiles();
    }
    applyStatus();
  });
  fluidnc.addEventListener('status', () => {
    if (!isShown()) return;
    left.update();
    applyStatus();
  });
  fluidnc.addEventListener('log', (event) => right.pushLog(event.detail.text, event.detail.kind));
  fluidnc.addEventListener('alarm', (event) => {
    toast(`Alarme machine : ${event.detail}. Utilise « Déverrouiller » une fois le problème réglé.`, 'error', ERROR_TOAST_MS);
  });
  let lastStreamPaint = 0;
  fluidnc.addEventListener('stream', (event) => {
    const info = event.detail;
    state.streamInfo = info;
    const now = performance.now();
    if (info.done || now - lastStreamPaint > STREAM_REPAINT_MS) {
      lastStreamPaint = now;
      right.renderProgram();
    }
    if (info.done) {
      const message = info.error ? `Envoi interrompu : ${info.error}` : 'Programme envoyé en entier.';
      toast(message, info.error ? 'error' : 'ok', RUN_TOAST_MS);
    }
  });

  function renderAll() {
    if (!piece() && store.pieces.length) current.id = store.blocks.length ? store.blocks[0].id : store.pieces[0].id;
    renderScene();
    left.render();
    right.render();
  }

  function renderAllIfShown() {
    if (isShown()) renderAll();
  }
  store.addEventListener('change', renderAllIfShown);
  materials.addEventListener('change', renderAllIfShown);
  machines.addEventListener('change', async () => {
    if (!isShown()) return;
    await machineModel.sync(machine());
    renderAll();
  });

  async function open() {
    await machines.ready;
    await machineModel.sync(machine());
    renderAll();
    if (fluidnc.online && !state.files) refreshFiles();
  }

  function setView(name) {
    if (!machineModel.model) return;
    viewer.setView(name, machineModel.model.bounds());
  }

  return { open, viewer, setView };
}
