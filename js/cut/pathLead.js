// Entrée du fil sur le contour de la pièce : point d'entrée et arcs tangents.
//
// Le fil n'arrive pas de face sur le contour : il le rejoint par un quart de cercle tangent, comme
// l'entrée d'une découpe laser. Il ne change donc pas brusquement de direction au point d'entrée, la
// machine n'y ralentit pas et la mousse n'y fond pas davantage (pas de petit creux). À la fin du tour,
// le fil quitte le contour par un second quart de cercle, de l'autre côté du point d'entrée.
//
//          sortie  ╮
//                   ╲ ← arc de sortie (après le tour)
//   contour ─────────● E : point d'entrée, le fil y passe sans s'arrêter
//                   ╱ ← arc d'entrée
//          entrée  ╯
//
// Le point d'entrée (piece.entry) se choisit dans Préparation ou dans Découpe :
//   - un point du modèle [x, y, z] (repère des pièces) : le fil entre au point du contour le plus proche,
//     vu dans l'axe du fil. Un même point sert donc à toutes les tranches d'un fuselage ;
//   - un point d'accroche, retrouvé sur le contour quelle que soit la pose : 'le' bord d'attaque,
//     'te' bord de fuite, 'top' dessus, 'bottom' dessous, 'front' avant, 'back' arrière ;
//   - null : automatique. Sur un profil d'aile, le bord d'attaque ; sinon le point le plus proche du côté
//     d'entrée (pièce seule) ou le point le plus haut (bloc de plusieurs pièces).
//
// Repère : x = X machine, y = hauteur ; les points peuvent porter leur position w le long du fil.
import { applyPoint } from '../geometry/matrix.js';

/** Rayon par défaut des arcs d'entrée et de sortie (mm). */
export const ARC_DEFAULT = 3;
/** Longueur d'un segment des arcs (mm). */
const ARC_STEP = 0.5;
/** Distance le long du contour pour estimer sa direction au point d'entrée (mm). */
const TANGENT_LOOK = 0.4;

/** Nombre de points distincts d'un contour (le dernier est ignoré s'il referme sur le premier). */
export function openCount(loop) {
  const n = loop.length;
  if (n > 1 && Math.hypot(loop[0].x - loop[n - 1].x, loop[0].y - loop[n - 1].y) < 1e-9) return n - 1;
  return n;
}

/**
 * Indice du point des profils A et B (en correspondance) le plus proche du point d'entrée choisi.
 * @param {number[]} matrix  repère des pièces -> machine (x, w, hauteur)
 * @param {number[]|null} point  point d'entrée (repère des pièces)
 * @returns {number} -1 sans point d'entrée
 */
export function entryIndexNear(A, B, matrix, point) {
  if (!Array.isArray(point) || point.length !== 3) return -1;
  const [x, , y] = applyPoint(matrix, point);
  let best = -1, bestDistance = Infinity;
  for (let i = 0, n = openCount(A); i < n; i++) {
    const distance = Math.hypot(A[i].x - x, A[i].y - y) + Math.hypot(B[i].x - x, B[i].y - y);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = i;
    }
  }
  return best;
}

/** Points d'accroche proposés pour l'entrée du fil : [nom, libellé]. */
export const ENTRY_SNAPS = [
  ['le', 'Bord d’attaque'], ['te', 'Bord de fuite'], ['top', 'Dessus'], ['bottom', 'Dessous'], ['front', 'Avant'], ['back', 'Arrière'],
];
const SNAP_NAMES = new Set(ENTRY_SNAPS.map(([name]) => name));

/** Le point d'entrée enregistré est-il valable (point du modèle ou point d'accroche) ? */
export function validEntry(entry) {
  if (typeof entry === 'string') return SNAP_NAMES.has(entry);
  return Array.isArray(entry) && entry.length === 3 && entry.every(Number.isFinite);
}

/** Profil moyen des deux faces (points distincts). */
function meanProfile(A, B) {
  const n = Math.min(openCount(A), B.length);
  const mean = [];
  for (let i = 0; i < n; i++) mean.push({ x: (A[i].x + B[i].x) / 2, y: (A[i].y + B[i].y) / 2 });
  return mean;
}

/** Part de la corde près du bord de fuite où l'on mesure l'épaisseur pour reconnaître un profil d'aile. */
const TE_ZONE = 0.05;
/** Épaisseur près du bord de fuite / épaisseur maxi, en dessous : bord de fuite fin (profil d'aile). */
const TE_THIN = 0.35;
/** Corde / épaisseur maxi, au-dessus : pièce allongée (profil d'aile). */
const MIN_SLENDER = 2.5;

