// Mode « Delta » : ailes très effilées ou à forte flèche, coupées avec les deux chariots à la même vitesse.
//
// En mode « profils », chaque bout du fil suit sa nervure : au saumon, il fait beaucoup moins de chemin qu'à
// l'emplanture, va donc bien moins vite et fond trop de mousse. Ici, le fil reste parallèle au bord
// d'attaque pendant toute la coupe. Une fois le saumon dépassé, il continue dans la mousse perdue, derrière
// le bord de fuite : les deux bouts parcourent la même corde, presque à la même vitesse.
//
// Le fil passe exactement par les deux nervures des bouts et par le bord de fuite. Entre les deux, la
// surface s'écarte un peu de celle de l'aile (elle n'est plus coupée le long de ses génératrices).
//
// Méthode de Christophe Lauverjat (utilitaire « Delta »), reprise par PapyKilowatt (feuille « Delta6.6 »).
import { leadingEdgeMax } from './spars.js';

/** Nombre de points sur l'extrados, et autant sur l'intrados. */
const CHAIN_POINTS = 240;
/** Le fil dépasse le coin le plus éloigné du bord de fuite de cette distance (mm). */
const OVERRUN = 2;
/** Portion de fil (part de la longueur du bord d'attaque) en dessous de laquelle sa pente n'est plus fiable. */
const SHORTEST = 0.05;
/** Positions le long de l'envergure où l'écart à l'aile est mesuré. */
const DEVIATION_CHECKS = [0.2, 0.35, 0.5, 0.65, 0.8];

const lerp = (a, b, u) => a + (b - a) * u;

/**
 * Hauteurs d'une nervure selon la position sur la corde (0 : bord d'attaque, 1 : bord de fuite).
 * @param {Array<{x:number, y:number}>} loop  contour de la nervure
 * @param {boolean} leadingAtMax  vrai si le bord d'attaque est du côté des x croissants
 * @returns {{le:number, te:number, chord:number, at:(f:number) => [number, number]}}
 *   le, te : x des deux bords ; at : hauteurs [extrados, intrados]
 */
function ribHeights(loop, leadingAtMax) {
  const n = loop.length;
  const forward = (p) => (leadingAtMax ? -p.x : p.x); // croît du bord d'attaque vers le bord de fuite
  let first = 0;
  loop.forEach((p, i) => {
    if (forward(p) < forward(loop[first])) first = i;
  });
  const start = forward(loop[first]);
  const chord = Math.max(...loop.map(forward)) - start;

  // Du bord d'attaque au bord de fuite dans chaque sens ; un bord de fuite épais s'arrête à son premier coin
  const chain = (step) => {
    const points = [];
    for (let k = 0; k < n; k++) {
      const p = loop[(first + step * k + n) % n];
      const f = (forward(p) - start) / chord;
      if (!points.length || f > points[points.length - 1].f) points.push({ f, y: p.y });
      if (f > 1 - 1e-6) break;
    }
    return points;
  };
  const heightOn = (points) => (f) => {
    let lo = 0, hi = points.length - 1;
    if (f >= points[hi].f) return points[hi].y;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (points[mid].f <= f) lo = mid;
      else hi = mid;
    }
    const p = points[lo], q = points[hi];
    return lerp(p.y, q.y, Math.max(0, (f - p.f) / (q.f - p.f)));
  };
  let upper = heightOn(chain(1)), lower = heightOn(chain(-1));
  if (upper(0.3) < lower(0.3)) [upper, lower] = [lower, upper];
  const le = loop[first].x;
  return { le, te: leadingAtMax ? le - chord : le + chord, chord, at: (f) => [upper(f), lower(f)] };
}

