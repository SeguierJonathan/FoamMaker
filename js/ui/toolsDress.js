// Outil « Dresser un bloc » : formulaire des coupes (aux cotes ou libres).
// Une coupe (« op ») est de type 'h' (horizontale à la hauteur y), 'v' (verticale à la distance x de
// l'avant) ou 'a' (en biais : hauteur y1 à l'avant, angle en degrés). Cotes en mm, depuis l'avant et
// le bas du bloc.
import { h, icon, fmt } from './dom.js';
import { dressOps } from '../tools/toolPaths.js';
import { field, numberField, segmentedField, materialSelect, smallHint } from './toolsForm.js';

/** Hauteur à l'arrière du bloc (mm) d'une coupe en biais ; blockDepth : profondeur X du bloc. */
function slantedBackHeight(op, blockDepth) {
  return op.y1 + Math.tan(((op.angle || 0) * Math.PI) / 180) * blockDepth;
}

/**
 * Coupes à faire, sous la forme attendue par dressPath : calculées d'après les cotes finies (mode
 * « Aux cotes ») ou saisies une à une (mode « Coupes libres », l'angle d'un biais devenant y1 / y2).
 */
export function currentDressOps(state, material) {
  if (state.dress.mode === 'target') {
    return dressOps(state.raw, state.dress.target, material.kerf, state.dress.align);
  }
  return state.dress.ops.map((op) => (op.type === 'a'
    ? { type: 'a', y1: op.y1, y2: slantedBackHeight(op, state.raw.x) }
    : op));
}

/** Mode « Aux cotes » : cotes finies, position du bloc fini et liste (non modifiable) des coupes. */
function targetModeFields(ctx) {
  const { state } = ctx;
  const material = ctx.material();
  const opLines = currentDressOps(state, material).map((op, i) => h('div', { class: 'op-row static' },
    h('b', {}, `${i + 1}.`),
    op.type === 'h' ? `Horizontale à ${fmt(op.y, 2)} mm du bas` : `Verticale à ${fmt(op.x, 2)} mm de l’avant`));
  return [
    h('div', { class: 'grid2' },
      field('Profondeur finie', numberField(ctx, state.dress.target, 'x', { step: 5, rebuild: true })),
      field('Hauteur finie', numberField(ctx, state.dress.target, 'y', { step: 5, rebuild: true }))),
    segmentedField(
      'Bloc fini en X',
      [['front', 'À l’avant'], ['center', 'Au centre'], ['back', 'À l’arrière']],
      state.dress.align,
      (align) => {
        state.dress.align = align;
        ctx.changed(true);
      },
    ),
    smallHint(`Le bas du bloc est gardé (posé sur la table). Dessus coupé à l’horizontale, avant et arrière coupés à la verticale ; la saignée (${material.kerf} mm) est reportée côté chute. La longueur le long du fil ne se coupe pas au fil.`),
    h('div', { class: 'ops-list' }, ...opLines),
  ];
}

/** Titre d'une coupe libre selon son type. */
function opTypeLabel(type) {
  if (type === 'h') return 'Horizontale';
  if (type === 'v') return 'Verticale';
  return 'En biais';
}

/** Champs de saisie d'une coupe libre, selon son type. */
function freeOpFields(ctx, op) {
  if (op.type === 'h') {
    return [field('Hauteur depuis le bas', numberField(ctx, op, 'y', { step: 1 }))];
  }
  if (op.type === 'v') {
    return [field('Distance depuis l’avant', numberField(ctx, op, 'x', { step: 1 }))];
  }
  const backHeight = slantedBackHeight(op, ctx.state.raw.x);
  return [
    h('div', { class: 'grid2' },
      field('Hauteur à l’avant', numberField(ctx, op, 'y1', { step: 1, rebuild: true })),
      field('Angle', numberField(ctx, op, 'angle', { step: 1, unit: '°', rebuild: true }))),
    h('div', { class: 'hint small' },
      `Hauteur à l’arrière : ${fmt(backHeight, 1)} mm (angle positif : monte vers l’arrière).`),
  ];
}

/** Une coupe libre : titre, boutons « monter » (sauf la première) et « supprimer », puis ses champs. */
function freeOpRow(ctx, op, index) {
  const ops = ctx.state.dress.ops;
  const removeButton = h('button', {
    class: 'icon-btn',
    title: 'Supprimer',
    onclick: () => {
      ops.splice(index, 1);
      ctx.changed(true);
    },
  }, icon('trash'));
  const moveUpButton = index
    ? h('button', {
      class: 'icon-btn',
      title: 'Monter',
      onclick: () => {
        [ops[index - 1], ops[index]] = [ops[index], ops[index - 1]];
        ctx.changed(true);
      },
    }, '↑')
    : null;
  return h('div', { class: 'op-row' },
    h('div', { class: 'op-head' }, h('b', {}, `${index + 1}. ${opTypeLabel(op.type)}`), moveUpButton, removeButton),
    ...freeOpFields(ctx, op));
}

/** Mode « Coupes libres » : la liste modifiable des coupes et les boutons pour en ajouter. */
function freeModeFields(ctx) {
  const { state } = ctx;
  /** Bouton « + … » : ajoute la coupe créée par makeOp (cotes de départ d'après le bloc brut). */
  const addButton = (label, makeOp) => h('button', {
    class: 'btn',
    onclick: () => {
      state.dress.ops.push(makeOp());
      ctx.changed(true);
    },
  }, '+ ' + label);
  return [
    h('div', { class: 'ops-list' }, ...state.dress.ops.map((op, i) => freeOpRow(ctx, op, i))),
    h('div', { class: 'row wrap' },
      addButton('Horizontale', () => ({ type: 'h', y: Math.round(state.raw.y * 0.8) })),
      addButton('Verticale', () => ({ type: 'v', x: Math.round(state.raw.x / 2) })),
      addButton('En biais', () => ({ type: 'a', y1: Math.round(state.raw.y / 2), angle: 10 }))),
    smallHint('Cotes du fil (centre de la saignée), depuis l’avant et le bas du bloc. Les coupes se font dans l’ordre ; horizontales et biais de l’avant vers l’arrière, verticales du haut vers le bas.'),
  ];
}

/** Carte « Coupes » du formulaire de gauche. */
export function dressForm(ctx) {
  const { state } = ctx;
  const card = h('section', { class: 'card' },
    h('h2', {}, 'Coupes'),
    materialSelect(ctx),
    segmentedField('Mode', [['target', 'Aux cotes'], ['free', 'Coupes libres']], state.dress.mode, (mode) => {
      state.dress.mode = mode;
      ctx.changed(true);
    }));
  card.append(...(state.dress.mode === 'target' ? targetModeFields(ctx) : freeModeFields(ctx)));
  return card;
}
