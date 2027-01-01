// Contour suivi par le fil autour de la pièce : point d'entrée et sens de parcours, fentes des clés
// d'aile, fente du bloc. Deuxième moitié du calcul de trajectoire (voir pathWire.js).
//
// Les profils A et B sont en correspondance : le fil passe en A[i] et B[i] au même moment.
import { loopDistance } from '../geometry/section.js';
import { syncProfiles, verticalHit } from '../geometry/sync.js';
import { frNumber } from '../core/format.js';
import { holeRing, rectRing, ringSegments } from './spars.js';

/**
 * Indice du point le plus éloigné dans le sens `direction` (+1 : le plus en arrière, -1 : le plus en
 * avant), d'après la position moyenne des deux profils. Le dernier point, qui referme le contour, est ignoré.
 */
function farthestIndex(A, B, direction, first) {
  const score = (i) => direction * (A[i].x + B[i].x);
  let best = first;
  for (let i = first + 1; i < A.length - 1; i++) if (score(i) > score(best) + 1e-9) best = i;
  return best;
}

/**
 * Ordre de parcours du contour : on entre par le point le plus en avant (ou en arrière), et on part
 * toujours par le dessus. Si le dessous était coupé en premier, la pièce s'affaisserait sur le fil et le
 * haut serait coupé de travers.
 * @param {number} entrySign  +1 : entrée par l'avant, -1 : par l'arrière
 * @param {number} [chosen]  indice du point d'entrée choisi (Préparation), -1 : automatique
 * @returns {number[]} indices des points dans l'ordre, le premier répété à la fin pour refermer
 */
export function travelOrder(A, B, entrySign, chosen = -1) {
  const n = A.length;
  const score = (i) => entrySign * (A[i].x + B[i].x);
  let entry = 0;
  if (chosen >= 0 && chosen < n) entry = chosen;
  else for (let i = 1; i < n; i++) if (score(i) < score(entry) - 1e-9) entry = i;

  // Hauteur moyenne des premiers points rencontrés dans chaque sens
  const look = Math.max(2, Math.round(n * 0.05));
  const heightAhead = (step) => {
    let sum = 0;
    for (let k = 1; k <= look; k++) {
      const i = (entry + step * k + n * k) % n;
      sum += A[i].y + B[i].y;
    }
    return sum;
  };
  const step = heightAhead(1) >= heightAhead(-1) ? 1 : -1;

  const order = [];
  for (let k = 0; k <= n; k++) order.push((entry + step * k + n * (k + 1)) % n);
  return order;
}

/**
 * Fentes des clés d'aile : pour chaque trou, le point du contour à l'aplomb du tube sur chaque profil.
 * Les fentes sont triées dans l'ordre du parcours ; celles qui se croisent d'un profil à l'autre sont
 * écartées (avec un message).
 * @returns {Array<{hole, side:'up'|'down', a:number, b:number, pa, pb}>}
 *   a, b : position (indice fractionnaire) sur chaque profil ; pa, pb : les points eux-mêmes
 */
export function findSlots(holes, A, B, checks) {
  const slots = [];
  for (const hole of holes) {
    const side = hole.dir === 'top' ? 'up' : 'down';
    const hitA = verticalHit(A, hole.A.x, side), hitB = verticalHit(B, hole.B.x, side);
    const beyond = (hit, center) => hit && (side === 'up' ? hit.p.y > center.y : hit.p.y < center.y);
    if (!beyond(hitA, hole.A) || !beyond(hitB, hole.B)) {
      const where = side === 'up' ? 'l’extrados au-dessus' : 'l’intrados au-dessous';
      checks.push({ level: 'error', text: `Clé d’aile ${hole.n} : impossible de trouver ${where} du tube.` });
      continue;
    }
    slots.push({ hole, side, a: hitA.u, b: hitB.u, pa: hitA.p, pb: hitB.p });
  }
  slots.sort((s1, s2) => s1.a - s2.a);
  for (let k = 1; k < slots.length; k++) {
    if (slots[k].b <= slots[k - 1].b + 1e-6) {
      checks.push({
        level: 'error',
        text: `Clés d’aile ${slots[k - 1].hole.n} et ${slots[k].hole.n} : leurs fentes ne sont pas dans le même ordre sur les deux profils. Passe l’une par l’intrados et l’autre par l’extrados.`,
      });
      slots.splice(k, 1);
      k--;
    }
  }
  return slots;
}

/**
 * Fait arriver les deux bouts du fil à l'aplomb de chaque tube au même moment.
 * L'aplomb du tube n'est pas au même endroit sur les deux profils (tube droit, aile effilée ou en
 * flèche) : chaque fente devient un point de synchronisation des deux profils.
 * @returns {{A, B, slotAt: number[]}}  profils resynchronisés et indice du point de chaque fente
 */
