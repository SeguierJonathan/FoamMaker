// Clé d'aile : tube ou jonc de carbone, représenté par un trou rond dans la mousse.
//
// Un fil chaud ne peut pas découper un trou fermé. Le fil entre donc dans le bloc par une fente
// tracée depuis l'extérieur, fait le tour du trou, puis ressort par la même fente. Les trous sont
// coupés avant le contour de la pièce (elle est encore tenue par le bloc). La fente se rebouche
// ensuite à la colle, tube en place.
//
// Le tube se définit dans Préparation, une seule fois pour toute l'aile : c'est un segment droit
// { id, d, a, b, through } dans le repère d'origine des pièces (a et b : extrémités, en mm).
// Les morceaux issus d'une découpe gardent ce repère : leurs trous sont donc alignés, même sur une
// aile en V ou en flèche. En Découpe, chaque morceau déduit son trou de ce segment (resolveTubes).
// Le fil ne peut pas s'arrêter au milieu d'un morceau : un tube qui ne couvre qu'une partie d'un
// morceau le traverse quand même en entier (avertissement).
import { distanceToLoop } from '../geometry/section.js';
import { applyPoint, applyDirection } from '../geometry/matrix.js';
import { frNumber, frFixed } from '../core/format.js';
import { orientMatrix } from './job.js';

/**
 * Accès de la fente : par l'intrados (dessous) ou l'extrados (dessus), tels que la pièce est posée sur la
 * machine. La fente est verticale, du profil jusqu'au tube, coupée pendant le contour.
 */
export const SPAR_ACCESS = [['down', 'Intrados (dessous)'], ['up', 'Extrados (dessus)']];
export const SPAR_ACCESS_HINT = {
  down: 'Pendant le tour du profil, arrivé sous le tube, le fil monte verticalement jusqu’au trou, en fait le tour et redescend par la même fente. La fente reste cachée sous l’aile.',
  up: 'Pendant le tour du profil, arrivé au-dessus du tube, le fil descend verticalement jusqu’au trou, en fait le tour et remonte par la même fente.',
};
/** Accès d'une clé (anciens réglages : « dessus » -> extrados, bord d'attaque / de fuite -> intrados). */
export const sparAccessOf = (value) => (value === 'up' || value === 'top' ? 'up' : 'down');

/** Épaisseur de mousse conseillée autour du tube (mm). */
export const MIN_WALL = 2;
/** Inclinaison (rad, soit 5°) au-delà de laquelle le tube n'est plus considéré parallèle au fil. */
export const MAX_TILT = 0.0873;
/** Dépassement (mm) d'un tube « traversant » : il sort largement des pièces. */
export const THROUGH_EXTRA = 1000;

const AXIS_INDEX = { x: 0, y: 1, z: 2 };
/** Les deux autres axes, dans l'ordre u, v : le tube d'axe x est repéré par (y, z), y par (z, x), z par (x, y). */
export const ORDER = { x: [1, 2], y: [2, 0], z: [0, 1] };
export const OTHER_NAMES = { x: ['Y', 'Z'], y: ['Z', 'X'], z: ['X', 'Y'] };

/** Point (repère des pièces) : `along` sur l'axe, (u, v) sur les deux autres. */
export function sparPoint(axis, along, u, v) {
  const p = [0, 0, 0];
  p[AXIS_INDEX[axis]] = along;
  p[ORDER[axis][0]] = u;
  p[ORDER[axis][1]] = v;
  return p;
}

// ------------------------------------------------------------------ la clé et sa description

export const newSparId = () => 's' + Math.random().toString(36).slice(2, 8);

/**
 * Clé d'aile : { id, n, shape, d, w, h, up, a, b, through }.
 * n : numéro de la clé (le même sur tous les morceaux qu'elle traverse).
 * shape : 'round' (diamètre d), 'square' (côté w) ou 'rect' (w le long de la corde, h dans l'épaisseur).
 * up : direction de la hauteur h dans le repère des pièces (orientation d'une clé carrée ou rectangulaire).
 */
