// Points de synchronisation entre deux profils parcourus ensemble (fil 4 axes).
//
// Les deux profils A et B sont parcourus en même temps : le point k de A est coupé en même temps que
// le point k de B. Un point de synchronisation impose qu'une position donnée sur A (indice fractionnaire
// a) soit atteinte en même temps qu'une position sur B (b). Exemples : l'aplomb d'une clé d'aile sur
// l'emplanture et sur le saumon, ou les angles et repères d'un couple de fuselage rond d'un côté et
// carré de l'autre.
//
// Entre deux points de synchronisation, la correspondance est linéaire (en indice, ou en longueur de
// contour) ; tous les sommets d'origine des deux profils sont conservés (aucun angle n'est arrondi).
import { applyPoint } from './matrix.js';

/** Point d'une polyligne à l'indice fractionnaire u. */
export function pointAt(P, u) {
  const i = Math.max(0, Math.min(P.length - 1, Math.floor(u)));
  if (i >= P.length - 1) return { ...P[P.length - 1] };
  const t = u - i;
  return { x: P[i].x + (P[i + 1].x - P[i].x) * t, y: P[i].y + (P[i + 1].y - P[i].y) * t };
}

/**
 * Paramétrage d'un tronçon [u0, u1] d'une polyligne : ts = paramètres (0..1) des sommets intérieurs,
 * at(t) = indice fractionnaire. byLength : paramètre = longueur parcourue (sinon : indice).
 */
function sectionMap(P, u0, u1, byLength) {
  // Indices du début, des sommets strictement à l'intérieur, et de la fin du tronçon
  const us = [u0];
  for (let i = Math.floor(u0) + 1; i < u1 - 1e-9; i++) {
    if (i > u0 + 1e-9) us.push(i);
  }
  us.push(u1);
  let cum = null, total = 0;
  if (byLength) {
    cum = [0];
    for (let k = 1; k < us.length; k++) {
      const p = pointAt(P, us[k - 1]), q = pointAt(P, us[k]);
      cum.push(cum[k - 1] + Math.hypot(q.x - p.x, q.y - p.y));
    }
    total = cum[cum.length - 1];
  }
  if (!byLength || total < 1e-9) {
    const span = u1 - u0;
    return { ts: span > 0 ? us.map((u) => (u - u0) / span) : [0, 1], at: (t) => u0 + span * t };
  }
  const ts = cum.map((c) => c / total);
  return {
    ts,
    at: (t) => {
      let k = 1;
      while (k < ts.length - 1 && ts[k] < t) k++;
      const d = ts[k] - ts[k - 1];
      const f = d > 0 ? (t - ts[k - 1]) / d : 0;
      return us[k - 1] + (us[k] - us[k - 1]) * Math.max(0, Math.min(1, f));
    },
  };
}

/**
 * A, B : polylignes ouvertes (le premier et le dernier point de chacune sont des points fixes).
 * anchors : [{ a, b }] indices fractionnaires strictement à l'intérieur, croissants en a et en b.
 * byLength : entre deux ancres, avance proportionnelle à la longueur parcourue (sinon : à l'indice).
 * Retourne { A, B, at } : nouvelles polylignes de même longueur, at[j] = indice de l'ancre j.
 */
export function syncProfiles(A, B, anchors, { byLength = false } = {}) {
  const full = [{ a: 0, b: 0 }, ...anchors, { a: A.length - 1, b: B.length - 1 }];
  const outA = [], outB = [], at = [];
  for (let s = 0; s < full.length - 1; s++) {
    const { a: a0, b: b0 } = full[s], { a: a1, b: b1 } = full[s + 1];
    const ma = sectionMap(A, a0, a1, byLength), mb = sectionMap(B, b0, b1, byLength);
    const ts = [...ma.ts, ...mb.ts, 0, 1].sort((x, y) => x - y);
    const uniq = ts.filter((t, k) => t >= 0 && t <= 1 && (k === 0 || t - ts[k - 1] > 1e-9));
    if (s > 0) {
      // L'ancre est déjà le dernier point de la section précédente
      at.push(outA.length - 1);
      uniq.shift();
    }
    for (const t of uniq) {
      outA.push(pointAt(A, ma.at(t)));
      outB.push(pointAt(B, mb.at(t)));
    }
  }
  return { A: outA, B: outB, at };
}

/** Ouvre une boucle fermée au point d'indice fractionnaire u0 : polyligne qui part de u0 et y revient. */
function openAt(P, u0) {
  const N = P.length;
  const start = pointAt([...P, P[0]], u0);
  const out = [start];
  const f = u0 - Math.floor(u0); // position de u0 sur son segment
  for (let k = 1; k <= N; k++) {
    const idx = Math.floor(u0) + k;
    if (idx - u0 > 1e-9 && idx < u0 + N - 1e-9) out.push(P[idx % N]);
  }
  out.push({ ...start });
  // Indice dans la polyligne ouverte d'une position u de la boucle. Si u0 tombe au milieu d'un
  // segment, ce segment est partagé entre le début et la fin de la polyligne ouverte.
  const remap = (u) => {
    const r = (((u - u0) % N) + N) % N; // distance (en indices) depuis u0, dans le sens de la boucle
    if (f < 1e-9) return r;
    if (r < 1 - f) return r / (1 - f);
    if (r > N - f) return N + (r - (N - f)) / f;
    return 1 + (r - (1 - f));
  };
  return { pts: out, remap };
}

