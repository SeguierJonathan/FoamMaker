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
export const sparAccessOf = (v) => (v === 'up' || v === 'top' ? 'up' : 'down');

export const MIN_WALL = 2;      // mm de mousse conseillés autour du tube
export const MAX_TILT = 0.0873; // 5° : au-delà, le tube n'est plus considéré parallèle au fil
export const THROUGH_EXTRA = 1000; // un tube « traversant » dépasse largement des pièces

const AX = { x: 0, y: 1, z: 2 };
/** Les deux autres axes, dans l'ordre u, v : le tube d'axe x est repéré par (y, z), y par (z, x), z par (x, y). */
export const ORDER = { x: [1, 2], y: [2, 0], z: [0, 1] };
export const OTHER_NAMES = { x: ['Y', 'Z'], y: ['Z', 'X'], z: ['X', 'Y'] };

/** Point (repère des pièces) : `along` sur l'axe, (u, v) sur les deux autres. */
export function sparPoint(axis, along, u, v) {
  const p = [0, 0, 0];
  p[AX[axis]] = along; p[ORDER[axis][0]] = u; p[ORDER[axis][1]] = v;
  return p;
}

export const newSparId = () => 's' + Math.random().toString(36).slice(2, 8);
/**
 * Clé d'aile : { id, n, shape, d, w, h, up, a, b, through }.
 * n : numéro de la clé (le même sur tous les morceaux qu'elle traverse).
 * shape : 'round' (diamètre d), 'square' (côté w) ou 'rect' (w le long de la corde, h dans l'épaisseur).
 * up : direction de la hauteur h dans le repère des pièces (orientation d'une clé carrée ou rectangulaire).
 */
export function makeSpar({ d, a, b, through = false, shape = 'round', w, h, up, n }) {
  const s = { id: newSparId(), n, shape, d, a, b, through };
  if (shape !== 'round') { s.w = w; s.h = shape === 'square' ? w : h; s.up = up; }
  return s;
}

/** Formes de clé proposées. */
export const SPAR_SHAPES = [['round', 'Rond'], ['square', 'Carré'], ['rect', 'Rectangle']];
const nf = (v) => String(Math.round(v * 10) / 10).replace('.', ',');
/** Largeur (le long de la corde) et hauteur (dans l'épaisseur) de la section de la clé. */
export function sparSize(s) {
  if (s.shape === 'square') return { w: s.w, h: s.w };
  if (s.shape === 'rect') return { w: s.w, h: s.h };
  return { w: s.d, h: s.d };
}
/** « Ø 8,2 mm », « carré 10 mm », « 10 × 4 mm ». */
export function sparText(s) {
  if (s.shape === 'square') return `carré ${nf(s.w)} mm`;
  if (s.shape === 'rect') return `${nf(s.w)} × ${nf(s.h)} mm`;
  return `Ø ${nf(s.d)} mm`;
}
/** Pour les commentaires du G-code (sans accents). */
function sparCode(s) {
  if (s.shape === 'square') return `trou carre ${s.w} mm`;
  if (s.shape === 'rect') return `trou rect. ${s.w} x ${s.h} mm`;
  return `trou diam. ${s.d} mm`;
}
export const sparTitle = (s, i = 0) => `Clé d’aile ${s.n || i + 1}`;

/** Donne un numéro aux clés qui n'en ont pas (même numéro pour un même identifiant). Retourne de nouvelles pièces. */
export function numberSpars(pieces) {
  const known = new Map();
  let max = 0;
  for (const p of pieces) for (const s of p.spars || []) if (s.n) { known.set(s.id, s.n); max = Math.max(max, s.n); }
  return pieces.map((p) => (!(p.spars || []).some((s) => !s.n) ? p : {
    ...p,
    spars: p.spars.map((s) => {
      if (s.n) return s;
      if (!known.has(s.id)) known.set(s.id, ++max);
      return { ...s, n: known.get(s.id) };
    }),
  }));
}
export function nextSparNumber(pieces) {
  let max = 0;
  for (const p of pieces) for (const s of p.spars || []) max = Math.max(max, s.n || 0);
  return max + 1;
}