/**
 * Profils projetés sur les deux faces du bloc, en correspondance point à point.
 * @param {{A, B}} ribs  nervures des deux bouts (readEndProfiles)
 * @param {object} o
 * @param {(p:{x:number, y:number}, face:'A'|'B') => {x:number, w:number, y:number}} o.toPlace  point d'une nervure
 *        dans le repère de la machine
 * @param {number} o.wA  position le long du fil de la face A de la pièce posée
 * @param {number} o.wB  idem, face B
 * @returns {{A, B, leading:number, upperCap:number, upperStep:1|-1, capDirection:1|-1, deviation:number}|null}
 *   A, B : contours dans le sens trigo ; leading : indice du bord d'attaque ; upperCap : dernier point de
 *   l'extrados ; upperStep : sens des indices qui va du bord d'attaque vers l'extrados ; capDirection : sens
 *   (en x) du bord d'attaque vers le bord de fuite ; deviation : écart maxi (mm) à l'aile entre les deux
 *   bouts. null si le fil ne peut pas suivre le bord d'attaque.
 */
export function deltaProfiles(ribs, { toPlace, wA, wB }) {
  const leadingAtMax = leadingEdgeMax(ribs.A);
  const ribA = ribHeights(ribs.A, leadingAtMax), ribB = ribHeights(ribs.B, leadingAtMax);
  if (!(ribA.chord > 0 && ribB.chord > 0)) return null;

  const toPlan = (x, face) => toPlace({ x, y: 0 }, face);
  const lift = toPlan(ribA.le, 'A').y; // l'aile ne tourne qu'à plat : toutes les hauteurs montent d'autant

  // Repère vu de dessus : u le long du bord d'attaque, d la distance au bord d'attaque vers l'arrière
  const leA = toPlan(ribA.le, 'A'), leB = toPlan(ribB.le, 'B');
  const length = Math.hypot(leB.x - leA.x, leB.w - leA.w);
  const ux = (leB.x - leA.x) / length, uw = (leB.w - leA.w) / length;
  if (!(Math.abs(uw) > 0.05)) return null; // bord d'attaque presque perpendiculaire au fil
  const teA = toPlan(ribA.te, 'A'), teB = toPlan(ribB.te, 'B');
  const side = Math.sign((teA.x - leA.x) * uw - (teA.w - leA.w) * ux) || 1;
  const nx = uw * side, nw = -ux * side;
  const along = (p) => (p.x - leA.x) * ux + (p.w - leA.w) * uw;
  const behind = (p) => (p.x - leA.x) * nx + (p.w - leA.w) * nw;
  const A = { rib: ribA, u0: 0, u1: along(teA), depth: behind(teA) };
  const B = { rib: ribB, u0: length, u1: along(teB), depth: behind(teB) };
  if (!(A.depth > 0 && B.depth > 0)) return null;
  const deepest = Math.max(A.depth, B.depth);
  const trailing = { A: ribA.at(1), B: ribB.at(1) };

  /** Où le fil, à la distance d du bord d'attaque, croise le bord de l'aile de ce côté : nervure ou bord de fuite. */
  const crossing = (end, d) => {
    if (d <= end.depth) {
      const f = d / end.depth;
      return { u: lerp(end.u0, end.u1, f), y: end.rib.at(f) };
    }
    const g = (d - A.depth) / (B.depth - A.depth);
    return { u: lerp(A.u1, B.u1, g), y: [0, 1].map((k) => lerp(trailing.A[k], trailing.B[k], g)) };
  };
  const slopes = (d) => {
    const p = crossing(A, d), q = crossing(B, d);
    return { width: q.u - p.u, slope: [0, 1].map((k) => (q.y[k] - p.y[k]) / (q.u - p.u)) };
  };
  // Vers le coin le plus éloigné, la portion de fil dans l'aile se réduit à un point : on garde la pente
  // calculée là où elle est encore assez longue
  const shortest = SHORTEST * length;
  let reliable = deepest;
  if (slopes(deepest).width < shortest || A.depth !== B.depth) {
    let lo = Math.min(A.depth, B.depth), hi = deepest;
    if (slopes(lo).width < shortest) return null;
    for (let k = 0; k < 40; k++) {
      const mid = (lo + hi) / 2;
      if (slopes(mid).width >= shortest) lo = mid;
      else hi = mid;
    }
    reliable = lo;
  }
  const anchor = A.depth >= B.depth ? A : B;
  /** Droite du fil à la distance d : hauteurs [extrados, intrados] en fonction de u. */
  const wireAt = (d) => {
    const p = crossing(anchor, Math.min(d, deepest));
    const { slope } = slopes(Math.min(d, reliable));
    return (u) => [0, 1].map((k) => p.y[k] + slope[k] * (u - p.u));
  };

  // Points serrés au bord d'attaque (arrondi), espacés ensuite ; le coin du saumon en fait partie
  const depths = Array.from({ length: CHAIN_POINTS + 1 }, (_, i) => deepest * (i / CHAIN_POINTS) ** 2);
  depths.push(Math.min(A.depth, B.depth), deepest + OVERRUN);
  depths.sort((p, q) => p - q);
  const spaced = depths.filter((d, i) => !i || d - depths[i - 1] > 1e-6);
  const onFace = (w) => {
    const upper = [], lower = [];
    for (const d of spaced) {
      const u = (w - leA.w - nw * d) / uw;
      const [yUp, yLow] = wireAt(d)(u);
      const x = leA.x + nx * d + ux * u;
      upper.push({ x, y: yUp + lift, w });
      lower.push({ x, y: yLow + lift, w });
    }
    return { upper, lower };
  };
  const capDirection = Math.sign(nx);
  const m = spaced.length;
  const loop = ({ upper, lower }) => (capDirection > 0
    ? [...lower, ...upper.slice(1).reverse()]   // bord d'attaque à gauche : l'intrados d'abord
    : [...upper, ...lower.slice(1).reverse()]);
  return {
    A: loop(onFace(wA)),
    B: loop(onFace(wB)),
    leading: 0,
    upperCap: capDirection > 0 ? m : m - 1,
    upperStep: capDirection > 0 ? -1 : 1,
    capDirection,
    deviation: wingDeviation({ A, B, length, deepest, wireAt }),
  };
}

