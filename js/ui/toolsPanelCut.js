// Outil « Couper par un plan » du panneau de préparation.
import { h, toast, numberInput, segmented } from './dom.js';
import { round } from '../core/format.js';
import { store } from '../core/store.js';
import * as ops from '../core/operations.js';
import { OTHER_NAMES } from '../cut/spars.js';
import { params, AXIS_INDEX, AXIS_CHOICES, runTask, reportCut, pendingGroups } from './toolsPanelShared.js';

/** Pas des champs d'inclinaison du plan (degrés). */
const TILT_STEP = 0.5;

/**
 * Contenu de l'outil : axe, position (curseur + champ) et inclinaisons du plan, bouton « Couper ».
 * @param selection pièces sélectionnées
 * @param bounds    boîte englobante de la sélection (repère des pièces, mm)
 * @param panel     voir toolsPanelShared.js
 */
export function cutBody(selection, bounds, panel) {
  const cut = params.cut;
  const axisRange = () => [bounds.min[AXIS_INDEX[cut.axis]], bounds.max[AXIS_INDEX[cut.axis]]];
  let [low, high] = axisRange();
  // Première ouverture, ou position hors de la nouvelle sélection : plan au milieu
  if (cut.pos === null || cut.pos < low || cut.pos > high) cut.pos = (low + high) / 2;

  const slider = h('input', { type: 'range', min: low, max: high, step: 'any', value: cut.pos });
  const position = numberInput({
    value: round(cut.pos),
    step: 1,
    onInput: (value) => {
      cut.pos = value;
      slider.value = value;
      panel.updatePreview();
    },
  });
  slider.addEventListener('input', () => {
    cut.pos = parseFloat(slider.value);
    position.input.value = round(cut.pos);
    panel.updatePreview();
  });

  const tiltA = numberInput({
    value: cut.tiltA,
    step: TILT_STEP,
    unit: '°',
    onInput: (value) => {
      cut.tiltA = value;
      panel.updatePreview();
    },
  });
  const tiltB = numberInput({
    value: cut.tiltB,
    step: TILT_STEP,
    unit: '°',
    onInput: (value) => {
      cut.tiltB = value;
      panel.updatePreview();
    },
  });
  // Les inclinaisons se font autour des deux autres axes : leurs libellés suivent l'axe choisi
  const tiltLabelA = h('span');
  const tiltLabelB = h('span');
  const updateTiltLabels = () => {
    const [firstAxis, secondAxis] = OTHER_NAMES[cut.axis];
    tiltLabelA.textContent = `Inclinaison autour de ${firstAxis}`;
    tiltLabelB.textContent = `autour de ${secondAxis}`;
  };
  updateTiltLabels();

  const setAxis = (axis) => {
    cut.axis = axis;
    [low, high] = axisRange();
    cut.pos = (low + high) / 2;
    slider.min = low;
    slider.max = high;
    slider.value = cut.pos;
    position.input.value = round(cut.pos);
    updateTiltLabels();
    panel.updatePreview();
  };

  const cutButton = h('button', { class: 'btn primary block' }, 'Couper');
  cutButton.addEventListener('click', () => runTask('Coupe', async () => cutSelection(selection, bounds)));

  return [
    h('div', { class: 'field' },
      h('span', {}, 'Plan perpendiculaire à l\'axe'),
      segmented(AXIS_CHOICES, cut.axis, setAxis)),
    h('div', { class: 'field' },
      h('span', {}, 'Position'),
      h('div', { class: 'slider-row' }, slider, position.wrap)),
    h('div', { class: 'grid2' },
      h('label', { class: 'field' }, tiltLabelA, tiltA.wrap),
      h('label', { class: 'field' }, tiltLabelB, tiltB.wrap)),
    cutButton,
  ];
}

/** Coupe les pièces sélectionnées par le plan réglé et remplace les pièces par leurs morceaux. */
function cutSelection(selection, bounds) {
  const cut = params.cut;
  const normal = ops.planeNormal(cut.axis, cut.tiltA, cut.tiltB);
  const point = ops.planePoint(bounds, cut.axis, cut.pos);
  const groups = pendingGroups(selection);
  const result = ops.cutPieces(groups.pieces, normal, point);
  if (result.created.length === selection.length) {
    toast('Le plan ne traverse aucune pièce sélectionnée.', 'warn');
    return;
  }
  store.replacePieces(selection.map((piece) => piece.id), result.created, 'Coupe', groups.keep(result.created));
  reportCut(result.capped, `Coupe effectuée : ${result.created.length} pièces.`);
}

/**
 * Plan de coupe à montrer dans la vue 3D (liste pour viewer.showPlanes), ou null tant qu'aucune
 * position n'est réglée. `size` : côté du plan affiché (mm).
 */
export function cutPreviewPlanes(bounds, size) {
  const cut = params.cut;
  if (cut.pos === null) return null;
  return [{
    normal: ops.planeNormal(cut.axis, cut.tiltA, cut.tiltB),
    point: ops.planePoint(bounds, cut.axis, cut.pos),
    size,
  }];
}