/** Applique une matrice 4x4 (colonnes) à un point. */
export function applyPoint(m, p) {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}
/** Direction (sans la translation), normalisée. */
export function applyDir(m, p) {
  const v = [m[0] * p[0] + m[4] * p[1] + m[8] * p[2], m[1] * p[0] + m[5] * p[1] + m[9] * p[2], m[2] * p[0] + m[6] * p[1] + m[10] * p[2]];
  const L = Math.hypot(...v) || 1;
  return v.map((x) => x / L);
}

/**
 * Les tubes suivent les transformations de la pièce (rotation, miroir…).
 * `ids` (copie miroir) : table ancien identifiant -> nouveau, partagée entre les pièces copiées pour qu'une même clé
 * reste une seule clé sur tous les morceaux.
 */
export function transformSpars(spars, m, ids = null) {
  return (spars || []).map((s) => {
    let id = s.id, n = s.n;
    if (ids) {
      if (!ids.has(s.id)) ids.set(s.id, newSparId());
      id = ids.get(s.id); n = undefined; // numérotée ensuite (numberSpars)
    }
    const o = { ...s, id, n, a: applyPoint(m, s.a), b: applyPoint(m, s.b) };
    if (s.up) o.up = applyDir(m, s.up);
    return o;
  });
}

/** Vrai si le segment du tube traverse la boîte (pièce). */
export function segmentHitsBox(s, bounds, pad = 0) {
  let t0 = 0, t1 = 1;
  for (let k = 0; k < 3; k++) {
    const d = s.b[k] - s.a[k], lo = bounds.min[k] - pad, hi = bounds.max[k] + pad;
    if (Math.abs(d) < 1e-12) { if (s.a[k] < lo || s.a[k] > hi) return false; continue; }
    let u = (lo - s.a[k]) / d, v = (hi - s.a[k]) / d;
    if (u > v) [u, v] = [v, u];
    t0 = Math.max(t0, u); t1 = Math.min(t1, v);
    if (t1 < t0) return false;
  }
  return true;
}

/** Réunit des listes de tubes sans doublon (fusion de pièces). */
export function mergeSpars(lists) {
  const seen = new Set(), out = [];
  for (const l of lists) for (const s of l || []) if (!seen.has(s.id)) { seen.add(s.id); out.push(structuredClone(s)); }
  return out;
}

/** Longueur utile d'un tube dans une boîte : segment [a, b] limité à la boîte (+ marge). Sert à l'affichage. */
export function clipToBounds(s, bounds, pad = 10) {
  const a = s.a, b = s.b;
  const L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  if (L < 1e-9) return null;
  const dir = [(b[0] - a[0]) / L, (b[1] - a[1]) / L, (b[2] - a[2]) / L];
  let lo = Infinity, hi = -Infinity;
  for (const x of [bounds.min[0], bounds.max[0]]) for (const y of [bounds.min[1], bounds.max[1]]) for (const z of [bounds.min[2], bounds.max[2]]) {
    const t = (x - a[0]) * dir[0] + (y - a[1]) * dir[1] + (z - a[2]) * dir[2];
    lo = Math.min(lo, t); hi = Math.max(hi, t);
  }
  lo = Math.max(0, lo - pad); hi = Math.min(L, hi + pad);
  if (hi <= lo) return null;
  const at = (t) => a.map((v, k) => v + dir[k] * t);
  return { a: at(lo), b: at(hi) };
}

// ------------------------------------------------------------------ profil : calage en % de la corde
/** Épaisseur du profil (bas, haut) le long de la verticale x. */
function thicknessAt(loop, x) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[j], b = loop[i];
    if ((a.x - x) * (b.x - x) > 0) continue;
    if (a.x === b.x) {
      lo = Math.min(lo, a.y, b.y); hi = Math.max(hi, a.y, b.y);
      continue;
    }
    const y = a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
    lo = Math.min(lo, y); hi = Math.max(hi, y);
  }
  return hi >= lo ? { lo, hi } : null;
}