/** Écart maxi (mm) entre la surface coupée et l'aile tendue entre ses deux nervures. */
function wingDeviation({ A, B, length, deepest, wireAt }) {
  let worst = 0;
  for (let d = deepest * 0.01; d < deepest; d += deepest * 0.01) {
    const wire = wireAt(d);
    for (const v of DEVIATION_CHECKS) {
      const f = d / lerp(A.depth, B.depth, v);
      if (f > 1) continue;
      const u = v * length + f * lerp(A.u1 - A.u0, B.u1 - B.u0, v);
      const cut = wire(u), ya = A.rib.at(f), yb = B.rib.at(f);
      for (const k of [0, 1]) worst = Math.max(worst, Math.abs(cut[k] - lerp(ya[k], yb[k], v)));
    }
  }
  return worst;
}

/**
 * Termine le contour après la compensation de saignée (position le long du fil, et bout). Derrière le bord de fuite, les passages du dessus et du
 * dessous peuvent se croiser d'un côté : le « dehors » du contour n'y a plus de sens. On place donc les deux
 * derniers points soi-même, au même endroit en x des deux côtés.
 */
export function squareCaps(delta, offset) {
  for (const side of ['A', 'B']) {
    const profile = delta[side], out = offset[side];
    out.forEach((p, i) => {
      p.w = profile[i].w;
    });
    const upper = delta.upperCap, lower = upper + delta.upperStep;
    const reference = upper - delta.upperStep;
    const r = Math.hypot(out[reference].x - profile[reference].x, out[reference].y - profile[reference].y);
    for (const [i, up] of [[upper, 1], [lower, -1]]) {
      out[i] = { ...profile[i], x: profile[i].x + delta.capDirection * r, y: profile[i].y + up * r };
    }
  }
}

/**
 * Ordre de parcours du contour, toujours par le dessus d'abord (voir travelOrder). Il n'est pas déduit de la
 * hauteur des points : derrière le bord de fuite, le passage du dessus peut être sous celui du dessous.
 * @param {number} entrySign  +1 : entrée par l'avant, -1 : par l'arrière
 */
export function deltaOrder(delta, entrySign) {
  const n = delta.A.length;
  const fromLeadingEdge = entrySign === delta.capDirection;
  const entry = fromLeadingEdge ? delta.leading : delta.upperCap;
  const step = fromLeadingEdge ? delta.upperStep : -delta.upperStep;
  return Array.from({ length: n + 1 }, (_, k) => (((entry + step * k) % n) + n) % n);
}