/**
 * Bord d'attaque et bord de fuite d'un contour, et s'il ressemble à un profil d'aile (allongé, bord de
 * fuite fin). Bord de fuite : le point le plus loin du centre de la surface ; bord d'attaque : le point le
 * plus loin du bord de fuite (définition de la corde).
 * @param {Array<{x, y}>} M  contour (points distincts)
 * @returns {{le: number, te: number, airfoil: boolean}|null}
 */
function profileShape(M) {
  const n = M.length;
  if (n < 3) return null;
  let area = 0, cx = 0, cy = 0;
  for (let i = 0; i < n; i++) {
    const p = M[i], q = M[(i + 1) % n], c = p.x * q.y - q.x * p.y;
    area += c;
    cx += (p.x + q.x) * c;
    cy += (p.y + q.y) * c;
  }
  let centre;
  if (Math.abs(area) > 1e-9) centre = { x: cx / (3 * area), y: cy / (3 * area) };
  else centre = { x: M.reduce((s, p) => s + p.x, 0) / n, y: M.reduce((s, p) => s + p.y, 0) / n };
  const farthest = (from) => {
    let best = 0, bestDistance = -1;
    for (let i = 0; i < n; i++) {
      const d = Math.hypot(M[i].x - from.x, M[i].y - from.y);
      if (d > bestDistance + 1e-9) {
        bestDistance = d;
        best = i;
      }
    }
    return best;
  };
  const te = farthest(centre);
  const le = farthest(M[te]);
  const chord = Math.hypot(M[le].x - M[te].x, M[le].y - M[te].y);
  if (chord < 1e-6) return { le, te, airfoil: false };
  const u = { x: (M[le].x - M[te].x) / chord, y: (M[le].y - M[te].y) / chord };
  let tMin = Infinity, tMax = -Infinity, zMin = Infinity, zMax = -Infinity;
  for (const p of M) {
    const dx = p.x - M[te].x, dy = p.y - M[te].y;
    const s = dx * u.x + dy * u.y, t = -dx * u.y + dy * u.x;
    tMin = Math.min(tMin, t);
    tMax = Math.max(tMax, t);
    if (s <= TE_ZONE * chord) {
      zMin = Math.min(zMin, t);
      zMax = Math.max(zMax, t);
    }
  }
  const thickness = tMax - tMin;
  const airfoil = thickness > 1e-9 && chord / thickness >= MIN_SLENDER && (zMax - zMin) < TE_THIN * thickness;
  return { le, te, airfoil };
}

/** Indice de chaque point d'accroche sur le profil moyen M. */
function snapIndices(M) {
  const shape = profileShape(M);
  if (!shape) return null;
  const pick = (score) => {
    let best = 0;
    for (let i = 1; i < M.length; i++) if (score(M[i]) > score(M[best]) + 1e-9) best = i;
    return best;
  };
  return {
    airfoil: shape.airfoil,
    snaps: { le: shape.le, te: shape.te, top: pick((p) => p.y), bottom: pick((p) => -p.y), front: pick((p) => -p.x), back: pick((p) => p.x) },
  };
}

/**
 * Indice du point d'entrée sur les profils A et B (en correspondance), ou -1 : automatique sans profil
 * d'aile (à l'appelant de choisir : point le plus en avant, ou le plus haut dans un bloc).
 * @param {number[]} matrix  repère des pièces -> machine (x, w, hauteur)
 * @param {number[]|string|null} entry  piece.entry
 * @returns {{index: number, chosen: boolean}}  chosen : le point a été choisi (pas automatique)
 */
export function entryIndex(A, B, matrix, entry) {
  if (Array.isArray(entry)) return { index: entryIndexNear(A, B, matrix, entry), chosen: true };
  const found = snapIndices(meanProfile(A, B));
  if (!found) return { index: -1, chosen: false };
  if (typeof entry === 'string' && SNAP_NAMES.has(entry)) return { index: found.snaps[entry], chosen: true };
  return { index: found.airfoil ? found.snaps.le : -1, chosen: false };
}

/**
 * Ce qu'il faut pour choisir le point d'entrée sur le profil (page Découpe) : profil moyen, points
 * d'accroche, point d'entrée retenu, et de quoi ramener un point du profil dans le repère des pièces.
 * @param {number} index  indice du point d'entrée retenu sur A et B
 * @param {number[]} matrix  repère des pièces -> machine
 * @param {number} w  position le long du fil du point ramené (milieu de la pièce)
 */
export function entryInfo(A, B, index, matrix, w) {
  const mean = meanProfile(A, B);
  const found = snapIndices(mean);
  if (!found) return null;
  return { mean, index, snaps: found.snaps, airfoil: found.airfoil, matrix, w };
}

function signedArea(loop) {
  let area = 0;
  for (let i = 0, n = loop.length; i < n; i++) {
    const p = loop[i], q = loop[(i + 1) % n];
    area += p.x * q.y - q.x * p.y;
  }
  return area / 2;
}

