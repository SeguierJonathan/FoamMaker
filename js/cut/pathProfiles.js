// Profils des deux bouts de la pièce : lecture sur le maillage, détection des surfaces réglées, points
// de synchronisation, saignée et flèche. Première moitié du calcul de trajectoire (voir pathWire.js).
import { sectionLoops, outerLoop, offsetLoop, loopDistance } from '../geometry/section.js';
import { prepareProfiles } from '../geometry/loft.js';
import { syncLoops, nearestOnLoop } from '../geometry/sync.js';
import { applyPoint } from '../geometry/matrix.js';
import { frNumber } from '../core/format.js';
import { hasKerfCurve, kerfAt, kerfPoints, SPEED_WINDOW } from './materials.js';
import { leadingEdgeMax } from './spars.js';

/** Nombre de points de chaque profil rééchantillonné. */
const PROFILE_POINTS = 240;
/** Positions (fraction de la longueur) des coupes de contrôle d'une surface réglée. */
const RULED_CHECKS = [0.25, 0.5, 0.75];
/** Nombre de points comparés sur chaque coupe de contrôle. */
const RULED_SAMPLES = 200;

/** Passes de calcul de la saignée selon la vitesse. */
const KERF_PASSES = 12;
/** Part de la correction appliquée à chaque passe : en entier, le calcul s'emballe si la saignée est large. */
const KERF_DAMPING = 0.4;
/** Baisse maxi du décalage du fil par mm de profil : au-delà, le trajet ferait des marches. */
const OFFSET_SLOPE = 0.2;

/**
 * Coupe la pièce à ses deux bouts et met les deux profils en correspondance point à point.
 *
 * @param {object} mesh  pièce dans le repère des nervures (le fil suit l'axe 1)
 * @param {number} faceA  position de la face A le long du fil
 * @param {number} faceB  position de la face B
 * @param {object} o
 * @param {Array} o.sync  points de synchronisation de la pièce (coordonnées du modèle)
 * @param {number[]} o.frameMatrix  matrice modèle -> repère des nervures
 * @param {number} o.tol  tolérance géométrique (mm)
 * @param {Function} o.timed  mesure d'une étape (journal de rapidité)
 * @param {Array} o.checks  messages, complétés ici
 * @returns {{A, B, dev:number, diff:number, synced:number}|null}
 *   dev : écart maxi entre la pièce et la surface réglée tendue entre A et B ;
 *   diff : écart maxi entre les deux profils (nul pour une section constante) ;
 *   synced : nombre de points de synchronisation appliqués. null si un bout ne donne pas de contour.
 */
export function readEndProfiles(mesh, faceA, faceB, { sync, frameMatrix, tol, timed, checks }) {
  const inset = Math.min(0.05, (faceB - faceA) * 0.001);
  const endA = timed('coupes aux bouts', () => outerLoop(sectionLoops(mesh, faceA + inset)));
  const endB = timed('coupes aux bouts', () => outerLoop(sectionLoops(mesh, faceB - inset)));
  if (!endA || !endB) return null;

  const prep = timed('rééchantillonnage des profils', () =>
    prepareProfiles(endA, endB, { count: PROFILE_POINTS, alignLeadingEdge: false }));
  let A = prep.A.pts, B = prep.B.pts;
  let synced = 0;

  // Points de synchronisation de la pièce (couples de fuselage…) : ils imposent la correspondance
  if (sync.length) {
    const s = timed('points de synchronisation', () => applySync(sync, frameMatrix, A, B, faceA, faceB, tol));
    checks.push(...s.notes);
    if (s.A) {
      A = s.A;
      B = s.B;
      synced = s.at.length;
    }
  }

  const dev = ruledDeviation(mesh, A, B, faceA, faceB, timed);
  let diff = 0;
  for (let i = 0; i < A.length; i++) diff = Math.max(diff, Math.hypot(A[i].x - B[i].x, A[i].y - B[i].y));
  return { A, B, dev, diff, synced };
}

/**
 * Écart maxi (mm) entre la pièce et la surface réglée tendue entre les profils A et B : la pièce est
 * réglée si chaque coupe intermédiaire correspond à l'interpolation des deux bouts.
 */
function ruledDeviation(mesh, A, B, faceA, faceB, timed) {
  let dev = 0;
  // Quelques centaines de points répartis sur le profil suffisent (les comparer tous est un calcul en
  // n² qui prenait plusieurs secondes sur un profil de plusieurs milliers de points)
  const stride = Math.max(1, Math.ceil(A.length / RULED_SAMPLES));
  for (const f of RULED_CHECKS) {
    const mid = timed('coupes au milieu', () => outerLoop(sectionLoops(mesh, faceA + (faceB - faceA) * f)));
    if (!mid) return Infinity;
    const distanceToMid = timed('comparaison au milieu', () => loopDistance(mid));
    for (let i = 0; i < A.length; i += stride) {
      const p = { x: A[i].x + (B[i].x - A[i].x) * f, y: A[i].y + (B[i].y - A[i].y) * f };
      dev = Math.max(dev, timed('comparaison au milieu', () => distanceToMid(p)));
    }
  }
  return dev;
}