export function makeSpar({ d, a, b, through = false, shape = 'round', w, h, up, n }) {
  const spar = { id: newSparId(), n, shape, d, a, b, through };
  if (shape !== 'round') {
    spar.w = w;
    spar.h = shape === 'square' ? w : h;
    spar.up = up;
  }
  return spar;
}

/** Formes de clé proposées. */
export const SPAR_SHAPES = [['round', 'Rond'], ['square', 'Carré'], ['rect', 'Rectangle']];

/** Largeur (le long de la corde) et hauteur (dans l'épaisseur) de la section de la clé. */
export function sparSize(spar) {
  if (spar.shape === 'square') return { w: spar.w, h: spar.w };
  if (spar.shape === 'rect') return { w: spar.w, h: spar.h };
  return { w: spar.d, h: spar.d };
}

/** « Ø 8,2 mm », « carré 10 mm », « 10 × 4 mm ». */
export function sparText(spar) {
  if (spar.shape === 'square') return `carré ${frNumber(spar.w)} mm`;
  if (spar.shape === 'rect') return `${frNumber(spar.w)} × ${frNumber(spar.h)} mm`;
  return `Ø ${frNumber(spar.d)} mm`;
}

/** Pour les commentaires du G-code (sans accents). */
function sparCode(spar) {
  if (spar.shape === 'square') return `trou carre ${spar.w} mm`;
  if (spar.shape === 'rect') return `trou rect. ${spar.w} x ${spar.h} mm`;
  return `trou diam. ${spar.d} mm`;
}

export const sparTitle = (spar, index = 0) => `Clé d’aile ${spar.n || index + 1}`;

/**
 * Donne un numéro aux clés qui n'en ont pas (même numéro pour un même identifiant).
 * Retourne de nouvelles pièces ; celles dont toutes les clés sont numérotées sont rendues telles quelles.
 */
export function numberSpars(pieces) {
  const numberOf = new Map(); // identifiant de clé -> numéro
  let max = 0;
  for (const piece of pieces) {
    for (const spar of piece.spars || []) {
      if (!spar.n) continue;
      numberOf.set(spar.id, spar.n);
      max = Math.max(max, spar.n);
    }
  }
  return pieces.map((piece) => {
    if (!(piece.spars || []).some((spar) => !spar.n)) return piece;
    const spars = piece.spars.map((spar) => {
      if (spar.n) return spar;
      if (!numberOf.has(spar.id)) numberOf.set(spar.id, ++max);
      return { ...spar, n: numberOf.get(spar.id) };
    });
    return { ...piece, spars };
  });
}

export function nextSparNumber(pieces) {
  let max = 0;
  for (const piece of pieces) {
    for (const spar of piece.spars || []) max = Math.max(max, spar.n || 0);
  }
  return max + 1;
}

// ------------------------------------------------------------------ le tube dans l'espace

/**
 * Les tubes suivent les transformations de la pièce (rotation, miroir…).
 * `ids` (copie miroir) : table ancien identifiant -> nouveau, partagée entre les pièces copiées pour
 * qu'une même clé reste une seule clé sur tous les morceaux.
 */
export function transformSpars(spars, matrix, ids = null) {
  return (spars || []).map((spar) => {
    let id = spar.id, n = spar.n;
    if (ids) {
      if (!ids.has(spar.id)) ids.set(spar.id, newSparId());
      id = ids.get(spar.id);
      n = undefined; // numérotée ensuite (numberSpars)
    }
    const moved = { ...spar, id, n, a: applyPoint(matrix, spar.a), b: applyPoint(matrix, spar.b) };
    if (spar.up) moved.up = applyDirection(matrix, spar.up);
    return moved;
  });
}

/** Vrai si le segment du tube traverse la boîte (pièce), agrandie de `pad`. */
export function segmentHitsBox(spar, bounds, pad = 0) {
  // Découpage du segment par les trois paires de plans de la boîte : [t0, t1] est la partie à l'intérieur
  let t0 = 0, t1 = 1;
  for (let k = 0; k < 3; k++) {
    const delta = spar.b[k] - spar.a[k];
    const lo = bounds.min[k] - pad, hi = bounds.max[k] + pad;
    if (Math.abs(delta) < 1e-12) {
      if (spar.a[k] < lo || spar.a[k] > hi) return false;
      continue;
    }
    let enter = (lo - spar.a[k]) / delta, leave = (hi - spar.a[k]) / delta;
    if (enter > leave) [enter, leave] = [leave, enter];
    t0 = Math.max(t0, enter);
    t1 = Math.min(t1, leave);
    if (t1 < t0) return false;
  }
  return true;
}

