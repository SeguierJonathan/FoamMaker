// Outil « Clé d'aile (tube de carbone) » du panneau de préparation.
//
// Une clé est un tube droit (rond, carré ou rectangulaire) parallèle à un axe, partagé par tous les
// morceaux d'aile qu'il traverse : chaque pièce en garde une copie de même identifiant dans `spars`.
// Notations (voir cut/spars.js) : `a` et `b` sont les deux extrémités du tube dans le repère des
// pièces ; (pu, pv) sa position sur les deux axes perpendiculaires au tube ; d = diamètre,
// w = largeur le long de la corde, h = hauteur dans l'épaisseur du profil (mm).
import { h, icon, toast, fmt, numberInput, segmented } from './dom.js';
import { round } from '../core/format.js';
import { store } from '../core/store.js';
import * as ops from '../core/operations.js';
import { transformMesh, computeBounds } from '../geometry/mesh.js';
import { sectionLoops, outerLoop } from '../geometry/section.js';
import {
  makeSpar, sparPoint, sparCenter, sparFrame, fromSparFrame, clipToBounds, segmentHitsBox,
  nextSparNumber, sparText, sparTitle, sparSize, SPAR_SHAPES, ORDER, OTHER_NAMES, THROUGH_EXTRA,
} from '../cut/spars.js';
import { params, AXIS_INDEX, AXIS_CHOICES, pluralS, longestAxis } from './toolsPanelShared.js';

/** Plus petite dimension acceptée pour le trou d'une clé (mm). */
const MIN_HOLE_SIZE = 0.5;
/** Inclinaison maximale de la section d'une clé carrée ou rectangulaire (degrés). */
const MAX_SECTION_TILT = 45;
/** Le profil de référence est lu un peu en retrait de l'extrémité de la pièce (mm). */
const PROFILE_INSET = 0.05;
/** Tolérance pour dire qu'une clé traverse la boîte d'une pièce (mm). */
const CROSSING_PAD = 0.5;
/** Dépassement affiché d'une clé traversante en cours de réglage, de chaque côté de la sélection (mm). */
const DRAFT_OVERHANG = 10;

/** Clés déjà posées : sombres ; clé en cours de réglage : orange. */
const PLACED_TUBE_STYLE = { color: '#1f2227', opacity: 0.85 };
const DRAFT_TUBE_STYLE = { color: '#f26b0f', opacity: 0.75 };

const positionHint = (axisName) => (
  `Coordonnée ${axisName} de l’axe de la clé (repère de la vue 3D). Tu peux l’ajuster à la main.`
);

// Profil de l'extrémité de référence, gardé en cache : le calage se refait à chaque frappe.
// { key, w: position de la section le long du tube, loop: contour extérieur du profil }
const profileCache = { key: '' };

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

// ------------------------------------------------------------------ géométrie de la clé

/** Tube en cours de réglage (extrémités dans le repère des pièces), d'après les paramètres et la sélection. */
function draftSpar(bounds) {
  const spar = params.spar;
  if (!spar.axis || spar.pu === null) return null;
  const axisIndex = AXIS_INDEX[spar.axis];
  const through = spar.mode === 'through';
  const start = through ? bounds.min[axisIndex] - THROUGH_EXTRA : bounds.min[axisIndex] + spar.from;
  const end = through ? bounds.max[axisIndex] + THROUGH_EXTRA : bounds.min[axisIndex] + spar.to;
  const tilt = (spar.tilt * Math.PI) / 180;
  // hauteur de la clé : dans l'épaisseur du profil
  const up = fromSparFrame(spar.axis, [Math.sin(tilt), 0, Math.cos(tilt)]);
  return {
    shape: spar.shape,
    d: spar.d,
    w: spar.w,
    h: spar.h,
    up,
    a: sparPoint(spar.axis, start, spar.pu, spar.pv),
    b: sparPoint(spar.axis, end, spar.pu, spar.pv),
    through,
  };
}

