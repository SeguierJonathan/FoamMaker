// Trajectoire du fil pour une pièce placée sur la machine : point d'entrée du calcul.
//
// Quatre modes :
//  - « profils » : la pièce est une surface réglée le long du fil (aile, empennage…) ;
//    chaque extrémité du fil suit le profil de son côté (4 axes : profils différents possibles).
//  - « delta » : aile très effilée ; le fil reste parallèle au bord d'attaque et les deux chariots vont
//    presque à la même vitesse (pathDelta.js).
//  - « silhouette » : le fil suit le contour de la pièce vue dans l'axe du fil (fuselage…) ;
//    les deux extrémités font le même mouvement.
//  - « tournage » : le bloc est tenu par la broche rotative d'une machine 5 axes.
//
// Le calcul lui-même est dans pathWire.js (coupe sur la table) et pathRotary.js (tournage) ;
// la forme du résultat est décrite dans pathResult.js.
import { perfActive, perfNote, perfAdd } from '../core/perfLog.js';
import { materials } from './materials.js';
import { buildWirePath } from './pathWire.js';
import { buildRotaryPath } from './pathRotary.js';
import { ARC_DEFAULT } from './pathLead.js';

export { formatDuration } from '../core/format.js';
export { rotaryLocal } from './pathRotary.js';
export { kerfBySpeed } from './pathProfiles.js';

/**
 * Réglages de trajectoire d'une pièce (cut.path).
 *  mode  : 'auto' | 'profiles' | 'delta' | 'silhouette' (« delta » n'est jamais choisi tout seul)
 *  lead  : distance d'entrée, hors du bloc (mm)
 *  entry : 'front' | 'back', côté du bloc par où le fil entre
 *  arc   : rayon des arcs d'entrée et de sortie tangents au contour (mm), 0 : entrée directe (voir pathLead.js)
 *  split : fendre le bloc au point opposé à l'entrée (bord de fuite si entrée par l'avant) : le fil sort
 *          par la face opposée du bloc puis revient par sa saignée ; les dépouilles du dessus et du
 *          dessous sont séparées.
 */
export const PATH_DEFAULTS = { mode: 'auto', lead: 10, entry: 'front', split: false, arc: ARC_DEFAULT };

export function pathSettings(cut) {
  return { ...PATH_DEFAULTS, ...((cut && cut.path) || {}) };
}

/** Résultats déjà calculés : objet stable de la pièce -> { key, result }. */
const cache = new WeakMap();

/** Tout ce dont dépend le résultat : si rien n'a changé, le calcul précédent est réutilisé. */
function cacheKey(job, machine, material) {
  return JSON.stringify([
    job.cut, job.block, job.shift, job.spars, job.sync, job.entry, material,
    machine.id, machine.updatedAt, machine.span, machine.travel, machine.feed, machine.type, machine.table,
    machine.spindle,
  ]);
}

/**
 * Calcule la trajectoire d'une pièce placée.
 * @param {object} job  résultat de layoutJob
 * @param {object} machine
 * @param {object} owner  objet stable qui sert de clé au cache (le maillage d'origine de la pièce)
 * @returns {import('./pathResult.js').WirePath}
 */
export function computePath(job, machine, owner = job.mesh) {
  const material = materials.resolve(job.cut.materialId);
  const key = cacheKey(job, machine, material);
  const hit = cache.get(owner);
  if (hit && hit.key === key) return hit.result;

  // Journal de rapidité : durée de chaque étape du calcul, par pièce
  const steps = perfActive() ? {} : null;
  const start = performance.now();
  const result = job.rotary
    ? buildRotaryPath(job, machine, material)
    : buildWirePath(job, machine, material, pathSettings(job.cut), stepTimer(steps));
  if (steps) logTimings(steps, performance.now() - start, result, owner, job);

  cache.set(owner, { key, result });
  return result;
}

/**
 * Fabrique la fonction `timed(nom, fn)` : exécute fn et ajoute sa durée à l'étape `nom`.
 * Sans journal de rapidité (steps nul), elle se contente d'exécuter fn.
 */
function stepTimer(steps) {
  if (!steps) return (name, fn) => fn();
  return (name, fn) => {
    const start = performance.now();
    try {
      return fn();
    } finally {
      steps[name] = (steps[name] || 0) + performance.now() - start;
    }
  };
}

function logTimings(steps, total, result, owner, job) {
  const mesh = owner && owner.indices ? owner : job.mesh;
  const triangles = mesh.indices.length / 3;
  const slowest = Object.entries(steps)
    .filter(([, ms]) => ms >= 1)
    .sort((a, b) => b[1] - a[1])
    .map(([name, ms]) => `${name} ${Math.round(ms)} ms`)
    .join(', ');
  const points = result.profiles && result.profiles.A ? result.profiles.A.length : 0;
  perfNote(`trajectoire d'une pièce : ${Math.round(total)} ms, ${Math.round(triangles)} triangles, mode ${result.mode || '?'}, ${points} points — ${slowest || 'rien de notable'}`);
  perfAdd('calcul des trajectoires', total);
}

/**
 * Position à l'instant t (interpolation entre deux images).
 * @returns {{L, R, a, b, index:number, u?:number, cut:boolean, r:number}|null}
 *   index : image précédente ; u : avancement entre cette image et la suivante ; r : angle de la broche
 */
export function poseAt(path, t) {
  const frames = path.frames;
  if (!frames.length) return null;
  const lastIndex = frames.length - 1;
  if (t <= 0) return { ...frames[0], r: frames[0].r || 0, index: 0 };
  if (t >= frames[lastIndex].t) return { ...frames[lastIndex], r: frames[lastIndex].r || 0, index: lastIndex };

  // Recherche par dichotomie des deux images qui encadrent t
  let lo = 0, hi = lastIndex;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const from = frames[lo], to = frames[hi];
  const u = to.t > from.t ? (t - from.t) / (to.t - from.t) : 1;
  const lerp = (p, q) => ({ x: p.x + (q.x - p.x) * u, y: p.y + (q.y - p.y) * u });
  return {
    L: lerp(from.L, to.L),
    R: lerp(from.R, to.R),
    a: lerp(from.a, to.a),
    b: lerp(from.b, to.b),
    index: lo,
    u,
    cut: to.cut,
    r: (from.r || 0) + ((to.r || 0) - (from.r || 0)) * u,
  };
}
