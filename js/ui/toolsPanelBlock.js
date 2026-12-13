// Outil « Bloc de matière » du panneau de préparation.
//
// Sens du fil, bloc minimal par pièce ou bloc commun (tronçons d'aile), marges ou bloc à la main.
// Les réglages s'appliquent aux pièces sélectionnées et à celles qui partagent leur bloc.
// Dimensions d'un bloc (blockBox(...).sizeCut) : [profondeur, longueur le long du fil, hauteur],
// notées x, w, y dans les réglages de découpe (voir cut/job.js).
import { h, toast, fmt, numberInput, segmented } from './dom.js';
import { round } from '../core/format.js';
import { store } from '../core/store.js';
import { cutSettings, blockBox, blockMembers, sharedKey } from '../cut/job.js';
import { AXIS_CHOICES, pluralS } from './toolsPanelShared.js';

/** Quarts de tour proposés autour du fil (degrés). */
const ROTATIONS = [0, 90, 180, 270];
/** Nombre de pièces dont les dimensions de bloc sont détaillées sous l'outil. */
const MAX_SIZES_LISTED = 8;
/** Nombre maximal de blocs dessinés dans la vue 3D. */
const MAX_BLOCKS_SHOWN = 60;
/** Pas des champs de dimension du bloc manuel (mm). */
const BLOCK_SIZE_STEP = 5;

/** Pièces sélectionnées et celles qui partagent leur bloc, sans doublon. */
function blockTargets(selection) {
  const byId = new Map(selection.flatMap((piece) => blockMembers(piece)).map((piece) => [piece.id, piece]));
  return [...byId.values()];
}

/** Réglages de découpe de la pièce, avec un bloc qui n'est plus partagé. */
function withOwnBlock(piece) {
  const settings = cutSettings(piece);
  return { ...settings, block: { ...settings.block, shared: null, alignGroup: false } };
}

/**
 * Contenu de l'outil : sens du fil, partage du bloc, marges ou dimensions, résumé des dimensions.
 * @param selection pièces sélectionnées (au moins une)
 */
export function blockBody(selection) {
  const first = selection[0];
  const settings = cutSettings(first);
  const targets = blockTargets(selection);
  const targetIds = targets.map((piece) => piece.id);
  const sharedKeys = new Set(selection.map(sharedKey));
  const common = sharedKeys.size === 1 && !sharedKeys.has(null) && targets.length > 1;

  /**
   * Modifie les réglages de toutes les pièces visées. `coalesceKey` : les frappes successives dans
   * un même champ ne font qu'une étape d'historique.
   */
  const setAll = (change, label, coalesceKey) => store.setCut(
    targetIds,
    (piece) => {
      const next = structuredClone(cutSettings(piece));
      change(next);
      return next;
    },
    label,
    coalesceKey ? `block:${targetIds.join(',')}:${coalesceKey}` : null,
  );
  /** Champ numérique (mm) d'un réglage du bloc. `options` : { step, hint }. */
  const numberField = (label, value, set, coalesceKey, options = {}) => {
    const number = numberInput({
      value: round(value),
      step: options.step || 1,
      unit: 'mm',
      onInput: (v) => setAll((next) => set(next, v), 'Bloc de matière', coalesceKey),
    });
    return h('label', { class: 'field', title: options.hint || '' }, h('span', {}, label), number.wrap);
  };

  const block = { selection, first, settings, targets, targetIds, common, setAll, numberField };
  // Automatique (marges) ou manuel (bloc dont on dispose) : manuel pour une pièce seule
  const manualAllowed = selection.length === 1 && !common;
  const manual = manualAllowed && settings.block.mode === 'manual';
  return [
    ...wireDirectionFields(block),
    ...sharingFields(block),
    manualAllowed ? modeSelector(block) : null,
    ...(manual ? manualBlockFields(block) : [marginFields(block)]),
    blockSizes(selection),
  ];
}

/** Sens du fil (orientation de la pièce dans le bloc). */
function wireDirectionFields({ settings, setAll }) {
  const flip = h('input', { type: 'checkbox', checked: !!settings.flip });
  flip.addEventListener('change', () => setAll((next) => { next.flip = flip.checked; }, 'Sens du fil'));
  const setWireAxis = (axis) => setAll((next) => {
    next.wireAxis = axis;
    next.place = { x: null, w: null };
  }, 'Sens du fil');
  const setRotation = (degrees) => setAll((next) => { next.rotation = +degrees; }, 'Sens du fil');
  return [
    h('div', { class: 'field' },
      h('span', {}, 'Axe le long du fil'),
      segmented(AXIS_CHOICES, settings.wireAxis, setWireAxis)),
    h('div', { class: 'field' },
      h('span', {}, 'Rotation autour du fil'),
      segmented(ROTATIONS.map((v) => [String(v), `${v}°`]), String(settings.rotation), setRotation)),
    h('label', { class: 'check' }, flip, 'Retourner (inverser gauche / droite)'),
  ];
}

/** Bloc commun ou un bloc par pièce (plusieurs pièces), ou sortie du bloc commun (une pièce). */
function sharingFields({ selection, first, targets, targetIds, common }) {
  const fields = [];
  if (selection.length > 1) {
    fields.push(h('div', { class: 'field' },
      h('span', {}, 'Blocs'),
      segmented([['own', 'Un bloc par pièce'], ['common', 'Bloc commun']], common ? 'common' : 'own', (choice) => {
        if (choice === 'common') shareBlock(selection, first);
        else store.setCut(targetIds, withOwnBlock, 'Un bloc par pièce');
      })));
  } else if (common) {
    const others = targets.length - 1;
    fields.push(h('div', { class: 'row gap' },
      h('p', { class: 'hint small grow', style: { margin: 0 } },
        `Bloc commun avec ${others} autre${pluralS(others)} pièce${pluralS(others)}.`),
      h('button', {
        class: 'btn small',
        onclick: () => store.setCut([first.id], withOwnBlock, 'Bloc à part'),
      }, 'Bloc à part')));
  }
  if (common) {
    fields.push(h('p', { class: 'hint small' }, 'Tous les blocs ont la même profondeur et la même hauteur ; chaque tronçon garde sa position réelle (flèche, dièdre). Posés bout à bout, les blocs et leurs dépouilles se raccordent pour le collage. Les marges s’appliquent autour de l’ensemble.'));
  }
  return fields;
}