/** Données d'affichage d'une clé (tube rond ou boîte). */
function tubeView(spar) {
  const { w: width, h: height } = sparSize(spar);
  return spar.shape === 'square' || spar.shape === 'rect'
    ? { r: width / 2, w: width, h: height, up: spar.up }
    : { r: spar.d / 2 };
}

/** Pièces visibles hors de `ids` que le segment traverse. */
function crossedBy(spar, ids) {
  return store.pieces.filter((piece) => (
    piece.visible && !ids.has(piece.id) && segmentHitsBox(spar, ops.boundsOf(piece.mesh), CROSSING_PAD)
  ));
}

/** Toutes les clés du projet : { s: la clé, ids: Set des pièces qui la portent }, dans l'ordre des numéros. */
function projectSpars() {
  const byId = new Map();
  for (const piece of store.pieces) {
    for (const spar of piece.spars || []) {
      if (!byId.has(spar.id)) byId.set(spar.id, { s: spar, ids: new Set() });
      byId.get(spar.id).ids.add(piece.id);
    }
  }
  return [...byId.values()].sort((x, y) => (x.s.n || 0) - (y.s.n || 0));
}

/** Ajoute la clé aux pièces `ids` qui ne la portent pas encore (une opération annulable). */
function addSparTo(spar, ids, label = 'Clé d’aile') {
  return store.commit(label, () => {
    store.pieces = store.pieces.map((piece) => {
      const spars = piece.spars || [];
      const needsIt = ids.has(piece.id) && !spars.some((other) => other.id === spar.id);
      return needsIt ? { ...piece, spars: [...spars, structuredClone(spar)] } : piece;
    });
  });
}

/** Retire la clé des pièces `ids` (une opération annulable). */
function removeSparFrom(spar, ids, label = 'Clé d’aile') {
  return store.commit(label, () => {
    store.pieces = store.pieces.map((piece) => (
      ids.has(piece.id)
        ? { ...piece, spars: (piece.spars || []).filter((other) => other.id !== spar.id) }
        : piece
    ));
  });
}

/**
 * Position du tube d'après la corde : profil à l'extrémité choisie de la sélection, calculé comme à
 * la découpe. Met à jour params.spar.pu / pv ; rend false si le profil est illisible.
 */
function calibrate(selection, bounds) {
  const spar = params.spar;
  const axisIndex = AXIS_INDEX[spar.axis];
  const atMax = spar.end === 'max';
  // Pièce dont le bout est le plus proche de l'extrémité de la sélection
  const target = atMax ? bounds.max[axisIndex] : bounds.min[axisIndex];
  let best = null;
  for (const piece of selection) {
    const pieceBounds = ops.boundsOf(piece.mesh);
    const distance = Math.abs((atMax ? pieceBounds.max[axisIndex] : pieceBounds.min[axisIndex]) - target);
    if (!best || distance < best.distance) best = { piece, distance };
  }
  const cacheKey = `${best.piece.id}:${best.piece.mesh.positions.length}:${spar.axis}:${spar.end}`;
  if (profileCache.key !== cacheKey) {
    // axe du tube -> y, comme pour la découpe
    const oriented = transformMesh(best.piece.mesh, sparFrame(spar.axis));
    const orientedBounds = computeBounds(oriented);
    const w = atMax ? orientedBounds.max[1] - PROFILE_INSET : orientedBounds.min[1] + PROFILE_INSET;
    Object.assign(profileCache, { key: cacheKey, w, loop: outerLoop(sectionLoops(oriented, w)) });
  }
  const { w, loop } = profileCache;
  const center = loop && sparCenter(loop, { pos: spar.pct, vert: spar.vert });
  if (!center) return false;
  const position = fromSparFrame(spar.axis, [center.x, w, center.y]);
  spar.pu = round(position[ORDER[spar.axis][0]]);
  spar.pv = round(position[ORDER[spar.axis][1]]);
  return true;
}

