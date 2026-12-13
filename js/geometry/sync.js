// Points de synchronisation entre deux profils parcourus ensemble (fil 4 axes).
//
// Les deux profils A et B sont des polylignes de même nombre de points : le point k de A est coupé
// en même temps que le point k de B. Un point de synchronisation impose qu'une position donnée sur A
// (indice fractionnaire ua) soit atteinte en même temps qu'une position sur B (ub) : par exemple
// l'aplomb d'une clé d'aile sur l'emplanture et sur le saumon, qui ne sont pas au même indice si le
// tube n'est pas au même pourcentage de corde aux deux bouts.
//
// Entre deux points de synchronisation, la correspondance est linéaire en indice ; tous les sommets
// d'origine des deux profils sont conservés (aucun angle n'est arrondi). Sans écart (ua = ub), le
// résultat est identique à l'entrée.

/** Point d'une polyligne à l'indice fractionnaire u. */
export function pointAt(P, u) {
  const i = Math.max(0, Math.min(P.length - 1, Math.floor(u)));
  if (i >= P.length - 1) return { ...P[P.length - 1] };
  const t = u - i;
  return { x: P[i].x + (P[i + 1].x - P[i].x) * t, y: P[i].y + (P[i + 1].y - P[i].y) * t };
}

/**
 * A, B : polylignes ouvertes de même longueur N (le premier et le dernier point sont des points fixes).
 * anchors : [{ a, b }] indices fractionnaires strictement entre 0 et N-1, croissants en a et en b.
 * Retourne { A, B, at } : nouvelles polylignes de même longueur, at[j] = indice de l'ancre j.
 */
export function syncProfiles(A, B, anchors) {
  const N = A.length;
  const full = [{ a: 0, b: 0 }, ...anchors, { a: N - 1, b: N - 1 }];
  const outA = [], outB = [], at = [];
  for (let s = 0; s < full.length - 1; s++) {
    const { a: a0, b: b0 } = full[s], { a: a1, b: b1 } = full[s + 1];
    // paramètre t ∈ [0, 1] de la section : sommets de A et de B, plus les deux ancres
    const ts = [0, 1];
    for (let i = Math.ceil(a0); i <= Math.floor(a1); i++) if (a1 > a0) ts.push((i - a0) / (a1 - a0));
    for (let j = Math.ceil(b0); j <= Math.floor(b1); j++) if (b1 > b0) ts.push((j - b0) / (b1 - b0));
    ts.sort((x, y) => x - y);
    const uniq = ts.filter((t, k) => t >= 0 && t <= 1 && (k === 0 || t - ts[k - 1] > 1e-9));
    if (s > 0) { at.push(outA.length - 1); uniq.shift(); } // l'ancre est déjà le dernier point de la section précédente
    for (const t of uniq) {
      outA.push(pointAt(A, a0 + (a1 - a0) * t));
      outB.push(pointAt(B, b0 + (b1 - b0) * t));
    }
  }
  return { A: outA, B: outB, at };
}

/**
 * Où une verticale x = cx coupe la polyligne P (segments k -> k+1) : le point le plus haut (side 'up')
 * ou le plus bas ('down'). Retourne { u, p } (indice fractionnaire, point) ou null.
 */
export function verticalHit(P, cx, side) {
  let best = null;
  for (let k = 0; k < P.length - 1; k++) {
    const p = P[k], q = P[k + 1];
    const d0 = p.x - cx, d1 = q.x - cx;
    if (d0 === 0 && d1 === 0) continue;          // segment vertical sur la ligne : ses extrémités comptent ailleurs
    if (d0 * d1 > 0) continue;
    const t = d0 === d1 ? 0 : d0 / (d0 - d1);
    const y = p.y + (q.y - p.y) * t;
    if (!best || (side === 'up' ? y > best.p.y : y < best.p.y)) best = { u: k + t, p: { x: cx, y } };
  }
  return best;
}