const unit = (dx, dy) => {
  const length = Math.hypot(dx, dy);
  return length > 1e-12 ? { x: dx / length, y: dy / length } : null;
};

/**
 * Direction du contour au départ et à l'arrivée du tour, et normales vers l'extérieur de la pièce.
 * @param {Array} C  contour ordonné, refermé sur son premier point
 */
function frameAt(C) {
  const n = C.length - 1;
  if (n < 3) return null;
  const E = C[0];
  let tIn = null, tOut = null;
  for (let j = 1; j <= n && !tIn; j++) {
    if (Math.hypot(C[j].x - E.x, C[j].y - E.y) >= TANGENT_LOOK) tIn = unit(C[j].x - E.x, C[j].y - E.y);
  }
  for (let j = n - 1; j >= 0 && !tOut; j--) {
    if (Math.hypot(C[j].x - E.x, C[j].y - E.y) >= TANGENT_LOOK) tOut = unit(E.x - C[j].x, E.y - C[j].y);
  }
  if (!tIn || !tOut) return null;
  // Sens trigo : la pièce est à gauche du fil qui avance, l'extérieur à droite
  const ccw = signedArea(C) > 0;
  const outward = (t) => (ccw ? { x: t.y, y: -t.x } : { x: -t.y, y: t.x });
  return { E, tIn, nIn: outward(tIn), tOut, nOut: outward(tOut) };
}

/**
 * Arcs d'entrée et de sortie (quarts de cercle de rayon `radius`, hors de la pièce), tangents au
 * contour au point d'entrée. Ils sont calculés sur le profil moyen des deux faces, et les deux bouts du
 * fil font le même déplacement : le fil glisse sans se vriller (pas de grand écart aux chariots quand
 * les profils diffèrent, par exemple un rond d'un côté et le coin d'un carré de l'autre).
 * @param {Array} A  profil A ordonné depuis le point d'entrée, refermé sur lui
 * @param {Array} B  profil B, en correspondance avec A
 * @returns {{into: Array<[object, object]>, out: Array<[object, object]>}|null}
 *   into : du début de l'arc jusqu'au point d'entrée exclu ; out : après le point d'entrée jusqu'au bout
 *   de l'arc de sortie ; null si le rayon est nul ou le contour trop court.
 */
export function leadArcs(A, B, radius) {
  if (!(radius > 0) || A.length !== B.length) return null;
  const mean = A.map((p, i) => ({ x: (p.x + B[i].x) / 2, y: (p.y + B[i].y) / 2 }));
  const f = frameAt(mean);
  if (!f) return null;
  const count = Math.max(4, Math.ceil((radius * Math.PI) / 2 / ARC_STEP));
  const EA = A[0], EB = B[0];
  const pair = (dx, dy) => [
    { ...EA, x: EA.x + dx, y: EA.y + dy },
    { ...EB, x: EB.x + dx, y: EB.y + dy },
  ];
  const into = [], out = [];
  for (let k = 0; k < count; k++) {
    // Entrée : centre E + r n ; départ E + r (n - t), arrivée en E dans la direction t
    const phi = ((k / count) * Math.PI) / 2;
    into.push(pair(
      radius * (f.nIn.x * (1 - Math.sin(phi)) - f.tIn.x * Math.cos(phi)),
      radius * (f.nIn.y * (1 - Math.sin(phi)) - f.tIn.y * Math.cos(phi)),
    ));
  }
  for (let k = 1; k <= count; k++) {
    // Sortie : part de E dans la direction t, finit en E + r (n + t) en s'éloignant de la pièce
    const phi = ((k / count) * Math.PI) / 2;
    out.push(pair(
      radius * (f.nOut.x * (1 - Math.cos(phi)) + f.tOut.x * Math.sin(phi)),
      radius * (f.nOut.y * (1 - Math.cos(phi)) + f.tOut.y * Math.sin(phi)),
    ));
  }
  return { into, out };
}
/** Le segment pq coupe-t-il le contour (polygone fermé) ? Les contacts aux extrémités sont ignorés. */
export function crossesLoop(p, q, loop) {
  const n = openCount(loop);
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const eps = 1e-9;
  for (let i = 0; i < n; i++) {
    const a = loop[i], b = loop[(i + 1) % n];
    const d1 = cross(p, q, a), d2 = cross(p, q, b), d3 = cross(a, b, p), d4 = cross(a, b, q);
    if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) {
      return true;
    }
  }
  return false;
}

/** Même test sur les deux faces : [pa, pb] -> [qa, qb] coupe-t-il l'un des deux profils ? */
export function crossesPair(from, to, A, B) {
  return crossesLoop(from[0], to[0], A) || crossesLoop(from[1], to[1], B);
}