/**
 * Prépare params.spar pour la sélection : axe par défaut, position calée sur le profil, étendue.
 * Les valeurs déjà réglées sont gardées tant que la sélection reste apparentée.
 */
function adoptSelection(selection, bounds) {
  const spar = params.spar;
  const selectionKey = selection.map((piece) => piece.id).join(',');
  if (spar.key !== selectionKey) {
    // Autre sélection : on garde le réglage si elle reprend des morceaux de la précédente (ajout de morceaux)
    const previousIds = new Set(spar.key.split(','));
    const related = selection.some((piece) => previousIds.has(String(piece.id)));
    Object.assign(spar, related
      ? { key: selectionKey, from: null, to: null }
      : { key: selectionKey, axis: null, pu: null, pv: null, from: null, to: null });
  }
  if (!spar.axis) spar.axis = longestAxis(bounds); // le tube suit la plus grande dimension : l'envergure
  const [indexU, indexV] = ORDER[spar.axis];
  // Nouvelle sélection ou autre axe : la clé est calée d'emblée sur le profil (sinon au centre)
  if (spar.pu === null && !calibrate(selection, bounds)) {
    spar.pu = round(bounds.center[indexU]);
    spar.pv = round(bounds.center[indexV]);
  }
  if (spar.from === null || spar.to === null) {
    spar.from = 0;
    spar.to = round(bounds.size[AXIS_INDEX[spar.axis]]);
  }
}

// ------------------------------------------------------------------ champs de l'outil

/**
 * Champ numérique libellé. `options` : { step, unit, hint }. L'élément rendu porte `input`
 * (le champ de saisie), pour pouvoir en changer la valeur après un recalage.
 */
function numberField(label, value, onInput, options = {}) {
  const number = numberInput({
    value: round(value),
    step: options.step || 1,
    unit: options.unit || 'mm',
    onInput,
  });
  const element = h('label', { class: 'field', title: options.hint || '' }, h('span', {}, label), number.wrap);
  element.input = number.input;
  return element;
}

/** Champs de dimension du trou selon la forme, plus l'inclinaison pour les sections non rondes. */
function sizeFields(field) {
  const spar = params.spar;
  const fields = [];
  if (spar.shape === 'round') {
    fields.push(field('Diamètre du trou', spar.d, (v) => { spar.d = Math.max(MIN_HOLE_SIZE, v); },
      { step: 0.1, hint: 'Tube + un peu de jeu (ex. tube Ø 8 → 8,2 mm)' }));
  } else if (spar.shape === 'square') {
    fields.push(field('Côté du trou', spar.w, (v) => { spar.w = Math.max(MIN_HOLE_SIZE, v); },
      { step: 0.1, hint: 'Clé + un peu de jeu (ex. clé de 10 mm → 10,2 mm)' }));
  } else {
    fields.push(h('div', { class: 'grid2' },
      field('Largeur (corde)', spar.w, (v) => { spar.w = Math.max(MIN_HOLE_SIZE, v); },
        { step: 0.1, hint: 'Le long de la corde du profil, jeu compris' }),
      field('Hauteur (épaisseur)', spar.h, (v) => { spar.h = Math.max(MIN_HOLE_SIZE, v); },
        { step: 0.1, hint: 'Dans l’épaisseur du profil, jeu compris' })));
  }
  if (spar.shape !== 'round') {
    fields.push(field('Inclinaison de la clé', spar.tilt,
      (v) => { spar.tilt = clamp(v, -MAX_SECTION_TILT, MAX_SECTION_TILT); },
      {
        unit: '°',
        step: 1,
        hint: 'Rotation de la section autour de l’axe du tube (0° = côtés alignés sur la corde et l’épaisseur)',
      }));
  }
  return fields;
}

/**
 * Calage sur le profil d'une extrémité de la sélection, en direct : changer le % (ou l'extrémité)
 * replace aussitôt la clé et met à jour les champs de position.
 */