/** Réunit des listes de tubes sans doublon (fusion de pièces). */
export function mergeSpars(lists) {
  const seen = new Set(), merged = [];
  for (const list of lists) {
    for (const spar of list || []) {
      if (seen.has(spar.id)) continue;
      seen.add(spar.id);
      merged.push(structuredClone(spar));
    }
  }
  return merged;
}

/** Longueur utile d'un tube dans une boîte : segment [a, b] limité à la boîte (+ marge). Sert à l'affichage. */
export function clipToBounds(spar, bounds, pad = 10) {
  const { a, b } = spar;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  if (length < 1e-9) return null;
  const dir = [(b[0] - a[0]) / length, (b[1] - a[1]) / length, (b[2] - a[2]) / length];
  // Projection des huit coins de la boîte sur l'axe du tube
  let lo = Infinity, hi = -Infinity;
  for (const x of [bounds.min[0], bounds.max[0]]) {
    for (const y of [bounds.min[1], bounds.max[1]]) {
      for (const z of [bounds.min[2], bounds.max[2]]) {
        const t = (x - a[0]) * dir[0] + (y - a[1]) * dir[1] + (z - a[2]) * dir[2];
        lo = Math.min(lo, t);
        hi = Math.max(hi, t);
      }
    }
  }
  lo = Math.max(0, lo - pad);
  hi = Math.min(length, hi + pad);
  if (hi <= lo) return null;
  const at = (t) => a.map((v, k) => v + dir[k] * t);
  return { a: at(lo), b: at(hi) };
}

// ------------------------------------------------------------------ profil : calage en % de la corde

/** Bas et haut du profil sur la verticale x : { lo, hi }, ou null si la verticale ne le coupe pas. */
function thicknessAt(loop, x) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[j], b = loop[i];
    if ((a.x - x) * (b.x - x) > 0) continue;
    if (a.x === b.x) {
      lo = Math.min(lo, a.y, b.y);
      hi = Math.max(hi, a.y, b.y);
      continue;
    }
    const y = a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
    lo = Math.min(lo, y);
    hi = Math.max(hi, y);
  }
  return hi >= lo ? { lo, hi } : null;
}

function extent(loop) {
  let x0 = Infinity, x1 = -Infinity;
  for (const p of loop) {
    x0 = Math.min(x0, p.x);
    x1 = Math.max(x1, p.x);
  }
  return { x0, x1, chord: x1 - x0 };
}

/** Vrai si le bord d'attaque (extrémité la plus épaisse, arrondie) est du côté des x croissants. */
export function leadingEdgeMax(loop) {
  const { x0, chord } = extent(loop);
  if (!(chord > 0)) return false;
  const thicknessNear = (fraction) => {
    const t = thicknessAt(loop, x0 + chord * fraction);
    return t ? t.hi - t.lo : 0;
  };
  return thicknessNear(0.97) > thicknessNear(0.03);
}

/**
 * Centre à `pos` % de la corde (depuis le bord d'attaque) et `vert` % de l'épaisseur locale.
 * @returns {{x:number, y:number, lo:number, hi:number}|null}  null si hors profil
 */
export function sparCenter(loop, { pos, vert }) {
  const { x0, x1, chord } = extent(loop);
  if (!(chord > 0)) return null;
  const alongChord = Math.max(0, Math.min(100, pos)) / 100;
  const x = leadingEdgeMax(loop) ? x1 - chord * alongChord : x0 + chord * alongChord;
  const t = thicknessAt(loop, x);
  if (!t) return null;
  const inThickness = Math.max(0, Math.min(100, vert)) / 100;
  return { x, y: t.lo + (t.hi - t.lo) * inThickness, lo: t.lo, hi: t.hi };
}

