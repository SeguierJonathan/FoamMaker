// Panneau de droite de la page « Simulation & G-code » : position du fil, puis, au choix (onglets),
// le G-code qui défile ou les vues en bout.
import { h } from './dom.js';
import { round } from '../core/format.js';
import { createCodeList } from './simCode.js';
import { createFaceViews } from './simFaces.js';
import { modelPose } from '../machine/machine.js'; // l'échange des chariots marche dans les deux sens

const TAB_STORAGE_KEY = 'fm.simTab';   // onglet choisi, retenu d'une visite à l'autre
const TABS = [['code', 'G-code'], ['faces', 'Vues en bout']];

/**
 * Construit le panneau dans `sideEl`.
 * @param {HTMLElement} sideEl
 * @param {{path: object|null, job: object|null, time: number}} sim  état de la simulation (lu seulement)
 * @param {object} page  ce que le panneau demande à la page
 * @param {() => object} page.machine  machine courante
 * @param {() => void} page.redraw  redessine la simulation à l'instant courant, s'il y en a une
 * @param {(index: number) => void} page.goToLine  amène la simulation à une ligne du G-code
 * @param {() => number} page.currentLine  indice de la ligne de G-code en cours
 * @returns {{setCode: (gcode: object|null) => void, draw: (pose: object|null, passed?: number) => void}}
 *   setCode : affiche un nouveau programme ; draw : met le panneau à la position `pose` du fil
 *   (null : pas de simulation), passed étant le nombre d'images de coupe déjà passées
 */
export function createSidePanel(sideEl, sim, { machine, redraw, goToLine, currentLine }) {
  const readout = h('div', { class: 'sim-readout' });
  const codePane = h('div', { class: 'side-pane code-pane' });
  const facesPane = h('div', { class: 'side-pane hidden' });
  const initialTab = localStorage.getItem(TAB_STORAGE_KEY) || 'code';
  const tabs = h('div', { class: 'segmented side-tabs' });

  function setTab(name) {
    localStorage.setItem(TAB_STORAGE_KEY, name);
    codePane.classList.toggle('hidden', name !== 'code');
    facesPane.classList.toggle('hidden', name !== 'faces');
    tabs.querySelectorAll('button').forEach((button) => button.classList.toggle('on', button.dataset.v === name));
    redraw();
  }

  for (const [name, label] of TABS) {
    tabs.append(h('button', { 'data-v': name, onclick: () => setTab(name) }, label));
  }
  sideEl.append(
    h('section', { class: 'card' }, h('h2', {}, 'Position du fil'), readout),
    tabs,
    codePane,
    facesPane,
  );
  const codeList = createCodeList(codePane, { goToLine, currentLine });
  const faceViews = createFaceViews(facesPane, sim, redraw);
  setTab(initialTab);

  return {
    setCode: codeList.setCode,
    draw(pose, passed) {
      if (!pose) readout.textContent = 'Choisis une pièce.';
      else renderReadout(readout, machine(), sim.path, pose, sim.time);
      codeList.draw(pose, passed);
      faceViews.draw(pose, passed);
    },
  };
}

/** Étape en cours et position des axes (lettres de la machine). */
function renderReadout(readout, machine, path, pose, time) {
  const letters = machine.axes;
  const oneDecimal = (value) => round(value, 1).toFixed(1);
  const phase = phaseLabel(path, pose, time);
  const hasRightCarriage = machine.type !== '2axes';
  // Position de chaque axe moteur (origine devant l'opérateur : chariots échangés, voir machine.js)
  const motor = modelPose(machine, { x: pose.L.x, y: pose.L.y, u: pose.R.x, v: pose.R.y });
  const rotary = path.mode === 'rotary';
  const values = [
    [letters.x, oneDecimal(motor.x)],
    [letters.y, oneDecimal(motor.y)],
    ...(hasRightCarriage ? [[letters.u, oneDecimal(motor.u)], [letters.v, oneDecimal(motor.v)]] : []),
    ...(rotary ? [[machine.spindle.axis, oneDecimal(pose.r || 0) + '°']] : []),
  ];
  // La structure n'est refaite que si les axes changent ; à chaque image, seuls les textes changent
  // (pas de nouveaux éléments dans la page pendant la lecture)
  const shape = values.map(([letter]) => letter).join(',');
  let els = readoutEls.get(readout);
  if (!els || els.shape !== shape || !readout.contains(els.phase)) {
    const texts = values.map(() => h('span'));
    els = { shape, phase: h('div', { class: 'phase' }), texts };
    readout.innerHTML = '';
    readout.append(els.phase, h('div', { class: 'axes-grid' }, ...values.map(([letter], i) => h('span', {}, h('b', {}, letter), texts[i]))));
    readoutEls.set(readout, els);
  }
  setText(els.phase, phase);
  els.phase.classList.toggle('hot', phase === 'Coupe' || phase === 'Chauffe du fil');
  values.forEach(([, text], i) => setText(els.texts[i], text));
}

/** Éléments de l'affichage de position, par zone d'affichage. */
const readoutEls = new WeakMap();

/** Change un texte seulement s'il est différent. */
function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

/** Nom de l'étape de la découpe à la position `pose`. */
function phaseLabel(path, pose, time) {
  if (time >= path.duration) return 'Terminé';
  // pause de préchauffage, au point de départ d'un cycle de chauffe
  if (path.cuts.some(([start]) => pose.index === start - 1)) return 'Chauffe du fil';
  const next = path.frames[Math.min(pose.index + 1, path.frames.length - 1)];
  if (next.cut) return 'Coupe';
  return pose.index >= path.cutEnd ? 'Retour à l’origine' : 'Déplacement à vide';
}