function calibrationFields(selection, bounds, field, panel) {
  const spar = params.spar;
  const [nameU, nameV] = OTHER_NAMES[spar.axis];
  const positionU = field(`Position ${nameU}`, spar.pu, (v) => { spar.pu = v; }, { hint: positionHint(nameU) });
  const positionV = field(`Position ${nameV}`, spar.pv, (v) => { spar.pv = v; }, { hint: positionHint(nameV) });
  const recalibrate = () => {
    if (!calibrate(selection, bounds)) {
      toast('Impossible de lire le profil à cette extrémité.', 'warn');
      return;
    }
    positionU.input.value = spar.pu;
    positionV.input.value = spar.pv;
    panel.updatePreview();
  };
  return [
    h('div', { class: 'field' },
      h('span', {}, 'Profil de référence'),
      segmented([['min', 'Début'], ['max', 'Fin']], spar.end, (end) => {
        spar.end = end;
        recalibrate();
      })),
    h('div', { class: 'grid2' },
      field('Sur la corde', spar.pct,
        (v) => {
          spar.pct = clamp(v, 0, 100);
          recalibrate();
        },
        { unit: '%', hint: 'Depuis le bord d’attaque, en pourcentage de la corde du profil de référence' }),
      field('Dans l’épaisseur', spar.vert,
        (v) => {
          spar.vert = clamp(v, 0, 100);
          recalibrate();
        },
        { unit: '%', step: 5, hint: '0 % = dessous, 50 % = au milieu, 100 % = dessus' })),
    h('div', { class: 'grid2' }, positionU, positionV),
    h('p', { class: 'hint small' }, 'La clé suit le pourcentage dès que tu le changes ; la position en mm reste ajustable à la main. Sur une aile en V ou en flèche, prends comme référence l’extrémité où la corde est la plus grande : la clé reste droite sur toute la longueur.'),
  ];
}

/** Étendue : traversant tous les morceaux, ou longueur définie (début et fin depuis le début de la sélection). */
function extentFields(bounds, field, panel) {
  const spar = params.spar;
  const length = bounds.size[AXIS_INDEX[spar.axis]];
  const fields = [
    h('div', { class: 'field' },
      h('span', {}, 'Étendue du tube'),
      segmented([['through', 'Traverse tout'], ['length', 'Longueur définie']], spar.mode, (mode) => {
        spar.mode = mode;
        panel.rebuild();
      })),
  ];
  if (spar.mode !== 'length') {
    fields.push(h('p', { class: 'hint small' },
      'Le tube passe dans tous les morceaux sélectionnés, d’un bout à l’autre.'));
    return fields;
  }
  const rangeHint = `Distance depuis le début de la sélection (0 à ${fmt(length)} mm)`;
  fields.push(
    h('div', { class: 'grid2' },
      field('Début', spar.from, (v) => { spar.from = Math.max(0, Math.min(v, spar.to)); }, { hint: rangeHint }),
      field('Fin', spar.to, (v) => { spar.to = Math.max(spar.from, Math.min(v, length)); }, { hint: rangeHint })),
    h('p', { class: 'hint small' }, `La sélection mesure ${fmt(length)} mm sur l’axe ${spar.axis.toUpperCase()}. Le fil ne peut pas s’arrêter au milieu d’un morceau : un morceau à moitié couvert est percé en entier. Coupe l’aile à la fin du tube (outil « Couper par un plan »).`),
  );
  return fields;
}

/** Morceaux non sélectionnés que la nouvelle clé traverse aussi : on propose de les inclure (ou null). */
function crossedPiecesOffer(bounds, selectedIds) {
  const draft = draftSpar(bounds);
  const crossed = draft ? crossedBy(draft, selectedIds) : [];
  if (!crossed.length) return null;
  const s = pluralS(crossed.length);
  const names = crossed.map((piece) => piece.name).join(', ');
  const includeThem = () => {
    store.select([...selectedIds, ...crossed.map((piece) => piece.id)], 'replace');
  };
  return h('div', { class: 'spar-more' },
    h('p', { class: 'hint small' },
      `La clé traverse aussi ${crossed.length} autre${s} pièce${s} non sélectionnée${s} (${names}).`),
    h('button', { class: 'btn block', onclick: includeThem }, icon('plus'), `Les inclure dans la sélection`));
}