/** Repère de calage d'un tube d'axe `axis` : matrice mesh -> (x, w le long du tube, z). */
export const sparFrame = (axis) => orientMatrix({ wireAxis: axis, rotation: 0, flip: false });

/** Point du repère de calage -> repère des pièces (la matrice de rotation est orthogonale : on la transpose). */
export function fromSparFrame(axis, p) {
  const m = sparFrame(axis);
  return [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2],
    m[4] * p[0] + m[5] * p[1] + m[6] * p[2],
    m[8] * p[0] + m[9] * p[1] + m[10] * p[2],
  ];
}

// ------------------------------------------------------------------ du tube au trou, pièce par pièce

/**
 * Pour la pièce placée `job` (layoutJob) : où passe chaque tube ?
 * @returns {{tubes: object[], notes: Array<{level, text}>}}
 *   tubes : [{ index, n, id, d, shape, text, code, access, coverage, A, B }] avec A et B les centres
 *   (x, hauteur) sur les deux faces de la pièce, repère machine ; coverage : 'full' | 'partial' | 'none'
 *   (A et B absents si 'none'). notes : avertissements et erreurs à afficher.
 */
export function resolveTubes(job) {
  const tubes = [], notes = [];
  const wA = job.piece.min[1], wB = job.piece.max[1];
  (job.spars || []).forEach((spar, index) => {
    const name = sparTitle(spar, index);
    // Repère machine : x, w (le long du fil), hauteur
    const a = applyPoint(job.matrix, spar.a), b = applyPoint(job.matrix, spar.b);
    const dw = b[1] - a[1];
    const tilt = Math.atan2(Math.hypot(b[0] - a[0], b[2] - a[2]), Math.abs(dw));
    const overlap = Math.min(wB, Math.max(a[1], b[1])) - Math.max(wA, Math.min(a[1], b[1]));
    const base = {
      index,
      n: spar.n || index + 1,
      id: spar.id,
      d: spar.d,
      shape: sectionShape(spar, job.matrix),
      text: sparText(spar),
      code: sparCode(spar),
      access: sparAccessOf((job.cut.sparAccess || {})[spar.id]),
    };

    if (Math.abs(dw) < 1e-6 || tilt > MAX_TILT) {
      if (overlap > 0 || Math.abs(dw) < 1e-6) {
        notes.push({
          level: 'error',
          text: `${name} : le tube n’est pas parallèle au fil. Oriente la pièce pour que l’axe du tube passe le long du fil (réglage Orientation).`,
        });
      }
      tubes.push({ ...base, coverage: 'none' });
      return;
    }
    if (overlap < 0.5) {
      tubes.push({ ...base, coverage: 'none' }); // le tube ne passe pas par ce morceau
      return;
    }
    const partial = overlap < wB - wA - 0.5;
    if (partial) {
      notes.push({
        level: 'warn',
        text: `${name} : le tube ne couvre que ${frFixed(overlap)} mm de ce morceau (${frFixed(wB - wA)} mm). Le fil ne peut pas s’arrêter au milieu : le trou le traverse en entier. Coupe l’aile à l’endroit où le tube s’arrête.`,
      });
    }
    if (tilt > 0.005) {
      const degrees = ((tilt * 180) / Math.PI).toFixed(1).replace('.', ',');
      notes.push({
        level: 'warn',
        text: `${name} : le tube est incliné de ${degrees}° par rapport au fil (le trou suit cette inclinaison).`,
      });
    }
    // Centre du tube sur une face de la pièce (position w le long du fil)
    const centerAt = (w) => {
      const t = (w - a[1]) / dw;
      return { x: a[0] + (b[0] - a[0]) * t, y: a[2] + (b[2] - a[2]) * t };
    };
    tubes.push({ ...base, A: centerAt(wA), B: centerAt(wB), coverage: partial ? 'partial' : 'full' });
  });
  return { tubes, notes };
}

/**
 * Section du tube vue en bout (plan x, hauteur) : { kind: 'round'|'rect', w, h, ew, eh }, avec ew et eh
 * les directions de la largeur et de la hauteur de la section.
 */
