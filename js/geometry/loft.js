// Création d'un volume réglé (loft) entre deux profils 2D.
// Le profil A est placé à z = 0, le profil B à z = longueur.
// C'est exactement le type de surface que produit une découpe au fil chaud 4 axes.
import { ShapeUtils, Vector2 } from 'three';
import { signedArea } from './curves.js';
import { signedVolume, flipWinding } from './mesh.js';

/**
 * Met le profil dans le sens trigo et le découpe en deux demi-contours : du bord de fuite au bord
 * d'attaque (dessus), puis retour (dessous).
 * @returns {{upper, lower, LE, TE}}  LE, TE : points du bord d'attaque et du bord de fuite
 */
function analyse(pts) {
  const p = pts.map((q) => ({ x: q.x, y: q.y }));
  if (signedArea(p) < 0) p.reverse();
  // Bords d'attaque / de fuite : x mini / maxi. En cas d'égalité (côté vertical d'un rectangle…),
  // on prend le point le plus bas : le choix ne dépend pas de l'ordre des points, donc deux
  // profils de même forme sont découpés au même endroit.
  let minX = Infinity, maxX = -Infinity;
  for (const q of p) {
    minX = Math.min(minX, q.x);
    maxX = Math.max(maxX, q.x);
  }
  const eps = 1e-6 * Math.max(1, maxX - minX);
  let le = -1, te = -1;
  for (let i = 0; i < p.length; i++) {
    if (p[i].x <= minX + eps && (le < 0 || p[i].y < p[le].y)) le = i;
    if (p[i].x >= maxX - eps && (te < 0 || p[i].y < p[te].y)) te = i;
  }
  return { upper: walk(p, te, le), lower: walk(p, le, te), LE: { ...p[le] }, TE: { ...p[te] } };
}

/**
 * Prépare deux profils pour un loft : mêmes nombres de points, en correspondance.
 * Chaque demi-contour est échantillonné aux mêmes abscisses curvilignes relatives :
 * `count` points réguliers + tous les sommets d'origine des deux profils (les angles vifs sont conservés).
 * @param {Array} ptsA
 * @param {Array} ptsB
 * @param {object} [options]
 * @param {number} [options.count]  nombre de points réguliers par profil
 * @param {'le'|'te'|'none'} [options.align]  point de chaque profil mis à l'origine (voir place)
 * @param {boolean} [options.alignLeadingEdge]  ancienne écriture de align : true = 'le', false = 'none'
 * @param {number} [options.scaleA]
 * @param {number} [options.scaleB]
 * @param {number} [options.twistB]  vrillage du profil B (°)
 * @returns {{A: {pts, chord}, B: {pts, chord}}}
 */
export function prepareProfiles(ptsA, ptsB, {
  count = 200,
  alignLeadingEdge = true,
  align = alignLeadingEdge ? 'le' : 'none',
  scaleA = 1,
  scaleB = 1,
  twistB = 0,
} = {}) {
  const a = analyse(ptsA), b = analyse(ptsB);
  const half = Math.max(8, Math.round(count / 2) + 1);
  // Les deux demi-contours sont échantillonnés aux mêmes abscisses relatives
  const sampleHalf = (ha, hb) => {
    const params = new Set();
    for (let k = 0; k < half; k++) params.add(k / (half - 1));
    for (const t of vertexParams(ha)) params.add(t);
    for (const t of vertexParams(hb)) params.add(t);
    const ts = [...params]
      .sort((x, y) => x - y)
      .filter((t, i, sorted) => i === 0 || t - sorted[i - 1] > 1e-7); // sans doublon
    return [sampleAt(ha, ts), sampleAt(hb, ts)];
  };
  const [ua, ub] = sampleHalf(a.upper, b.upper);
  const [la, lb] = sampleHalf(a.lower, b.lower);
  return {
    A: place(ua.concat(la.slice(1, -1)), a, { align, scale: scaleA, twistDeg: 0 }),
    B: place(ub.concat(lb.slice(1, -1)), b, { align, scale: scaleB, twistDeg: twistB }),
  };
}

/** Variante pour un seul profil (rééchantillonnage régulier). */
export function prepareProfile(pts, {
  count = 200,
  alignLeadingEdge = true,
  align = alignLeadingEdge ? 'le' : 'none',
  scale = 1,
  twistDeg = 0,
} = {}) {
  const a = analyse(pts);
  const half = Math.max(8, Math.round(count / 2) + 1);
  const out = resample(a.upper, half).concat(resample(a.lower, half).slice(1, -1));
  return place(out, a, { align, scale, twistDeg });
}

/**
 * Mise en place : bord de référence à l'origine, échelle, vrillage autour de 25 % de corde.
 * align : 'le' bord d'attaque à l'origine, 'te' bord de fuite à l'origine (la flèche et le dièdre
 * sont alors mesurés au bord de fuite), 'none' position du fichier.
 */