/**
 * Applique les points de synchronisation de la pièce (piece.sync, coordonnées du modèle) aux profils
 * des deux bouts A (w = wA) et B (w = wB).
 * @returns {{A?, B?, at?, notes: Array}}  sans A ni B si les points sont inutilisables
 */
function applySync(sync, matrix, A, B, wA, wB, tol) {
  const notes = [], pairs = [];
  const near = Math.max(3, tol * 10);
  sync.forEach((s, k) => {
    let pa = applyPoint(matrix, s.a), pb = applyPoint(matrix, s.b);
    if (pa[1] > pb[1]) [pa, pb] = [pb, pa]; // le point du côté w le plus petit est sur le profil A
    const hitA = nearestOnLoop(A, { x: pa[0], y: pa[2] });
    const hitB = nearestOnLoop(B, { x: pb[0], y: pb[2] });
    const off = Math.max(hitA.d, hitB.d, Math.abs(pa[1] - wA), Math.abs(pb[1] - wB));
    if (off > near) {
      notes.push({
        level: 'warn',
        text: `Point de synchronisation ${k + 1} : il n’est plus sur les bouts de la pièce (écart ${off.toFixed(1)} mm). La pièce a-t-elle été coupée ou modifiée ? Replace-le dans Découpe.`,
      });
    }
    pairs.push({ a: hitA.u, b: hitB.u });
  });
  const r = syncLoops(A, B, pairs, { byLength: true });
  if (r.error) {
    notes.push({ level: 'error', text: r.error });
    return { notes };
  }
  const plural = pairs.length > 1 ? 's' : '';
  notes.push({
    level: 'ok',
    text: `${pairs.length} point${plural} de synchronisation : les deux bouts du fil y passent au même moment.`,
  });
  return { ...r, notes };
}

/**
 * Décale les profils d'une demi-saignée vers l'extérieur.
 * Si le matériau donne la saignée à plusieurs vitesses, chaque côté reçoit la saignée qui correspond à
 * sa vitesse réelle (le saumon d'une aile effilée avance moins vite que l'emplanture).
 * @param {number} kerf  saignée à la vitesse de coupe (mm)
 * @param {number} feed  vitesse de coupe réelle (mm/min)
 * @returns {{A, B, kerfRange: {min:number, max:number}|null}}
 */
export function applyKerf(A, B, { material, kerf, feed, mode, timed, checks }) {
  if (mode === 'silhouette' || !hasKerfCurve(material)) {
    const outA = timed('saignée', () => offsetLoop(A, kerf / 2));
    const outB = mode === 'silhouette' ? outA : timed('saignée', () => offsetLoop(B, kerf / 2));
    return { A: outA, B: outB, kerfRange: null };
  }
  // La vitesse de chaque côté est celle du fil sur son trajet décalé, qui dépend lui-même de la saignée
  // (autour d'un bord de fuite pointu, il s'allonge beaucoup) : quelques passes suffisent à l'accorder.
  const half = (list) => list.map((v) => v / 2);
  const offset = (profile, wanted) => timed('saignée', () =>
    offsetLoop(profile, limitDrop(profile, half(wanted), OFFSET_SLOPE), half(wanted)));
  const blend = (old, next) => old.map((v, i) => v + KERF_DAMPING * (next[i] - v));
  let k = null, kerfA = null, kerfB = null, outA = A, outB = B;
  for (let pass = 0; pass < KERF_PASSES; pass++) {
    k = kerfBySpeed(outA, outB, material, feed);
    kerfA = kerfA ? blend(kerfA, k.A) : k.A;
    kerfB = kerfB ? blend(kerfB, k.B) : k.B;
    outA = offset(A, kerfA);
    outB = offset(B, kerfB);
  }
  if (k.range.max - k.range.min > 0.01) {
    const n = (v) => frNumber(v, 2);
    const side = (speed, mean) => `${n(mean)} mm en moyenne (${Math.round(speed)} mm/min)`;
    checks.push({
      level: 'ok',
      text: `Saignée selon la vitesse de chaque côté : de ${n(k.range.min)} à ${n(k.range.max)} mm. Côté chariot XY : ${side(k.speedA, k.meanA)} ; côté chariot UV : ${side(k.speedB, k.meanB)}.`,
    });
  }
  const slowestMeasure = kerfPoints(material).pop().feed;
  const slowestSide = Math.min(k.speedA, k.speedB);
  if (slowestSide < slowestMeasure - 0.5) {
    checks.push({
      level: 'warn',
      text: `Un côté de la pièce avance à ${Math.round(slowestSide)} mm/min en moyenne, moins vite que ta mesure de saignée la plus lente (${slowestMeasure} mm/min) : sa saignée est extrapolée. Ajoute une mesure à cette vitesse dans le matériau pour plus de précision.`,
    });
  }
  return { A: outA, B: outB, kerfRange: k.range };
}