function sectionShape(spar, matrix) {
  const { w, h } = sparSize(spar);
  let eh = [0, 1];
  if (spar.shape && spar.shape !== 'round' && spar.up) {
    const up = applyDirection(matrix, spar.up), length = Math.hypot(up[0], up[2]);
    if (length > 1e-6) eh = [up[0] / length, up[2] / length];
  }
  const kind = spar.shape === 'square' || spar.shape === 'rect' ? 'rect' : 'round';
  return { kind, w, h, eh, ew: [eh[1], -eh[0]] };
}

/**
 * Prépare les trous : contrôles (le trou tient-il dans le profil ?) et direction d'accès.
 * @param {object[]} tubes  résultat de resolveTubes
 * @param {{A, B}} profiles  profils de la pièce, sans saignée
 * @param {number} kerf  saignée (mm)
 * @param {Array} checks  messages, complétés ici
 * @returns {object[]}  [{ index, n, d, r, rho, shape, text, code, inset, A, B, dir, access }]
 *   r : rayon du trou ; rho : rayon suivi par le fil ; dir : 'top' (fente vers le haut) ou 'bottom'
 */
export function planHoles(tubes, profiles, kerf, checks) {
  const holes = [];
  for (const tube of tubes) {
    const shape = tube.shape || { kind: 'round', w: tube.d, h: tube.d, ew: [1, 0], eh: [0, 1] };
    if (tube.coverage === 'none' || !(shape.w > 0) || !(shape.h > 0)) continue;
    const name = sparTitle({ n: tube.n }, tube.index);
    const text = tube.text || `Ø ${tube.d} mm`;
    const round = shape.kind === 'round';
    const r = round ? shape.w / 2 : Math.hypot(shape.w, shape.h) / 2;
    if (Math.min(shape.w, shape.h) / 2 - kerf / 2 < 0.3) {
      checks.push({ level: 'error', text: `${name} : un trou ${text} est trop petit pour une saignée de ${kerf} mm.` });
      continue;
    }

    let fits = true;
    for (const [side, center, loop] of [['gauche', tube.A, profiles.A], ['droit', tube.B, profiles.B]]) {
      const thickness = thicknessAt(loop, center.x);
      if (!thickness || center.y < thickness.lo || center.y > thickness.hi) {
        checks.push({
          level: 'error',
          text: `${name} : l’axe du tube est hors du profil côté ${side}. Déplace-le ou recale-le sur le profil (Préparation).`,
        });
        fits = false;
        continue;
      }
      const wall = round ? distanceToLoop(center, loop) - r : wallAroundRect(center, shape, loop);
      if (wall < 0) {
        checks.push({
          level: 'error',
          text: `${name} : le trou ${text} sort du profil côté ${side} (épaisseur à cet endroit : ${frFixed(thickness.hi - thickness.lo)} mm). Réduis la section ou déplace le tube.`,
        });
        fits = false;
      } else if (wall < MIN_WALL) {
        checks.push({
          level: 'warn',
          text: `${name} : il ne reste que ${frFixed(wall)} mm de mousse autour du trou côté ${side} (au moins ${MIN_WALL} mm conseillés).`,
        });
      }
    }
    if (!fits) continue;

    holes.push({
      index: tube.index,
      n: tube.n || tube.index + 1,
      d: tube.d,
      r,
      rho: r - kerf / 2, // le fil passe à une demi-saignée du bord du trou
      shape,
      text,
      code: tube.code || `trou diam. ${tube.d} mm`,
      inset: kerf / 2,
      A: { x: tube.A.x, y: tube.A.y },
      B: { x: tube.B.x, y: tube.B.y },
      dir: sparAccessOf(tube.access) === 'up' ? 'top' : 'bottom',
      access: tube.access,
    });
  }
  return holes;
}

/**
 * Mousse restante (mm) autour d'un trou carré ou rectangulaire : plus petite distance au profil des
 * points du bord du trou, négative si un point sort du profil.
 */
function wallAroundRect(center, shape, loop) {
  let wall = Infinity;
  for (const p of shapeOutline(center, shape, 0, 0, 1)) {
    const thickness = thicknessAt(loop, p.x);
    const inside = thickness && p.y >= thickness.lo && p.y <= thickness.hi;
    const distance = distanceToLoop(p, loop);
    wall = Math.min(wall, inside ? distance : -distance);
  }
  return wall;
}