export function syncSlots(A, B, slots, { entrySign, measureDeviation, timed, checks }) {
  const before = A.map((p, i) => ({ x: (p.x + B[i].x) / 2, y: (p.y + B[i].y) / 2 }));
  // Le point opposé à l'entrée (bord de fuite si on entre par l'avant) reste en correspondance : le
  // décalage reste sur la face (intrados ou extrados) de la fente, là où le profil est peu courbé.
  const opposite = farthestIndex(A, B, entrySign, 1);
  const anchors = slots.map((slot) => ({ a: slot.a, b: slot.b, slot }));
  const clash = anchors.some((x) =>
    (x.a - opposite) * (x.b - opposite) <= 0 || Math.abs(x.a - opposite) < 0.5 || Math.abs(x.b - opposite) < 0.5);
  if (!clash) anchors.push({ a: opposite, b: opposite });
  anchors.sort((x, y) => x.a - y.a);

  const synced = timed('synchronisation des clés', () =>
    syncProfiles(A, B, anchors.map((x) => ({ a: x.a, b: x.b })), { byLength: true }));
  // Les ancres des fentes sont placées exactement à l'aplomb des tubes
  const indexOfSlot = new Map();
  anchors.forEach((x, j) => {
    if (x.slot) indexOfSlot.set(x.slot, synced.at[j]);
  });
  const slotAt = slots.map((slot) => indexOfSlot.get(slot));
  slotAt.forEach((index, j) => {
    synced.A[index] = slots[j].pa;
    synced.B[index] = slots[j].pb;
  });

  if (measureDeviation) {
    // Écart de la surface au milieu de l'envergure dû à la synchronisation
    const distanceBefore = loopDistance(before);
    let dev = 0;
    for (let i = 0; i < synced.A.length; i++) {
      const mid = { x: (synced.A[i].x + synced.B[i].x) / 2, y: (synced.A[i].y + synced.B[i].y) / 2 };
      dev = Math.max(dev, distanceBefore(mid));
    }
    checks.push(dev > 0.5
      ? { level: 'warn', text: `Clés d’aile : la synchronisation des fentes écarte la surface de ${frNumber(dev, 2)} mm au milieu de l’envergure (tubes très décalés d’un bout à l’autre).` }
      : { level: 'ok', text: `Clés d’aile : fentes synchronisées sur les deux profils (écart de surface ${frNumber(dev, 2)} mm au plus).` });
  }
  return { A: synced.A, B: synced.B, slotAt };
}

/** Point du contour où fendre le bloc : le plus éloigné de l'entrée (bord de fuite si on entre par l'avant). */
export function splitIndex(A, B, entrySign) {
  return farthestIndex(A, B, entrySign, 0);
}

/**
 * Suite des points coupés : le contour, avec à chaque fente l'aller, le tour du trou et le retour, et
 * au point `splitAt` l'aller-retour jusqu'à la face opposée du bloc.
 * @param {object} o
 * @param {Array} o.slots  fentes (findSlots)
 * @param {number[]} o.slotAt  indice du point de chaque fente (syncSlots)
 * @param {number} o.splitAt  indice du point où fendre le bloc, -1 si le bloc n'est pas fendu
 * @param {number} o.exitX  position X hors du bloc où le fil ressort pour le fendre
 * @returns {{points: Array<[object, object]>, kinds: string[], holes: object[]}}
 *   kinds : rôle de chaque point ('contour', 'slot' ou 'split', voir pathResult.js) ;
 *   holes : les trous avec `done`, indice du point où chacun est terminé
 */
export function contourPoints(A, B, { slots, slotAt, splitAt, exitX }) {
  const points = [], kinds = [];
  const holes = [];
  const add = (a, b, kind) => {
    points.push([a, b]);
    kinds.push(kind);
  };
  for (let i = 0; i < A.length; i++) {
    add(A[i], B[i], 'contour');
    const j = slotAt.indexOf(i);
    if (j >= 0) {
      const { hole, side } = slots[j];
      const [ringA, ringB] = holeRings(hole);
      for (let k = 0; k < ringA.length; k++) add(ringA[k], ringB[k], 'slot'); // fente puis tour du trou
      holes.push({ ...hole, side, done: points.length - 1 });
      add(A[i], B[i], 'contour'); // retour par la fente
    }
    if (i === splitAt) {
      add({ x: exitX, y: A[i].y, w: A[i].w }, { x: exitX, y: B[i].y, w: B[i].w }, 'split');
      add(A[i], B[i], 'contour');
    }
  }
  return { points, kinds, holes };
}

/** Fente et tour du trou sur chaque face, depuis le point du contour à l'aplomb du tube. */
function holeRings(hole) {
  if (hole.shape.kind === 'rect') {
    return [rectRing(hole.A, hole.shape, hole.inset, hole.dir), rectRing(hole.B, hole.shape, hole.inset, hole.dir)];
  }
  const segments = ringSegments(hole.rho);
  return [holeRing(hole.A, hole.rho, hole.dir, segments), holeRing(hole.B, hole.rho, hole.dir, segments)];
}