/**
 * Synchronise deux boucles fermées de même sens. pairs : [{ a, b }] indices fractionnaires dans [0, N).
 * Retourne { A, B, at } (boucles fermées, at = indices des paires dans l'ordre donné) ou { error }.
 */
export function syncLoops(A, B, pairs, { byLength = true } = {}) {
  if (!pairs.length) return { A, B, at: [] };
  const order = pairs.map((p, i) => ({ ...p, i })).sort((x, y) => x.a - y.a);
  const first = order[0];
  const oa = openAt(A, first.a), ob = openAt(B, first.b);
  const rest = order.slice(1).map((p) => ({ a: oa.remap(p.a), b: ob.remap(p.b), i: p.i }));
  rest.sort((x, y) => x.a - y.a);
  const endA = oa.pts.length - 1, endB = ob.pts.length - 1;
  // Les points doivent se suivre dans le même ordre sur les deux boucles, sans se confondre
  for (let k = 0; k < rest.length; k++) {
    const prevA = k ? rest[k - 1].a : -Infinity, prevB = k ? rest[k - 1].b : 0;
    const { a, b } = rest[k];
    const valid = a >= 1e-6 && a <= endA - 1e-6 && a > prevA + 1e-6 && b > prevB + 1e-6 && b <= endB - 1e-6;
    if (!valid) {
      return { error: 'Les points de synchronisation se croisent ou se confondent : ils doivent se suivre dans le même ordre sur les deux profils.' };
    }
  }
  const r = syncProfiles(oa.pts, ob.pts, rest, { byLength });
  const at = new Array(pairs.length);
  at[first.i] = 0;
  rest.forEach((p, k) => {
    at[p.i] = r.at[k];
  });
  return { A: r.A.slice(0, -1), B: r.B.slice(0, -1), at };
}

/** Point le plus proche d'une boucle fermée : { u (indice fractionnaire), p, d }. */
export function nearestOnLoop(P, q) {
  let best = { u: 0, p: { ...P[0] }, d: Infinity };
  const N = P.length;
  for (let k = 0; k < N; k++) {
    const a = P[k], b = P[(k + 1) % N];
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / l2)) : 0;
    const p = { x: a.x + dx * t, y: a.y + dy * t };
    const d = Math.hypot(q.x - p.x, q.y - p.y);
    if (d < best.d) best = { u: (k + t) % N, p, d };
  }
  return best;
}

/** Longueur de chaque segment d'une boucle fermée (le dernier referme sur le premier point). */
function segmentLengths(P) {
  return P.map((a, k) => {
    const b = P[(k + 1) % P.length];
    return Math.hypot(b.x - a.x, b.y - a.y);
  });
}

/** Longueur parcourue relative (0..1) à la position u (indice fractionnaire) d'une boucle fermée. */
export function loopFraction(P, u) {
  const lengths = segmentLengths(P);
  let total = 0, upto = 0;
  for (let k = 0; k < P.length; k++) {
    if (k < Math.floor(u)) upto += lengths[k];
    else if (k === Math.floor(u)) upto += lengths[k] * (u - k);
    total += lengths[k];
  }
  return total > 0 ? upto / total : 0;
}

/** Inverse de loopFraction : position { u, p } de la boucle à la longueur relative t. */
export function loopAtFraction(P, t) {
  const N = P.length;
  const lengths = segmentLengths(P);
  let total = 0;
  for (const length of lengths) total += length;
  let remaining = (((t % 1) + 1) % 1) * total;
  for (let k = 0; k < N; k++) {
    if (remaining <= lengths[k] || k === N - 1) {
      const f = lengths[k] > 0 ? Math.min(1, remaining / lengths[k]) : 0;
      return { u: k + f, p: pointAt([...P, P[0]], k + f) };
    }
    remaining -= lengths[k];
  }
  return { u: 0, p: { ...P[0] } };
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
    if (d0 === 0 && d1 === 0) continue; // segment vertical sur la ligne : ses extrémités comptent ailleurs
    if (d0 * d1 > 0) continue; // segment tout entier d'un côté
    const t = d0 === d1 ? 0 : d0 / (d0 - d1);
    const y = p.y + (q.y - p.y) * t;
    if (!best || (side === 'up' ? y > best.p.y : y < best.p.y)) best = { u: k + t, p: { x: cx, y } };
  }
  return best;
}

// ---------------------------------------------------------------- points de synchro d'une pièce
// piece.sync = [{ a: [x,y,z], b: [x,y,z] }] : un point sur chaque face d'extrémité, en coordonnées du
// modèle (ils suivent la pièce quand on la déplace, la tourne ou la retourne).

/** Les points de synchronisation suivent les transformations de la pièce. */
export function transformSync(sync, m) {
  return (sync || []).map((s) => ({ ...s, a: applyPoint(m, s.a), b: applyPoint(m, s.b) }));
}
