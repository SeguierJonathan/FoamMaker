// État et petits outils partagés par les outils du panneau de préparation (toolsPanel*.js).
//
// Chaque outil reçoit le panneau sous la forme d'un objet `panel` :
//   { viewer, updatePreview(), rebuild() }
//   - viewer        : la vue 3D ;
//   - updatePreview : redessine l'aperçu de l'outil ouvert (plans de coupe, blocs, clés) ;
//   - rebuild       : reconstruit tout le panneau (quand un réglage change les champs affichés).
import { toast, busy } from './dom.js';
import { store, makeGroup } from '../core/store.js';

/** Indice de chaque axe dans un point [x, y, z]. */
export const AXIS_INDEX = { x: 0, y: 1, z: 2 };

/** Choix d'un axe dans un sélecteur à boutons. */
export const AXIS_CHOICES = [['x', 'X'], ['y', 'Y'], ['z', 'Z']];

const NAMES_OF_AXES = ['x', 'y', 'z'];

/** Durée d'affichage des messages d'erreur ou d'avertissement importants (ms). */
const LONG_TOAST_MS = 7000;

/** Longueur maximale d'un tronçon proposée par défaut (mm). */
const DEFAULT_MAX_LENGTH = 1000;

/**
 * Réglages des outils, conservés d'une sélection à l'autre (le panneau est reconstruit à chaque
 * modification, les réglages ne peuvent donc pas vivre dans les champs).
 */
export const params = {
  // identifiant de l'outil déplié : 'cut', 'divide', 'spar', 'block', 'arrange', 'organize' ou null.
  // Au départ, aucun : l'utilisateur ouvre l'outil qu'il veut (un plan de coupe affiché d'office surprend).
  open: null,
  // Clé d'aile : axe du tube, position (pu, pv) sur les deux autres axes, étendue (mode, from, to),
  // calage sur la corde (pct, vert, end = extrémité de référence). `key` : sélection pour laquelle
  // ces réglages ont été faits.
  // Forme : rond (d), carré (w), rectangle (w le long de la corde, h dans l'épaisseur,
  // tilt = inclinaison autour du tube).
  spar: {
    key: '',
    axis: null,
    shape: 'round',
    d: 8.2,
    w: 10.2,
    h: 4.2,
    tilt: 0,
    pu: null,
    pv: null,
    mode: 'through',
    from: null,
    to: null,
    pct: 30,
    vert: 50,
    end: 'min',
  },
  // Coupe par un plan : axe de la normale, position le long de cet axe, inclinaisons (degrés)
  cut: { axis: 'x', pos: null, tiltA: 0, tiltB: 0 },
  // Division en tronçons : par longueur maximale ('max') ou par nombre ('count')
  divide: {
    axis: 'x',
    mode: 'max',
    count: 2,
    maxLen: parseFloat(localStorage.getItem('fm.maxLen')) || DEFAULT_MAX_LENGTH,
  },
};

/** « s » du pluriel : pluralS(1) -> '', pluralS(3) -> 's'. */
export const pluralS = (count) => (count > 1 ? 's' : '');

/** Nom ('x', 'y' ou 'z') de l'axe le long duquel la boîte englobante est la plus grande. */
export function longestAxis(bounds) {
  return NAMES_OF_AXES[bounds.size.indexOf(Math.max(...bounds.size))];
}

/**
 * Lance une opération longue sous le voile d'attente ; une erreur est affichée à l'utilisateur
 * (« <label> impossible : … ») au lieu de remonter.
 */
export async function runTask(label, task) {
  try {
    await busy(label + '…', task);
  } catch (error) {
    console.error(error);
    toast(`${label} impossible : ${error.message}`, 'error', LONG_TOAST_MS);
  }
}

/** Message de fin d'une coupe ; avertit si des faces de coupe n'ont pas pu être refermées. */
export function reportCut(capped, message) {
  if (capped) {
    toast(message);
    return;
  }
  toast(
    message + ' Attention : certaines faces de coupe n\'ont pas pu être fermées (volume d\'origine non étanche).',
    'warn',
    LONG_TOAST_MS,
  );
}

/**
 * Coupe / division : les tronçons d'une pièce sans groupe sont rangés dans un nouveau groupe
 * « nom (tronçons) » (pour leur donner un bloc commun, les retrouver…). Les pièces sources reçoivent
 * un groupe provisoire ; keep(créées) retourne les groupes à créer (ceux qui ont au moins 2 tronçons)
 * et sort de leur groupe provisoire les pièces restées seules.
 */
export function pendingGroups(selection) {
  const freshGroups = [];
  const pieces = selection.map((piece) => {
    if (piece.groupId !== null) return piece;
    const group = makeGroup({ name: `${piece.name} (tronçons)` }, [...store.groups, ...freshGroups]);
    freshGroups.push(group);
    return { ...piece, groupId: group.id };
  });
  const keep = (created) => {
    const usedGroups = freshGroups.filter(
      (group) => created.filter((piece) => piece.groupId === group.id).length > 1,
    );
    for (const piece of created) {
      const isFresh = freshGroups.some((group) => group.id === piece.groupId);
      const isUsed = usedGroups.some((group) => group.id === piece.groupId);
      if (isFresh && !isUsed) piece.groupId = null;
    }
    return usedGroups;
  };
  return { pieces, keep };
}
