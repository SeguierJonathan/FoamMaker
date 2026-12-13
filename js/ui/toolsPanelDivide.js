// Outil « Diviser en tronçons » du panneau de préparation.
import { h, toast, fmt, numberInput, segmented } from './dom.js';
import { store } from '../core/store.js';
import * as ops from '../core/operations.js';
import { params, AXIS_INDEX, AXIS_CHOICES, pluralS, runTask, reportCut, pendingGroups } from './toolsPanelShared.js';

/** Pas du champ « longueur max d'un tronçon » (mm). */
const MAX_LENGTH_STEP = 10;

/** Positions des coupes et taille des tronçons d'après les réglages : { cuts, count, length }. */
function currentDivision(bounds) {
  const divide = params.divide;
  const value = divide.mode === 'count' ? divide.count : divide.maxLen;
  return ops.divisionCuts(bounds, divide.axis, divide.mode, value);
}

/**
 * Contenu de l'outil : axe, mode (longueur max ou nombre de tronçons), résumé, bouton « Diviser ».
 * @param selection pièces sélectionnées
 * @param bounds    boîte englobante de la sélection (repère des pièces, mm)
 * @param panel     voir toolsPanelShared.js
 */
export function divideBody(selection, bounds, panel) {
  const divide = params.divide;
  const summary = h('div', { class: 'hint' });
  const refresh = () => {
    const division = currentDivision(bounds);
    const total = fmt(bounds.size[AXIS_INDEX[divide.axis]]);
    summary.innerHTML = `<b>${division.count}</b> tronçon${pluralS(division.count)} de `
      + `<b>${fmt(division.length)} mm</b> sur ${total} mm`;
    panel.updatePreview();
  };

  const count = numberInput({
    value: divide.count,
    step: 1,
    min: 1,
    unit: 'parts',
    onInput: (value) => {
      divide.count = value;
      refresh();
    },
  });
  const maxLength = numberInput({
    value: divide.maxLen,
    step: MAX_LENGTH_STEP,
    min: 1,
    onInput: (value) => {
      divide.maxLen = value;
      localStorage.setItem('fm.maxLen', value);
      refresh();
    },
  });
  const countField = h('label', { class: 'field' }, h('span', {}, 'Nombre de tronçons'), count.wrap);
  const maxLengthField = h('label', { class: 'field' },
    h('span', {}, 'Longueur max d\'un tronçon (largeur utile de la machine)'),
    maxLength.wrap);
  // Un seul des deux champs est affiché, selon le mode
  const showModeField = () => {
    countField.style.display = divide.mode === 'count' ? '' : 'none';
    maxLengthField.style.display = divide.mode === 'max' ? '' : 'none';
  };
  showModeField();

  const divideButton = h('button', { class: 'btn primary block' }, 'Diviser');
  divideButton.addEventListener('click', () => runTask('Division', async () => divideSelection(selection, bounds)));

  // Le résumé (et l'aperçu) se calculent une fois le panneau en place
  queueMicrotask(refresh);
  return [
    h('div', { class: 'field' },
      h('span', {}, 'Le long de l\'axe'),
      segmented(AXIS_CHOICES, divide.axis, (axis) => {
        divide.axis = axis;
        refresh();
      })),
    segmented([['max', 'Longueur max'], ['count', 'Nombre']], divide.mode, (mode) => {
      divide.mode = mode;
      showModeField();
      refresh();
    }),
    countField,
    maxLengthField,
    summary,
    divideButton,
  ];
}

/** Tranche les pièces sélectionnées aux positions calculées et les remplace par leurs tronçons. */
function divideSelection(selection, bounds) {
  const division = currentDivision(bounds);
  if (!division.cuts.length) {
    toast('Rien à diviser : la pièce tient déjà en un seul tronçon.', 'warn');
    return;
  }
  const groups = pendingGroups(selection);
  const result = ops.slicePieces(groups.pieces, params.divide.axis, division.cuts);
  store.replacePieces(selection.map((piece) => piece.id), result.created, 'Division', groups.keep(result.created));
  reportCut(result.capped, `Division effectuée : ${result.created.length} pièces.`);
}

/** Plans de division à montrer dans la vue 3D (liste pour viewer.showPlanes). `size` : côté affiché (mm). */
export function dividePreviewPlanes(bounds, size) {
  const axis = params.divide.axis;
  return currentDivision(bounds).cuts.map((position) => ({
    normal: ops.AXES[axis],
    point: ops.planePoint(bounds, axis, position),
    size,
  }));
}
