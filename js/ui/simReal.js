// Pièce réelle dans la simulation : la mousse qui reste après la coupe (js/cut/realPiece.js), colorée
// selon l'écart au modèle 3D, et la légende posée sur la vue.
import * as THREE from 'three';
import { h } from './dom.js';
import { frNumber } from '../core/format.js';

const EXCESS_COLOR = new THREE.Color('#1f6fd6');  // trop de mousse
const EXACT_COLOR = new THREE.Color('#eceae4');   // conforme au modèle
const LOSS_COLOR = new THREE.Color('#d6301f');    // trop enlevé
const NEUTRAL_COLOR = new THREE.Color('#8d939c'); // fentes et trous voulus, bouts de la pièce

/** Écarts (mm) proposés pour la pleine couleur : le premier qui couvre l'essentiel de la pièce. */
const SCALES = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50];

/** Écart (mm) qui correspond à la pleine couleur. */
export function colorScale(real) {
  return SCALES.find((scale) => real.typical <= scale) || SCALES[SCALES.length - 1];
}

/**
 * Maillage coloré de la pièce réelle.
 * @param {import('../cut/realPiece.js').RealPiece} real
 * @returns {THREE.Mesh}
 */
export function createRealMesh(real) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(real.positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(real.indices, 1));
  geometry.computeVertexNormals();

  const scale = colorScale(real);
  const colors = new Float32Array(real.deviation.length * 3);
  const color = new THREE.Color();
  real.deviation.forEach((deviation, i) => {
    if (Number.isNaN(deviation)) color.copy(NEUTRAL_COLOR);
    else {
      const share = Math.min(1, Math.abs(deviation) / scale);
      color.copy(EXACT_COLOR).lerp(deviation > 0 ? EXCESS_COLOR : LOSS_COLOR, share);
    }
    color.toArray(colors, i * 3);
  });
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.75,
    side: THREE.DoubleSide,
  }));
  mesh.userData.real = real;
  return mesh;
}

/**
 * Montre la partie de la pièce réelle déjà coupée à l'instant `time` ; entière, bouts compris, une fois libérée.
 * @param {THREE.Mesh} mesh  maillage de createRealMesh
 */
export function setRealProgress(mesh, time, freed) {
  const { stripEnds, stripSize } = mesh.userData.real;
  if (freed) {
    mesh.geometry.setDrawRange(0, Infinity);
    return;
  }
  let lo = 0, hi = stripEnds.length; // nombre de bandes finies (dichotomie)
  while (lo < hi) {
    const middle = (lo + hi) >> 1;
    if (stripEnds[middle] <= time) lo = middle + 1;
    else hi = middle;
  }
  mesh.geometry.setDrawRange(0, lo * stripSize);
}

/**
 * Légende : échelle des couleurs, plus grands écarts et ce que la simulation suppose.
 * @param {import('../cut/realPiece.js').RealPiece|null} real  null : pas de pièce réelle à montrer
 */
export function realLegend(real) {
  if (!real) {
    return h('div', { class: 'real-legend' },
      h('b', {}, 'Pièce réelle'),
      h('p', { class: 'hint small' }, 'Pas disponible pour cette découpe : il faut une trajectoire sur la table (la broche rotative n’est pas encore prise en charge) qui laisse de la mousse.'));
  }
  const scale = frNumber(colorScale(real), 2);
  const mm = (v) => `${frNumber(v, 2)} mm`;
  const css = (color) => `#${color.getHexString()}`;
  const gradient = `linear-gradient(90deg, ${css(LOSS_COLOR)}, ${css(EXACT_COLOR)}, ${css(EXCESS_COLOR)})`;
  return h('div', { class: 'real-legend' },
    h('b', {}, 'Pièce réelle, écart au modèle'),
    h('div', { class: 'rl-scale', style: { background: gradient } }),
    h('div', { class: 'rl-labels' },
      h('span', {}, `−${scale} mm`), h('span', {}, '0'), h('span', {}, `+${scale} mm`)),
    h('div', { class: 'rl-row' }, h('span', {}, 'Pas assez de matière (rouge)'), h('b', {}, `${mm(real.loss)} maxi`)),
    h('div', { class: 'rl-row' }, h('span', {}, 'Trop de matière (bleu)'), h('b', {}, `${mm(real.excess)} maxi`)),
    h('p', { class: 'hint small' }, 'Elle se forme pendant la lecture ; va à la fin pour la voir entière.'),
    h('p', { class: 'hint small' }, real.bySpeed
      ? 'D’après les saignées mesurées du matériau, fil supposé droit.'
      : 'Saignée constante : ce matériau n’a pas deux vitesses mesurées, l’effet du rayonnement n’est donc pas visible.'));
}
