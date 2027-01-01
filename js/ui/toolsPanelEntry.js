// Outil « Point d'entrée du fil » du panneau de préparation.
//
// Le point est gardé sur chaque pièce (piece.entry, cut/pathLead.js) : un point cliqué ([x, y, z], repère
// des pièces) suit ses déplacements, rotations et miroirs, et les morceaux d'une découpe en héritent. Sur
// la machine, le fil entre au point du contour le plus proche, vu dans l'axe du fil : un seul clic sert
// donc à toutes les tranches d'un fuselage. Ou un point d'accroche (bord d'attaque, dessus…), retrouvé
// sur le contour. Sans choix : le bord d'attaque d'un profil d'aile, sinon le point le plus en avant.
// Le même choix se fait sur le profil dans la page Découpe (entryPicker.js).
import { h, icon, toast } from './dom.js';
import { store } from '../core/store.js';
import * as ops from '../core/operations.js';
import { round } from '../core/format.js';
import { ENTRY_SNAPS } from '../cut/pathLead.js';

/** Repère de la sélection : orange ; des autres pièces : gris. */
const SELECTED_COLOR = '#f26b0f';
const OTHER_COLOR = '#8a94a6';

/** Choix en cours dans la vue 3D : { viewer, stop } tant que l'utilisateur doit cliquer. */
let picking = null;

/** Arrête le choix d'un point (clic normal dans la vue 3D). */
export function stopEntryPick() {
  if (!picking) return;
  picking.stop();
  picking = null;
}

/**
 * Contenu de l'outil pour la sélection.
 * @param {object[]} selection  pièces sélectionnées
 * @param {{viewer, rebuild}} panel
 */
export function entryBody(selection, panel) {
  const chosen = selection.filter((piece) => piece.entry);
  const snapsUsed = new Set(chosen.filter((piece) => typeof piece.entry === 'string').map((piece) => piece.entry));
  const snapName = (name) => (ENTRY_SNAPS.find(([n]) => n === name) || [, name])[1].toLowerCase();
  let status;
  if (!chosen.length) {
    status = 'Automatique : le bord d’attaque sur un profil d’aile, sinon le point le plus en avant de la pièce posée sur la machine (le plus haut dans un bloc).';
  } else if (chosen.length === selection.length && snapsUsed.size === 1 && chosen.every((piece) => typeof piece.entry === 'string')) {
    status = `Point d’accroche : ${snapName([...snapsUsed][0])}${selection.length > 1 ? `, sur les ${selection.length} pièces` : ''}.`;
  } else if (chosen.length === selection.length) {
    status = `Point choisi${selection.length > 1 ? ` sur les ${selection.length} pièces` : ''} (repère orange dans la vue 3D pour un point cliqué).`;
  } else {
    status = `Point choisi sur ${chosen.length} des ${selection.length} pièces, automatique sur les autres.`;
  }
  const ids = new Set(selection.map((piece) => piece.id));
  const snapChips = h('div', { class: 'entry-chips' }, ...ENTRY_SNAPS.map(([name, label]) => h('button', {
    class: 'btn ghost small' + (chosen.length === selection.length && selection.every((piece) => piece.entry === name) ? ' on' : ''),
    title: `Le fil entre par le point « ${label.toLowerCase()} » du contour, retrouvé sur la machine quelle que soit la pose`,
    onclick: () => {
      stopEntryPick();
      setEntry(ids, name, `Point d’entrée : ${label.toLowerCase()}`);
    },
  }, label)));

  const pick = h('button', { class: 'btn block' + (picking ? ' active' : ' primary') },
    icon('target'), picking ? 'Clique sur la pièce… (Échap pour annuler)' : 'Choisir le point sur la pièce');
  pick.title = 'Clique ensuite à l’endroit voulu sur la pièce, dans la vue 3D';
  pick.addEventListener('click', () => {
    if (picking) stopEntryPick();
    else startPick(selection, panel);
    panel.rebuild();
  });

  const reset = chosen.length
    ? h('button', { class: 'btn block' }, icon('undo'), 'Revenir à l’entrée automatique')
    : null;
  if (reset) {
    reset.addEventListener('click', () => {
      stopEntryPick();
      setEntry(new Set(chosen.map((piece) => piece.id)), null, 'Point d’entrée automatique');
    });
  }

  return [
    h('p', { class: 'hint' }, status),
    h('div', { class: 'field' }, h('span', {}, 'Point d’accroche'), snapChips),
    pick,
    reset,
    h('p', { class: 'hint small' },
      'Le fil rejoint ce point par un petit arc tangent au contour, et repart de la même façon à la fin du tour : il ne s’arrête pas sur la pièce et n’y laisse pas de creux (rayon de l’arc et choix sur le profil : page Découpe).'),
    selection.length > 1
      ? h('p', { class: 'hint small' },
        'Pour des tranches (fuselage coupé en tronçons), sélectionne-les toutes et clique une fois : chacune entre au point de son contour le plus proche, vu dans l’axe du fil.')
      : null,
  ];
}

/** Attend un clic sur une pièce de la vue 3D. */
function startPick(selection, panel) {
  stopEntryPick();
  const viewer = panel.viewer;
  const ids = new Set(selection.map((piece) => piece.id));
  const onKey = (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    stopEntryPick();
    panel.rebuild();
  };
  viewer.setPointPicker((hit) => {
    if (!hit || hit.id == null) {
      toast('Clique sur une pièce pour y placer le point d’entrée.', 'warn');
      return;
    }
    stopEntryPick();
    // Le point va à toute la sélection si la pièce cliquée en fait partie, sinon à cette pièce seule
    const targets = ids.has(hit.id) ? ids : new Set([hit.id]);
    setEntry(targets, hit.point.map((v) => round(v, 3)), 'Point d’entrée');
    toast(targets.size > 1 ? `Point d’entrée placé sur les ${targets.size} pièces.` : 'Point d’entrée placé.');
  });
  window.addEventListener('keydown', onKey, true);
  picking = {
    stop: () => {
      viewer.setPointPicker(null);
      window.removeEventListener('keydown', onKey, true);
    },
  };
}

/** Met le point d'entrée (ou null : automatique) sur les pièces `ids` (une opération annulable). */
function setEntry(ids, point, label) {
  store.commit(label, () => {
    store.pieces = store.pieces.map((piece) => (ids.has(piece.id) ? { ...piece, entry: Array.isArray(point) ? [...point] : point || null } : piece));
  });
}

/** Repères des points d'entrée des pièces visibles, pour la vue 3D. */
export function entryMarkers() {
  const selected = store.selection;
  // Seuls les points du modèle ont un repère ; un point d'accroche dépend de la pose sur la machine
  const shown = store.pieces.filter((piece) => piece.visible && Array.isArray(piece.entry));
  if (!shown.length) return [];
  // Taille à l'échelle de la scène : le repère reste visible quel que soit le cadrage
  const size = Math.max(...ops.selectionBounds(store.pieces.filter((piece) => piece.visible)).size);
  const r = Math.max(1.5, Math.min(12, size * 0.012));
  return shown.map((piece) => ({ p: piece.entry, r, color: selected.has(piece.id) ? SELECTED_COLOR : OTHER_COLOR }));
}
