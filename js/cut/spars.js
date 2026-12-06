// Clé d'aile : trou circulaire dans le profil pour un tube ou un jonc de carbone.
//
// Un fil chaud ne peut pas découper un trou fermé. Le fil entre donc dans le bloc par une fente
// tracée depuis l'extérieur, fait le tour du trou, puis ressort par la même fente. Les trous sont
// coupés avant le contour de la pièce (elle est encore tenue par le bloc). La fente se rebouche
// ensuite à la colle, tube en place.
//
// Le trou est défini sur chaque face de la pièce : à x % de la corde et à y % de l'épaisseur locale.
// Le tube est droit : l'axe relie les deux centres (profils différents aux deux bouts possibles).
import { distanceToLoop } from '../geometry/section.js';

export const SPAR_DEFAULTS = { d: 8.2, pos: 30, vert: 50, access: 'te' };

/** Accès de la fente : bord de fuite, bord d'attaque ou dessus. */
export const SPAR_ACCESS = [['te', 'Fuite'], ['le', 'Attaque'], ['top', 'Dessus']];
export const SPAR_ACCESS_HINT = {
  te: 'La fente part du bord de fuite (côté fin du profil) : elle se rebouche sans se voir.',
  le: 'La fente part du bord d’attaque (côté arrondi) : elle traverse le nez du profil.',
  top: 'La fente descend du dessus (côté haut dans la machine) : c’est la plus courte.',
};

export const newSpar = () => ({ ...SPAR_DEFAULTS });

export const MIN_WALL = 2; // mm de mousse conseillés autour du tube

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

/**
 * Centre du trou sur un profil. Le bord d'attaque est l'extrémité la plus épaisse (arrondie) :
 * `leMax` vaut true quand il se trouve du côté des x croissants.
 */
export function sparCenter(loop, spar) {
  let x0 = Infinity, x1 = -Infinity;
  for (const p of loop) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); }
  const chord = x1 - x0;
  if (!(chord > 0)) return null;
  const near = (f) => { const t = thicknessAt(loop, x0 + chord * f); return t ? t.hi - t.lo : 0; };
  const leMax = near(0.97) > near(0.03);
  const f = Math.max(0, Math.min(100, spar.pos)) / 100;
  const x = leMax ? x1 - chord * f : x0 + chord * f;
  const t = thicknessAt(loop, x);
  if (!t) return null;
  const v = Math.max(0, Math.min(100, spar.vert)) / 100;
  return { x, y: t.lo + (t.hi - t.lo) * v, lo: t.lo, hi: t.hi, leMax };
}

/**
 * Prépare les trous : centres sur chaque face, direction d'accès, contrôles.
 * profiles : { A, B } profils de la pièce sans saignée. Retourne [{ A, B, r, rho, dir, ... }].
 * dir : 'x+' (fente vers l'arrière), 'x-' (vers l'avant) ou 'top'.
 */
export function planHoles(spars, profiles, kerf, checks) {
  const out = [];
  (spars || []).forEach((s, i) => {
    const name = `Clé d’aile ${i + 1}`;
    if (!(s.d > 0)) return;
    const r = s.d / 2, rho = r - kerf / 2; // le fil passe sur le rayon r - saignée/2
    if (rho < 0.3) {
      checks.push({ level: 'error', text: `${name} : un trou de Ø ${s.d} mm est trop petit pour une saignée de ${kerf} mm.` });
      return;
    }
    const cA = sparCenter(profiles.A, s), cB = sparCenter(profiles.B, s);
    if (!cA || !cB) {
      checks.push({ level: 'error', text: `${name} : impossible de placer le trou sur le profil.` });
      return;
    }
    let ok = true;
    for (const [side, c, loop] of [['gauche', cA, profiles.A], ['droit', cB, profiles.B]]) {
      const wall = distanceToLoop(c, loop) - r;
      const thick = c.hi - c.lo;
      if (wall < 0) {
        checks.push({ level: 'error', text: `${name} : le trou de Ø ${s.d} mm sort du profil côté ${side} (épaisseur à cet endroit : ${thick.toFixed(1).replace('.', ',')} mm). Réduis le diamètre ou déplace-le.` });
        ok = false;
      } else if (wall < MIN_WALL) {
        checks.push({ level: 'warn', text: `${name} : il ne reste que ${wall.toFixed(1).replace('.', ',')} mm de mousse autour du trou côté ${side} (au moins ${MIN_WALL} mm conseillés).` });
      }
    }
    if (!ok) return;
    // Le bord d'attaque est du côté des x croissants quand leMax est vrai ; le bord de fuite est à l'opposé
    const toTE = cA.leMax ? 'x-' : 'x+', toLE = cA.leMax ? 'x+' : 'x-';
    const dir = s.access === 'top' ? 'top' : s.access === 'le' ? toLE : toTE;
    out.push({ index: i, d: s.d, r, rho, A: { x: cA.x, y: cA.y }, B: { x: cB.x, y: cB.y }, dir, access: s.access });
  });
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
