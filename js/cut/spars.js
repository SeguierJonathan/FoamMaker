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

/** Accès de la fente : bord de fuite, bord d'attaque ou dessus. */
export const SPAR_ACCESS = [['te', 'Fuite'], ['le', 'Attaque'], ['top', 'Dessus']];
export const SPAR_ACCESS_HINT = {
  te: 'La fente part du bord de fuite (côté fin du profil) : elle se rebouche sans se voir.',
  le: 'La fente part du bord d’attaque (côté arrondi) : elle traverse le nez du profil.',
  top: 'La fente descend du dessus (côté haut dans la machine) : c’est la plus courte.',
};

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
export function makeSpar({ d, a, b, through = false }) { return { id: newSparId(), d, a, b, through }; }

/** Applique une matrice 4x4 (colonnes) à un point. */
export function applyPoint(m, p) {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

/** Les tubes suivent les transformations de la pièce (rotation, miroir…). `fresh` : nouveaux identifiants (copie miroir). */
export function transformSpars(spars, m, fresh = false) {
  return (spars || []).map((s) => ({ ...s, id: fresh ? newSparId() : s.id, a: applyPoint(m, s.a), b: applyPoint(m, s.b) }));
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
    const name = `Clé d’aile ${i + 1}`;
    const a = applyPoint(job.matrix, s.a), b = applyPoint(job.matrix, s.b); // repère machine : x, w (le long du fil), hauteur
    const dw = b[1] - a[1];
    const tilt = Math.atan2(Math.hypot(b[0] - a[0], b[2] - a[2]), Math.abs(dw));
    const w0 = Math.min(a[1], b[1]), w1 = Math.max(a[1], b[1]);
    const overlap = Math.min(wB, w1) - Math.max(wA, w0);
    const base = { index: i, id: s.id, d: s.d, access: (job.cut.sparAccess || {})[s.id] || 'te' };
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
 * Retourne [{ index, d, r, rho, A, B, dir, access }]. dir : 'x+' (fente vers l'arrière), 'x-' (vers l'avant) ou 'top'.
 */
export function planHoles(tubes, profiles, kerf, checks) {
  const out = [];
  for (const t of tubes) {
    if (t.coverage === 'none' || !(t.d > 0)) continue;
    const name = `Clé d’aile ${t.index + 1}`;
    const r = t.d / 2, rho = r - kerf / 2; // le fil passe sur le rayon r - saignée/2
    if (rho < 0.3) {
      checks.push({ level: 'error', text: `${name} : un trou de Ø ${t.d} mm est trop petit pour une saignée de ${kerf} mm.` });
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
      const wall = distanceToLoop(c, loop) - r;
      if (wall < 0) {
        checks.push({ level: 'error', text: `${name} : le trou de Ø ${t.d} mm sort du profil côté ${side} (épaisseur à cet endroit : ${f1(th.hi - th.lo)} mm). Réduis le diamètre ou déplace le tube.` });
        ok = false;
      } else if (wall < MIN_WALL) {
        checks.push({ level: 'warn', text: `${name} : il ne reste que ${f1(wall)} mm de mousse autour du trou côté ${side} (au moins ${MIN_WALL} mm conseillés).` });
      }
    }
    if (!ok) continue;
    // Le bord d'attaque est du côté des x croissants quand leMax est vrai ; le bord de fuite est à l'opposé
    const leMax = leadingEdgeMax(profiles.A);
    const toTE = leMax ? 'x-' : 'x+', toLE = leMax ? 'x+' : 'x-';
    const dir = t.access === 'top' ? 'top' : t.access === 'le' ? toLE : toTE;
    out.push({ index: t.index, d: t.d, r, rho, A: { x: t.A.x, y: t.A.y }, B: { x: t.B.x, y: t.B.y }, dir, access: t.access });
  }
  return out;
}

/** Points du cercle de coupe (rayon rho) en partant de l'angle d'arrivée de la fente. */
export function holeRing(c, rho, dir, n) {
  const a0 = dir === 'x+' ? 0 : dir === 'x-' ? Math.PI : Math.PI / 2;
  const pts = [];
  for (let k = 0; k <= n; k++) {
    const t = a0 + (k / n) * Math.PI * 2; // le dernier point referme le cercle
    pts.push({ x: c.x + Math.cos(t) * rho, y: c.y + Math.sin(t) * rho });
  }
  return pts;
}

/** Nombre de segments du cercle (environ 0,6 mm de corde, entre 36 et 120). */
export const ringSegments = (rho) => Math.max(36, Math.min(120, Math.ceil((2 * Math.PI * rho) / 0.6)));
