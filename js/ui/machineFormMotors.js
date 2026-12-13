// Formulaire de la machine, section « Moteurs » : pas par tour, micropas et avance par tour de chaque
// moteur, d'où les pas par mm (ou par degré) à reporter dans le contrôleur.
// `form` : contexte fourni par machineForm.js ({ formEl, editor, updateHeader, … }).
import { h, numberInput } from './dom.js';
import { round } from '../core/format.js';
import { motorAxes, stepsPerUnit, axisLetter, isRotaryAxis } from '../machine/machine.js';

/** Ce que déplace chaque moteur. */
const MOTOR_NAMES = {
  x: 'gauche, horizontal',
  y: 'gauche, vertical',
  u: 'droit, horizontal',
  v: 'droit, vertical',
  r: 'plateau',
  a: 'broche',
};

// GRBL : les pas par mm des axes X Y Z A B C se règlent par $100 à $105, dans cet ordre
const GRBL_AXIS_ORDER = 'XYZABC';
const GRBL_FIRST_STEPS_SETTING = 100;

/** Pas par mm (ou par degré) d'un axe, arrondis au dixième pour l'affichage. */
const stepsText = (draft, axis) => round(stepsPerUnit(draft, axis), 1);

/** Tableau des moteurs : pas / tour, micropas, mm par tour -> pas / mm. */
export function motorsGrid(form) {
  const draft = form.editor.draft;
  const grid = h('div', { class: 'motor-grid' },
    h('span', {}),
    h('span', { class: 'mg-head' }, 'Pas / tour'),
    h('span', { class: 'mg-head' }, 'Micropas'),
    h('span', { class: 'mg-head' }, 'mm / tour'),
    h('span', { class: 'mg-head' }, 'Résultat'));
  for (const axis of motorAxes(draft)) {
    const motor = draft.motors[axis];
    const cell = (key, step) => {
      const onInput = (value) => {
        motor[key] = value;
        form.updateHeader();
      };
      return numberInput({ value: motor[key], step, unit: '', onInput }).wrap;
    };
    const letter = (axisLetter(draft, axis) || axis).toUpperCase();
    grid.append(
      h('span', { class: 'mg-axis' }, h('b', {}, letter), ' ', MOTOR_NAMES[axis]),
      cell('steps', 1),
      cell('micro', 1),
      isRotaryAxis(axis) ? cell('ratio', 0.5) : cell('pitch', 0.5),
      h('span', { class: 'mg-result', id: 'mg-' + axis }));
  }
  return h('div', {}, grid, h('p', { class: 'hint small' },
    'mm / tour : avance pour un tour de moteur (pas de la vis, ex. 8 pour une T8, ou 40 pour une poulie GT2 de 20 dents). Pour le plateau ou la broche : tours moteur par tour de l’axe (rapport du réducteur).'));
}

/** Résultat de chaque ligne du tableau, et rappel des valeurs à saisir dans le contrôleur. */
export function updateMotorsInfo(form) {
  const { formEl } = form;
  const draft = form.editor.draft;
  const axes = motorAxes(draft);
  for (const axis of axes) {
    const result = formEl.querySelector('#mg-' + axis);
    if (result) result.textContent = `${stepsText(draft, axis)} pas/${isRotaryAxis(axis) ? '°' : 'mm'}`;
  }
  const info = formEl.querySelector('#motors-info');
  if (!info) return;
  info.textContent = draft.controller === 'grbl' ? grblStepsText(draft, axes) : fluidncStepsText(draft, axes);
}

/** GRBL : « $100=… $101=… » pour les axes dont la lettre a un réglage. */
function grblStepsText(draft, axes) {
  const settings = axes.map((axis) => {
    const letter = axisLetter(draft, axis).toUpperCase();
    const index = GRBL_AXIS_ORDER.indexOf(letter);
    return index >= 0 ? `$${GRBL_FIRST_STEPS_SETTING + index}=${stepsText(draft, axis)}` : null;
  });
  return 'GRBL : ' + settings.filter(Boolean).join('  ');
}

/** FluidNC : steps_per_mm de chaque axe linéaire, puis les axes rotatifs (pas par degré). */
function fluidncStepsText(draft, axes) {
  const linear = axes
    .filter((axis) => !isRotaryAxis(axis))
    .map((axis) => `${draft.axes[axis].toUpperCase()} ${stepsText(draft, axis)}`);
  const rotary = axes
    .filter(isRotaryAxis)
    .map((axis) => `${axisLetter(draft, axis).toUpperCase()} ${stepsText(draft, axis)} (pas par degré)`);
  return 'FluidNC (config.yaml, steps_per_mm) : ' + [...linear, ...rotary].join(' · ');
}