/** Bouton qui crée la clé en cours de réglage sur toutes les pièces sélectionnées. */
function createSparButton(selection, bounds, selectedIds) {
  const createSpar = () => {
    const draft = draftSpar(bounds);
    if (!draft) return;
    const spar = makeSpar({ ...draft, n: nextSparNumber(store.pieces) });
    addSparTo(spar, selectedIds);
    const count = selection.length;
    toast(`${sparTitle(spar)} (${sparText(spar)}) créée sur ${count} pièce${pluralS(count)}. Règle la fente d’accès page Découpe.`);
  };
  const label = selection.length > 1
    ? `Créer une clé sur les ${selection.length} pièces`
    : 'Créer la clé sur la pièce';
  return h('button', { class: 'btn primary block', onclick: createSpar }, icon('plus'), label);
}

/** Ligne d'une clé du projet : résumé et boutons (étendre, sélectionner, retirer). */
function projectSparRow({ s: spar, ids }, index, selection, selectedIds) {
  const length = Math.hypot(spar.b[0] - spar.a[0], spar.b[1] - spar.a[1], spar.b[2] - spar.a[2]);
  const selectedCount = selection.filter((piece) => ids.has(piece.id)).length;
  const missing = selection.filter((piece) => !ids.has(piece.id));
  const crossed = crossedBy(spar, ids);
  const carrierNames = store.pieces.filter((piece) => ids.has(piece.id)).map((piece) => piece.name);
  const idsOf = (pieces) => new Set(pieces.map((piece) => piece.id));

  const buttons = [];
  if (missing.length) {
    buttons.push(h('button', {
      class: 'btn',
      title: 'Ajoute cette clé aux pièces sélectionnées qui ne l’ont pas : le trou y sera aligné',
      onclick: () => addSparTo(spar, idsOf(missing), 'Étendre la clé d’aile'),
    }, `+ sélection (${missing.length})`));
  }
  if (crossed.length) {
    buttons.push(h('button', {
      class: 'btn',
      title: `Ajoute cette clé aux pièces qu’elle traverse : ${crossed.map((piece) => piece.name).join(', ')}`,
      onclick: () => addSparTo(spar, idsOf(crossed), 'Étendre la clé d’aile'),
    }, `+ pièces traversées (${crossed.length})`));
  }
  buttons.push(h('button', {
    class: 'btn',
    title: 'Sélectionne les pièces qui portent cette clé',
    onclick: () => store.select([...ids], 'replace'),
  }, 'Sélectionner'));
  if (selectedCount) {
    buttons.push(h('button', {
      class: 'icon-btn',
      title: 'Retirer cette clé des pièces sélectionnées',
      onclick: () => removeSparFrom(spar, selectedIds),
    }, icon('trash')));
  }

  const extent = spar.through ? 'traverse tout' : `longueur ${fmt(length)} mm`;
  const selectedNote = selectedCount ? ` (dont ${selectedCount} sélectionnée${pluralS(selectedCount)})` : '';
  return h('div', { class: 'op-row static spar-row' + (selectedCount ? ' on' : '') },
    h('div', { class: 'grow' },
      h('b', {}, `${sparTitle(spar, index)} · ${sparText(spar)}`),
      h('div', { class: 'hint small', title: carrierNames.join(', ') },
        `${extent} · ${ids.size} pièce${pluralS(ids.size)}${selectedNote}`),
      h('div', { class: 'btn-row' }, ...buttons)));
}