const extent = (loop) => {
  let x0 = Infinity, x1 = -Infinity;
  for (const p of loop) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); }
  return { x0, x1, chord: x1 - x0 };
};

/** Vrai si le bord d'attaque (extrémité la plus épaisse, arrondie) est du côté des x croissants. */
export function leadingEdgeMax(loop) {
  const { x0, chord } = extent(loop);
  if (!(chord > 0)) return false;
  const near = (f) => { const t = thicknessAt(loop, x0 + chord * f); return t ? t.hi - t.lo : 0; };
  return near(0.97) > near(0.03);
}

/** Centre à `pos` % de la corde (depuis le bord d'attaque) et `vert` % de l'épaisseur locale ; null si hors profil. */
export function sparCenter(loop, { pos, vert }) {
  const { x0, x1, chord } = extent(loop);
  if (!(chord > 0)) return null;
  const f = Math.max(0, Math.min(100, pos)) / 100;
  const x = leadingEdgeMax(loop) ? x1 - chord * f : x0 + chord * f;
  const t = thicknessAt(loop, x);
  if (!t) return null;
  const v = Math.max(0, Math.min(100, vert)) / 100;
  return { x, y: t.lo + (t.hi - t.lo) * v, lo: t.lo, hi: t.hi };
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
const f1 = (v) => (Math.round(v * 10) / 10).toFixed(1).replace('.', ',');

/**
 * Pour la pièce placée `job` (layoutJob) : où passe chaque tube ?
 * Retourne { tubes, notes } : tubes = [{ index, id, d, A, B, access, coverage }] avec A et B les centres
 * (x, hauteur) sur les deux faces de la pièce, repère machine ; coverage : 'full' | 'partial' | 'none'.
 * notes : avertissements et erreurs à afficher.
 */
export function resolveTubes(job) {
  const tubes = [], notes = [];
  const wA = job.piece.min[1], wB = job.piece.max[1];
  (job.spars || []).forEach((s, i) => {
    const name = sparTitle(s, i);
    const a = applyPoint(job.matrix, s.a), b = applyPoint(job.matrix, s.b); // repère machine : x, w (le long du fil), hauteur
    const dw = b[1] - a[1];
    const tilt = Math.atan2(Math.hypot(b[0] - a[0], b[2] - a[2]), Math.abs(dw));
    const w0 = Math.min(a[1], b[1]), w1 = Math.max(a[1], b[1]);
    const overlap = Math.min(wB, w1) - Math.max(wA, w0);
    // Section vue en bout (plan x, hauteur) : axes de la largeur (ew) et de la hauteur (eh)
    const { w, h } = sparSize(s);
    let eh = [0, 1];
    if (s.shape && s.shape !== 'round' && s.up) {
      const u = applyDir(job.matrix, s.up), L = Math.hypot(u[0], u[2]);
      if (L > 1e-6) eh = [u[0] / L, u[2] / L];
    }
    const shape = { kind: s.shape === 'square' || s.shape === 'rect' ? 'rect' : 'round', w, h, eh, ew: [eh[1], -eh[0]] };
    const base = { index: i, n: s.n || i + 1, id: s.id, d: s.d, shape, text: sparText(s), code: sparCode(s), access: sparAccessOf((job.cut.sparAccess || {})[s.id]) };
    if (Math.abs(dw) < 1e-6 || tilt > MAX_TILT) {
      if (overlap > 0 || Math.abs(dw) < 1e-6) {
        notes.push({ level: 'error', text: `${name} : le tube n’est pas parallèle au fil. Oriente la pièce pour que l’axe du tube passe le long du fil (réglage Orientation).` });
      }
      tubes.push({ ...base, coverage: 'none' });
      return;
    }
    if (overlap < 0.5) { tubes.push({ ...base, coverage: 'none' }); return; } // le tube ne passe pas par ce morceau
    const partial = overlap < wB - wA - 0.5;
    if (partial) {
      notes.push({ level: 'warn', text: `${name} : le tube ne couvre que ${f1(overlap)} mm de ce morceau (${f1(wB - wA)} mm). Le fil ne peut pas s’arrêter au milieu : le trou le traverse en entier. Coupe l’aile à l’endroit où le tube s’arrête.` });
    }
    if (tilt > 0.005) {
      notes.push({ level: 'warn', text: `${name} : le tube est incliné de ${(tilt * 180 / Math.PI).toFixed(1).replace('.', ',')}° par rapport au fil (le trou suit cette inclinaison).` });
    }
    const at = (w) => { const t = (w - a[1]) / dw; return { x: a[0] + (b[0] - a[0]) * t, y: a[2] + (b[2] - a[2]) * t }; };
    tubes.push({ ...base, A: at(wA), B: at(wB), coverage: partial ? 'partial' : 'full' });
  });
  return { tubes, notes };
}

/**
 * Prépare les trous : contrôles, direction d'accès. profiles : { A, B } profils de la pièce sans saignée.
 * Retourne [{ index, d, r, rho, A, B, dir, access }]. dir : 'top' (fente vers le haut) ou 'bottom' (vers le bas).
 */
export function planHoles(tubes, profiles, kerf, checks) {
  const out = [];
  for (const t of tubes) {
    const sh = t.shape || { kind: 'round', w: t.d, h: t.d, ew: [1, 0], eh: [0, 1] };
    if (t.coverage === 'none' || !(sh.w > 0) || !(sh.h > 0)) continue;
    const name = sparTitle({ n: t.n }, t.index);
    const text = t.text || `Ø ${t.d} mm`;
    const round = sh.kind === 'round';
    const r = round ? sh.w / 2 : Math.hypot(sh.w, sh.h) / 2, rho = r - kerf / 2; // le fil passe sur le rayon r - saignée/2
    if (Math.min(sh.w, sh.h) / 2 - kerf / 2 < 0.3) {
      checks.push({ level: 'error', text: `${name} : un trou ${text} est trop petit pour une saignée de ${kerf} mm.` });
      continue;
    }
    let ok = true;
    for (const [side, c, loop] of [['gauche', t.A, profiles.A], ['droit', t.B, profiles.B]]) {
      const th = thicknessAt(loop, c.x);
      if (!th || c.y < th.lo || c.y > th.hi) {
        checks.push({ level: 'error', text: `${name} : l’axe du tube est hors du profil côté ${side}. Déplace-le ou recale-le sur le profil (Préparation).` });
        ok = false;
        continue;
      }
      // Mousse restante autour du trou : rond = distance au profil - rayon ; carré/rectangle = points du bord du trou
      let wall;
      if (round) wall = distanceToLoop(c, loop) - r;
      else {
        wall = Infinity;
        for (const p of shapeOutline(c, sh, 0, 0, 1)) {
          const tp = thicknessAt(loop, p.x);
          const inside = tp && p.y >= tp.lo && p.y <= tp.hi;
          const dd = distanceToLoop(p, loop);
          wall = Math.min(wall, inside ? dd : -dd);
        }
      }
      if (wall < 0) {
        checks.push({ level: 'error', text: `${name} : le trou ${text} sort du profil côté ${side} (épaisseur à cet endroit : ${f1(th.hi - th.lo)} mm). Réduis la section ou déplace le tube.` });
        ok = false;
      } else if (wall < MIN_WALL) {
        checks.push({ level: 'warn', text: `${name} : il ne reste que ${f1(wall)} mm de mousse autour du trou côté ${side} (au moins ${MIN_WALL} mm conseillés).` });
      }
    }
    if (!ok) continue;
    const dir = sparAccessOf(t.access) === 'up' ? 'top' : 'bottom';
    out.push({ index: t.index, n: t.n || t.index + 1, d: t.d, r, rho, shape: sh, text, code: t.code || `trou diam. ${t.d} mm`, inset: kerf / 2,
      A: { x: t.A.x, y: t.A.y }, B: { x: t.B.x, y: t.B.y }, dir, access: t.access });
  }
  return out;
}

/**
 * Contour de la section du trou (vue en bout), réduit de `inset` (demi-saignée).
 * Rond : n points depuis l'angle a0. Carré / rectangle : les coins, ou des points tous les `step` mm si step > 0.
 */
export function shapeOutline(c, sh, inset = 0, n = 40, step = 0) {
  if (sh.kind === 'round') {
    const r = sh.w / 2 - inset, pts = [];
    for (let k = 0; k < n; k++) { const t = (k / n) * Math.PI * 2; pts.push({ x: c.x + Math.cos(t) * r, y: c.y + Math.sin(t) * r }); }
    return pts;
  }
  const hw = sh.w / 2 - inset, hh = sh.h / 2 - inset;
  const at = (u, v) => ({ x: c.x + u * sh.ew[0] + v * sh.eh[0], y: c.y + u * sh.ew[1] + v * sh.eh[1] });
  const corners = [[hw, -hh], [hw, hh], [-hw, hh], [-hw, -hh]];
  if (!(step > 0)) return corners.map(([u, v]) => at(u, v));
  const pts = [];
  for (let i = 0; i < 4; i++) {
    const [u0, v0] = corners[i], [u1, v1] = corners[(i + 1) % 4];
    const m = Math.max(1, Math.ceil(Math.hypot(u1 - u0, v1 - v0) / step));
    for (let k = 0; k < m; k++) pts.push(at(u0 + ((u1 - u0) * k) / m, v0 + ((v1 - v0) * k) / m));
  }
  return pts;
}

/**
 * Tour d'un trou carré ou rectangulaire : du point où la fente touche le trou, tous les coins, retour à ce point.
 * Même nombre de points pour les deux faces (même forme, centres différents).
 */
export function rectRing(c, sh, inset, dir) {
  const P = shapeOutline(c, sh, inset);
  const d = dir === 'x+' ? [1, 0] : dir === 'x-' ? [-1, 0] : dir === 'bottom' ? [0, -1] : [0, 1];
  let best = null;
  for (let i = 0; i < P.length; i++) {
    const p = P[i], q = P[(i + 1) % P.length];
    const ex = q.x - p.x, ey = q.y - p.y;
    const den = d[0] * ey - d[1] * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((p.x - c.x) * ey - (p.y - c.y) * ex) / den;   // distance le long de la fente
    const s = ((p.x - c.x) * d[1] - (p.y - c.y) * d[0]) / den; // position sur le côté
    if (t > 0 && s >= -1e-9 && s <= 1 + 1e-9 && (!best || t < best.t)) best = { i, t };
  }
  const X = { x: c.x + d[0] * best.t, y: c.y + d[1] * best.t };
  const ring = [X];
  for (let k = 1; k <= P.length; k++) ring.push(P[(best.i + k) % P.length]);
  ring.push({ ...X });
  return ring;
}

/** Points du cercle de coupe (rayon rho) en partant de l'angle d'arrivée de la fente. */
export function holeRing(c, rho, dir, n) {
  const a0 = dir === 'x+' ? 0 : dir === 'x-' ? Math.PI : dir === 'bottom' ? -Math.PI / 2 : Math.PI / 2;
  const pts = [];
  for (let k = 0; k <= n; k++) {
    const t = a0 + (k / n) * Math.PI * 2; // le dernier point referme le cercle
    pts.push({ x: c.x + Math.cos(t) * rho, y: c.y + Math.sin(t) * rho });
  }
  return pts;
}

/** Nombre de segments du cercle (environ 0,6 mm de corde, entre 36 et 120). */
export const ringSegments = (rho) => Math.max(36, Math.min(120, Math.ceil((2 * Math.PI * rho) / 0.6)));