function place(pts, { LE, TE }, { align, scale, twistDeg }) {
  const chord = TE.x - LE.x;
  const ref = align === 'te' ? TE : align === 'le' ? LE : { x: 0, y: 0 };
  const ox = ref.x, oy = ref.y;
  let out = pts.map((q) => ({ x: (q.x - ox) * scale, y: (q.y - oy) * scale }));
  if (twistDeg) {
    const pivot = { x: ((LE.x - ox) + chord * 0.25) * scale, y: (LE.y - oy) * scale };
    const ang = (-twistDeg * Math.PI) / 180; // positif = bord d'attaque vers le haut
    const c = Math.cos(ang), s = Math.sin(ang);
    out = out.map((q) => {
      const x = q.x - pivot.x, y = q.y - pivot.y;
      return { x: pivot.x + x * c - y * s, y: pivot.y + x * s + y * c };
    });
  }
  return { pts: out, chord: chord * scale };
}

/** Longueur cumulée de la polyligne à chacun de ses points. */
function cumulative(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  }
  return cum;
}

/** Abscisse curviligne relative (0..1) de chaque point. */
function vertexParams(pts) {
  const cum = cumulative(pts);
  const total = cum[cum.length - 1] || 1;
  return cum.map((c) => c / total);
}

/** Points aux abscisses curvilignes relatives `ts` (0..1). */
function sampleAt(pts, ts) {
  const cum = cumulative(pts);
  const total = cum[cum.length - 1];
  if (!total) return ts.map(() => ({ ...pts[0] }));
  const out = [];
  let j = 0;
  for (const t of ts) {
    const d = t * total;
    while (j < cum.length - 2 && cum[j + 1] < d) j++;
    const seg = cum[j + 1] - cum[j] || 1;
    const u = Math.min(1, Math.max(0, (d - cum[j]) / seg));
    out.push({ x: pts[j].x + (pts[j + 1].x - pts[j].x) * u, y: pts[j].y + (pts[j + 1].y - pts[j].y) * u });
  }
  return out;
}

/** Points du contour fermé p, de l'indice `from` à l'indice `to` compris, dans le sens du contour. */
function walk(p, from, to) {
  const out = [];
  let i = from;
  for (let guard = 0; guard <= p.length; guard++) {
    out.push(p[i]);
    if (i === to) break;
    i = (i + 1) % p.length;
  }
  return out;
}

/** Rééchantillonne une polyligne ouverte en `n` points équidistants (extrémités conservées). */
export function resample(pts, n) {
  const cum = cumulative(pts);
  const total = cum[cum.length - 1];
  if (total === 0) return Array.from({ length: n }, () => ({ ...pts[0] }));
  const out = [];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const d = (total * k) / (n - 1);
    while (j < cum.length - 2 && cum[j + 1] < d) j++;
    const seg = cum[j + 1] - cum[j] || 1;
    const t = Math.min(1, Math.max(0, (d - cum[j]) / seg));
    out.push({ x: pts[j].x + (pts[j + 1].x - pts[j].x) * t, y: pts[j].y + (pts[j + 1].y - pts[j].y) * t });
  }
  return out;
}

/**
 * Construit le maillage fermé du volume.
 * a, b : profils préparés (même nombre de points). length : écartement en mm.
 * offset : { x: flèche, y: dièdre } appliqué au profil B.
 */
export function loftProfiles(a, b, length, offset = { x: 0, y: 0 }) {
  const n = a.length;
  if (b.length !== n) throw new Error('Les deux profils doivent avoir le même nombre de points.');
  const positions = new Float64Array(n * 2 * 3);
  for (let i = 0; i < n; i++) {
    positions.set([a[i].x, a[i].y, 0], i * 3);
    positions.set([b[i].x + offset.x, b[i].y + offset.y, length], (n + i) * 3);
  }
  // Flancs : deux triangles par quadrilatère entre points voisins des deux profils
  const idx = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    idx.push(i, j, n + j, i, n + j, n + i);
  }
  // Bouchons : chaque profil est triangulé séparément, face A vers -z, face B vers +z
  const cap = (pts, base, wantUp) => {
    for (const f of ShapeUtils.triangulateShape(pts.map((q) => new Vector2(q.x, q.y)), [])) {
      const [p0, p1, p2] = [pts[f[0]], pts[f[1]], pts[f[2]]];
      const nz = (p1.x - p0.x) * (p2.y - p0.y) - (p1.y - p0.y) * (p2.x - p0.x);
      if ((nz > 0) === wantUp) idx.push(base + f[0], base + f[1], base + f[2]);
      else idx.push(base + f[0], base + f[2], base + f[1]);
    }
  };
  cap(a, 0, false);
  cap(b, n, true);
  let mesh = { positions, indices: Uint32Array.from(idx) };
  if (signedVolume(mesh) < 0) mesh = flipWinding(mesh);
  return mesh;
}
