// Outil « Orientation » du panneau de préparation : quarts de tour, pose sur la grille, copie en miroir.
import { h } from './dom.js';
import { store } from '../core/store.js';
import * as ops from '../core/operations.js';
import { numberSpars } from '../cut/spars.js';
import { runTask } from './toolsPanelShared.js';

const AXES = ['x', 'y', 'z'];
const QUARTER_TURN = 90; // degrés

/**
 * Contenu de l'outil.
 * @param selection pièces sélectionnées
 * @param bounds    boîte englobante de la sélection (repère des pièces, mm)
 * @param panel     voir toolsPanelShared.js
 */
export function arrangeBody(selection, bounds, panel) {
  const selectedIds = () => selection.map((piece) => piece.id);

  /** Rend l'action « tourner la sélection de `degrees` autour de `axis` » (centre : celui de la sélection). */
  const rotate = (axis, degrees) => () => runTask('Rotation', async () => {
    const matrix = ops.rotationMatrix(axis, degrees, bounds.center);
    store.replacePieces(selectedIds(), ops.transformPieces(selection, matrix), 'Rotation');
  });
  const rotationRows = AXES.map((axis) => h('div', { class: 'field-inline' },
    h('span', {}, `Rotation ${axis.toUpperCase()}`),
    h('div', { class: 'btn-row', style: { flex: '0 0 auto' } },
      h('button', { class: 'btn', onclick: rotate(axis, -QUARTER_TURN) }, '−90°'),
      h('button', { class: 'btn', onclick: rotate(axis, QUARTER_TURN) }, '+90°'),
    )));

  const groundButton = h('button', { class: 'btn block' }, 'Poser sur la grille et centrer');
  groundButton.addEventListener('click', () => runTask('Placement', async () => {
    const matrix = ops.translationMatrix([-bounds.center[0], -bounds.center[1], -bounds.min[2]]);
    store.replacePieces(selectedIds(), ops.transformPieces(selection, matrix), 'Placement');
    panel.viewer.fit(ops.selectionBounds(store.pieces.filter((piece) => piece.visible)));
  }));

  /** Ajoute au projet une copie en miroir de la sélection, et la sélectionne. */
  const mirror = (axis) => () => runTask('Miroir', async () => {
    const copies = ops.mirrorCopies(selection, axis);
    store.commit('Miroir', () => {
      store.pieces = numberSpars([...store.pieces, ...copies]);
      store.selection = new Set(copies.map((piece) => piece.id));
    });
  });
  const mirrorField = h('div', { class: 'field' },
    h('span', {}, 'Copie en miroir (ex. aile gauche → droite)'),
    h('div', { class: 'btn-row' },
      ...AXES.map((axis) => h('button', { class: 'btn', onclick: mirror(axis) }, `Miroir ${axis.toUpperCase()}`))));

  return [...rotationRows, groundButton, mirrorField];
}