// ------------------------------------------------------------------ le chemin du fil autour du trou

/**
 * Contour de la section du trou (vue en bout), réduit de `inset` (demi-saignée).
 * Rond : n points. Carré / rectangle : les coins, ou des points tous les `step` mm si step > 0.
 */
export function shapeOutline(center, shape, inset = 0, n = 40, step = 0) {
  if (shape.kind === 'round') {
    const r = shape.w / 2 - inset, pts = [];
    for (let k = 0; k < n; k++) {
      const angle = (k / n) * Math.PI * 2;
      pts.push({ x: center.x + Math.cos(angle) * r, y: center.y + Math.sin(angle) * r });
    }
    return pts;
  }
  const halfW = shape.w / 2 - inset, halfH = shape.h / 2 - inset;
  const at = (u, v) => ({
    x: center.x + u * shape.ew[0] + v * shape.eh[0],
    y: center.y + u * shape.ew[1] + v * shape.eh[1],
  });
  const corners = [[halfW, -halfH], [halfW, halfH], [-halfW, halfH], [-halfW, -halfH]];
  if (!(step > 0)) return corners.map(([u, v]) => at(u, v));
  const pts = [];
  for (let i = 0; i < 4; i++) {
    const [u0, v0] = corners[i], [u1, v1] = corners[(i + 1) % 4];
    const count = Math.max(1, Math.ceil(Math.hypot(u1 - u0, v1 - v0) / step));
    for (let k = 0; k < count; k++) pts.push(at(u0 + ((u1 - u0) * k) / count, v0 + ((v1 - v0) * k) / count));
  }
  return pts;
}

/** Direction (x, y) dans laquelle la fente quitte le centre du trou. */
function slotDirection(dir) {
  if (dir === 'x+') return [1, 0];
  if (dir === 'x-') return [-1, 0];
  return dir === 'bottom' ? [0, -1] : [0, 1];
}

/**
 * Tour d'un trou carré ou rectangulaire : du point où la fente touche le trou, tous les coins, retour
 * à ce point. Même nombre de points pour les deux faces (même forme, centres différents).
 */
export function rectRing(center, shape, inset, dir) {
  const outline = shapeOutline(center, shape, inset);
  const d = slotDirection(dir);
  // Côté du trou touché en premier par la fente partie du centre
  let best = null;
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i], q = outline[(i + 1) % outline.length];
    const ex = q.x - p.x, ey = q.y - p.y;
    const den = d[0] * ey - d[1] * ex;
    if (Math.abs(den) < 1e-12) continue;
    const alongSlot = ((p.x - center.x) * ey - (p.y - center.y) * ex) / den; // distance le long de la fente
    const alongEdge = ((p.x - center.x) * d[1] - (p.y - center.y) * d[0]) / den; // position sur le côté
    if (alongSlot > 0 && alongEdge >= -1e-9 && alongEdge <= 1 + 1e-9 && (!best || alongSlot < best.t)) {
      best = { i, t: alongSlot };
    }
  }
  const touch = { x: center.x + d[0] * best.t, y: center.y + d[1] * best.t };
  const ring = [touch];
  for (let k = 1; k <= outline.length; k++) ring.push(outline[(best.i + k) % outline.length]);
  ring.push({ ...touch });
  return ring;
}

/** Points du cercle de coupe (rayon rho) en partant de l'angle d'arrivée de la fente. */
export function holeRing(center, rho, dir, n) {
  const d = slotDirection(dir);
  const startAngle = Math.atan2(d[1], d[0]);
  const pts = [];
  for (let k = 0; k <= n; k++) {
    const angle = startAngle + (k / n) * Math.PI * 2; // le dernier point referme le cercle
    pts.push({ x: center.x + Math.cos(angle) * rho, y: center.y + Math.sin(angle) * rho });
  }
  return pts;
}

/** Nombre de segments du cercle (environ 0,6 mm de corde, entre 36 et 120). */
export const ringSegments = (rho) => Math.max(36, Math.min(120, Math.ceil((2 * Math.PI * rho) / 0.6)));