/**
 * Adoucit les baisses de décalage le long du profil : en s'éloignant d'un point, le décalage ne baisse pas
 * de plus de `slope` par mm. Il n'est jamais réduit : dans le doute on laisse un peu trop de mousse.
 */
function limitDrop(profile, offsets, slope) {
  const n = profile.length;
  const out = offsets.slice();
  for (const step of [1, -1]) {
    let i = 0;
    for (let k = 0; k < 2 * n; k++) { // deux tours : le contour est fermé
      const j = (i + step + n) % n;
      const distance = Math.hypot(profile[j].x - profile[i].x, profile[j].y - profile[i].y);
      out[j] = Math.max(out[j], out[i] - slope * distance);
      i = j;
    }
  }
  return out;
}

/**
 * Saignée en chaque point des profils A et B (mm), d'après la vitesse de chaque côté.
 * Sur chaque segment, le côté qui parcourt le plus de chemin va à la vitesse de coupe, l'autre
 * proportionnellement moins vite ; en un point, on prend la moyenne sur SPEED_WINDOW mm avant et après.
 * meanA, meanB : saignée moyenne de chaque côté ; speedA, speedB : vitesse moyenne (mm/min).
 */
export function kerfBySpeed(A, B, material, feed = material.feed) {
  const n = A.length;
  const stepsA = [], stepsB = [], stepsCut = []; // chemin de chaque côté et du fil sur chaque segment
  let lengthA = 0, lengthB = 0, lengthCut = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const da = Math.hypot(A[j].x - A[i].x, A[j].y - A[i].y);
    const db = Math.hypot(B[j].x - B[i].x, B[j].y - B[i].y);
    const longest = Math.max(da, db);
    stepsA.push(da);
    stepsB.push(db);
    stepsCut.push(longest);
    lengthA += da;
    lengthB += db;
    lengthCut += longest;
  }
  const kA = [], kB = [];
  for (let i = 0; i < n; i++) {
    let a = 0, b = 0, cut = 0;
    const addAround = (step) => {
      // step = 1 : segments après le point ; -1 : avant. Le dernier n'est compté qu'en partie.
      let left = SPEED_WINDOW;
      for (let k = 0; k < n && left > 1e-9; k++) {
        const segment = (i + (step > 0 ? k : -k - 1) + n) % n;
        const part = stepsCut[segment] > left ? left / stepsCut[segment] : 1;
        a += stepsA[segment] * part;
        b += stepsB[segment] * part;
        cut += stepsCut[segment] * part;
        left -= stepsCut[segment];
      }
    };
    addAround(1);
    addAround(-1);
    kA.push(kerfAt(material, cut > 1e-9 ? (feed * a) / cut : feed));
    kB.push(kerfAt(material, cut > 1e-9 ? (feed * b) / cut : feed));
  }
  const all = kA.concat(kB);
  const mean = (list) => list.reduce((sum, v) => sum + v, 0) / list.length;
  return {
    A: kA, B: kB,
    range: { min: Math.min(...all), max: Math.max(...all) },
    meanA: mean(kA), meanB: mean(kB),
    speedA: (feed * lengthA) / lengthCut, speedB: (feed * lengthB) / lengthCut,
  };
}

/**
 * Flèche de l'aile : angle (°) du bord d'attaque et du bord de fuite avec la perpendiculaire au fil.
 * @param {{A, B}} ends  profils des deux bouts, en correspondance
 * @param {number} length  distance entre les deux bouts le long du fil
 * @returns {{le:number, te:number}}
 */
export function wingSweep(ends, length) {
  const extreme = (profile, max) => profile.reduce((best, p) => ((max ? p.x > best.x : p.x < best.x) ? p : best));
  const leadingAtMax = leadingEdgeMax(ends.A);
  const angle = (a, b) => (Math.atan2(b.x - a.x, length) * 180) / Math.PI;
  return {
    le: angle(extreme(ends.A, leadingAtMax), extreme(ends.B, leadingAtMax)),
    te: angle(extreme(ends.A, !leadingAtMax), extreme(ends.B, !leadingAtMax)),
  };
}

/**
 * Place sur la machine un profil lu dans le repère des nervures (aile tournée à plat) : chaque point
 * reçoit sa propre position w le long du fil, puisque la nervure est en biais.
 */
export function liftToMachine(profile, face, toMachine) {
  return profile.map((p) => {
    const q = applyPoint(toMachine, [p.x, face, p.y]);
    return { x: q[0], y: q[2], w: q[1] };
  });
}