/** Toutes les clés du projet (une clé = un seul tube, partagé par plusieurs morceaux) ; [] s'il n'y en a pas. */
function projectSparList(selection, selectedIds) {
  const spars = projectSpars();
  if (!spars.length) return [];
  return [
    h('div', { class: 'field' }, h('span', {}, 'Clés d’aile du projet')),
    h('div', { class: 'ops-list' },
      ...spars.map((entry, index) => projectSparRow(entry, index, selection, selectedIds))),
  ];
}

/**
 * Contenu de l'outil : réglage d'une nouvelle clé (axe, forme, dimensions, calage sur le profil,
 * étendue), bouton de création, puis la liste des clés du projet.
 * @param selection pièces sélectionnées
 * @param bounds    boîte englobante de la sélection (repère des pièces, mm)
 * @param panel     voir toolsPanelShared.js
 */
export function sparBody(selection, bounds, panel) {
  const spar = params.spar;
  adoptSelection(selection, bounds);

  // Tout champ modifié met à jour l'aperçu de la clé dans la vue 3D
  const field = (label, value, set, options) => numberField(label, value, (v) => {
    set(v);
    panel.updatePreview();
  }, options);
  const selectedIds = new Set(selection.map((piece) => piece.id));

  return [
    h('p', { class: 'hint small' }, 'Une clé droite, parallèle à l’axe choisi (en général le long de l’aile). Sélectionne tous les morceaux de l’aile (Ctrl + clic) : une seule clé les traverse tous, trous alignés, même sur une aile en V ou en flèche. Chaque morceau découpe ensuite son trou page Découpe, avec une fente d’accès.'),
    h('div', { class: 'field' },
      h('span', {}, 'Axe de la clé'),
      segmented(AXIS_CHOICES, spar.axis, (axis) => {
        spar.axis = axis;
        spar.pu = null;
        spar.from = null;
        panel.rebuild();
      })),
    h('div', { class: 'field' },
      h('span', {}, 'Forme'),
      segmented(SPAR_SHAPES, spar.shape, (shape) => {
        spar.shape = shape;
        panel.rebuild();
      })),
    ...sizeFields(field),
    ...calibrationFields(selection, bounds, field, panel),
    ...extentFields(bounds, field, panel),
    crossedPiecesOffer(bounds, selectedIds),
    createSparButton(selection, bounds, selectedIds),
    ...projectSparList(selection, selectedIds),
  ];
}

// ------------------------------------------------------------------ aperçu dans la vue 3D

/**
 * Tubes à afficher dans la vue 3D (liste pour viewer.setTubes) : ceux des pièces visibles (sombres)
 * et, si l'outil est ouvert, celui en cours de réglage (orange).
 */
export function sparTubes() {
  const tubes = [];
  // Une clé partagée est dessinée une seule fois, sur la longueur de toutes les pièces qui la portent
  const byId = new Map();
  for (const piece of store.pieces) {
    if (!piece.visible) continue;
    for (const spar of piece.spars || []) {
      const entry = byId.get(spar.id) || { spar, bounds: [] };
      entry.bounds.push(ops.boundsOf(piece.mesh));
      byId.set(spar.id, entry);
    }
  }
  for (const { spar, bounds } of byId.values()) {
    const union = {
      min: [0, 1, 2].map((i) => Math.min(...bounds.map((box) => box.min[i]))),
      max: [0, 1, 2].map((i) => Math.max(...bounds.map((box) => box.max[i]))),
    };
    const segment = clipToBounds(spar, union);
    if (segment) tubes.push({ ...segment, ...tubeView(spar), ...PLACED_TUBE_STYLE });
  }
  const selection = store.selected();
  if (params.open === 'spar' && selection.length) {
    const selectionBounds = ops.selectionBounds(selection);
    const draft = draftSpar(selectionBounds);
    const segment = draft && clipToBounds(draft, selectionBounds, draft.through ? DRAFT_OVERHANG : 0);
    if (segment) tubes.push({ ...segment, ...tubeView(draft), ...DRAFT_TUBE_STYLE });
  }
  return tubes;
}