/** Donne aux pièces sélectionnées un bloc commun, calé sur les réglages de la première. */
function shareBlock(selection, first) {
  const sharedId = 'b' + Date.now().toString(36);
  const source = cutSettings(first);
  store.setCut(selection.map((piece) => piece.id), (piece) => {
    const settings = cutSettings(piece);
    // même sens du fil et mêmes marges pour tous : sinon les positions relatives n'ont pas de sens
    return {
      ...settings,
      wireAxis: source.wireAxis,
      rotation: source.rotation,
      flip: source.flip,
      block: {
        ...settings.block,
        mode: 'auto',
        shared: sharedId,
        alignGroup: false,
        margin: source.block.margin,
        marginTop: source.block.marginTop,
        marginBottom: source.block.marginBottom,
      },
    };
  }, 'Bloc commun');
  toast(`Les ${selection.length} pièces partagent maintenant un bloc de même profondeur et même hauteur.`);
}

/** Choix « Automatique / Manuel » ; le passage en manuel part des dimensions du bloc automatique. */
function modeSelector({ first, settings, setAll }) {
  return segmented([['auto', 'Automatique'], ['manual', 'Manuel']], settings.block.mode, (mode) => setAll((next) => {
    next.block.mode = mode;
    if (mode === 'manual' && !next.block.size) {
      const size = blockBox(first).sizeCut;
      next.block.size = { x: round(size[0]), w: round(size[1]), y: round(size[2]) };
    }
  }, 'Mode du bloc'));
}

/** Bloc manuel : dimensions du bloc dont on dispose et position de la pièce dedans. */
function manualBlockFields({ first, settings, numberField }) {
  const size = blockBox(first).sizeCut;
  const offset = settings.block.offset;
  const sizeStep = { step: BLOCK_SIZE_STEP };
  return [
    h('p', { class: 'hint small' }, 'Dimensions du bloc de mousse dont tu disposes.'),
    h('div', { class: 'grid3' },
      numberField('Profondeur', size[0], (next, v) => { next.block.size.x = v; }, 'bx', sizeStep),
      numberField('Longueur (fil)', size[1], (next, v) => { next.block.size.w = v; }, 'bw', sizeStep),
      numberField('Hauteur', size[2], (next, v) => { next.block.size.y = v; }, 'by', sizeStep)),
    h('p', { class: 'hint small' }, 'Position de la pièce dans le bloc (centrée par défaut) :'),
    h('div', { class: 'grid3' },
      numberField('Décalage prof.', offset.x, (next, v) => { next.block.offset.x = v; }, 'ox'),
      numberField('Le long du fil', offset.w, (next, v) => { next.block.offset.w = v; }, 'ow'),
      numberField('Hauteur', offset.y, (next, v) => { next.block.offset.y = v; }, 'oy')),
    numberField('Marge sous la pièce', settings.block.marginBottom,
      (next, v) => { next.block.marginBottom = v; }, 'mb'),
  ];
}

/** Bloc automatique : marges autour de la pièce (ou de l'ensemble pour un bloc commun). */
function marginFields({ settings, numberField }) {
  const margins = settings.block;
  return h('div', { class: 'grid2' },
    numberField('Marge avant / arrière', margins.margin, (next, v) => { next.block.margin = v; }, 'm'),
    numberField('Marge aux extrémités', margins.marginEnds, (next, v) => { next.block.marginEnds = v; }, 'me',
      { hint: 'À chaque bout, le long du fil' }),
    numberField('Marge dessus', margins.marginTop, (next, v) => { next.block.marginTop = v; }, 'mt'),
    numberField('Marge dessous', margins.marginBottom, (next, v) => { next.block.marginBottom = v; }, 'mb',
      { hint: 'Laisse le fil passer sous la pièce' }));
}

/** Résumé des dimensions des blocs : longueur le long du fil × profondeur × hauteur. */
function blockSizes(selection) {
  const lines = selection.slice(0, MAX_SIZES_LISTED).map((piece) => {
    const size = blockBox(piece).sizeCut;
    return h('div', {},
      selection.length > 1 ? `${piece.name} : ` : 'Bloc : ',
      h('b', {}, `${fmt(size[1])} × ${fmt(size[0])} × ${fmt(size[2])} mm`));
  });
  return h('div', { class: 'block-size' },
    ...lines,
    selection.length > MAX_SIZES_LISTED
      ? h('div', {}, `… et ${selection.length - MAX_SIZES_LISTED} autres`)
      : null,
    h('div', { class: 'hint small' }, 'longueur le long du fil × profondeur × hauteur'));
}

/**
 * Blocs à montrer dans la vue 3D (liste pour viewer.showBlocks) : ceux des pièces sélectionnées
 * (`active`, en orange) et de celles qui partagent leur bloc (en gris).
 */
export function blockPreview(selection) {
  const selectedIds = new Set(selection.map((piece) => piece.id));
  const visibleTargets = blockTargets(selection).filter((piece) => piece.visible);
  return visibleTargets.slice(0, MAX_BLOCKS_SHOWN).map((piece) => ({
    ...blockBox(piece),
    active: selectedIds.has(piece.id),
  }));
}
