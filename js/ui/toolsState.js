// État de la page « Outils » : l'outil ouvert et les valeurs saisies dans chaque formulaire.
// Il est mémorisé dans le navigateur pour retrouver ses réglages d'une session à l'autre.
import { BLOCK_DEFAULTS } from '../tools/toolPaths.js';

const STORAGE_KEY = 'fm.tools';

/** Valeurs de départ, utilisées au premier lancement et pour compléter un état enregistré plus ancien. */
function defaultState() {
  return {
    tool: 'dress',
    materialId: null,
    // Bloc brut posé sur la table (mm) : x = profondeur, w = longueur le long du fil, y = hauteur.
    raw: { ...BLOCK_DEFAULTS },
    dress: { mode: 'target', target: { x: 280, y: 100 }, align: 'center', ops: [{ type: 'h', y: 100 }] },
    test: { speeds: '150, 200, 250, 300, 350', depth: 30, notch: 10, heat: null, measures: {} },
    // Fil : d = diamètre (mm), L = longueur chauffée (mm), I = courant visé (A), U = tension de l'alim. (V).
    heat: { wire: 'nicr', d: 0.5, L: null, I: null, U: 24 },
    kerf: { nominal: 100, measured: 100, kind: 'out', used: null },
  };
}

/** Lit l'état enregistré, complété par les valeurs de départ (ou ces seules valeurs s'il est illisible). */
export function loadToolsState() {
  const defaults = defaultState();
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return {
      ...defaults,
      ...saved,
      raw: { ...defaults.raw, ...saved.raw },
      dress: {
        ...defaults.dress,
        ...saved.dress,
        target: { ...defaults.dress.target, ...(saved.dress || {}).target },
      },
      test: { ...defaults.test, ...saved.test },
      heat: { ...defaults.heat, ...saved.heat },
      kerf: { ...defaults.kerf, ...saved.kerf },
    };
  } catch {
    return defaults;
  }
}

/** Enregistre l'état dans le navigateur. */
export function saveToolsState(state) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}
