// Découpe d'un maillage fermé par un plan, avec bouchage (cap) des deux moitiés.
import { ShapeUtils, Vector2 } from 'three';
import { computeBounds, compactMesh } from './mesh.js';

/**
 * Coupe `mesh` par le plan { normal, point }.
 * Retourne { above, below, capped } : `above` est le côté vers lequel pointe la normale.
 * `above`/`below` valent null si vides. `capped` est false si le bouchage n'a pas pu être fermé.
 */
export function splitByPlane(mesh, normal, point) {
  const n = normalize(normal);
  const d = n[0] * point[0] + n[1] * point[1] + n[2] * point[2];
  const P = mesh.positions, I = mesh.indices;
  const nv0 = P.length / 3; // nombre de sommets d'origine

  // Un sommet à moins de eps du plan est considéré dessus
  const b = computeBounds(mesh);
  const diag = Math.hypot(b.size[0], b.size[1], b.size[2]) || 1;
  const eps = diag * 1e-9;

  const pos = Array.from(P); // sommets d'origine, puis points de coupe ajoutés
  const onPlane = [];
  const s = new Float64Array(nv0); // distance signée de chaque sommet au plan
  for (let i = 0; i < nv0; i++) {
    let v = n[0] * P[i * 3] + n[1] * P[i * 3 + 1] + n[2] * P[i * 3 + 2] - d;
    if (Math.abs(v) <= eps) v = 0;
    s[i] = v;
    onPlane[i] = v === 0;
  }
  const sign = (i) => (i < nv0 ? Math.sign(s[i]) : 0);

  // Point de coupe de l'arête (a, c), créé une seule fois par arête
  const edgeCache = new Map();
  const cut = (a, c) => {
    const lo = Math.min(a, c), hi = Math.max(a, c);
    const key = lo * nv0 + hi;
    let id = edgeCache.get(key);
    if (id !== undefined) return id;
    const t = s[lo] / (s[lo] - s[hi]);
    id = pos.length / 3;
    pos.push(
      P[lo * 3] + (P[hi * 3] - P[lo * 3]) * t,
      P[lo * 3 + 1] + (P[hi * 3 + 1] - P[lo * 3 + 1]) * t,
      P[lo * 3 + 2] + (P[hi * 3 + 2] - P[lo * 3 + 2]) * t,
    );
    onPlane[id] = true;
    edgeCache.set(key, id);
    return id;
  };

  const up = [], down = []; // triangles de chaque côté du plan
  const push = (side, a, c, e) => (side > 0 ? up : down).push(a, c, e);

  for (let t = 0; t < I.length; t += 3) {
    let v = [I[t], I[t + 1], I[t + 2]];
    let sg = v.map(sign);
    // Permutation circulaire des sommets : l'orientation du triangle est conservée
    const rotate = () => {
      v = [v[1], v[2], v[0]];
      sg = [sg[1], sg[2], sg[0]];
    };
    if (!sg.includes(1)) {
      down.push(v[0], v[1], v[2]);
      continue;
    }
    if (!sg.includes(-1)) {
      up.push(v[0], v[1], v[2]);
      continue;
    }

    // Le triangle traverse le plan
    const zeros = sg.filter((x) => x === 0).length;
    if (zeros === 1) {
      // Un sommet sur le plan (mis en premier) : l'arête opposée est coupée, deux triangles
      while (sg[0] !== 0) rotate();
      const m = cut(v[1], v[2]);
      push(sg[1], v[0], v[1], m);
      push(sg[2], v[0], m, v[2]);
    } else {
      // Un sommet seul de son côté (mis en premier) : un triangle pour lui, deux pour le côté opposé
      while (!(sg[0] !== sg[1] && sg[0] !== sg[2])) rotate();
      const m1 = cut(v[0], v[1]);
      const m2 = cut(v[0], v[2]);
      push(sg[0], v[0], m1, m2);
      push(sg[1], m1, v[1], v[2]);
      push(sg[1], m1, v[2], m2);
    }
  }

  let capped = true;
  const finish = (tris, capNormalSign) => {
    if (tris.length === 0) return null;
    const cap = buildCap(pos, tris, onPlane, n, capNormalSign);
    if (!cap.ok) capped = false;
    return compactMesh(pos, tris.concat(cap.tris));
  };

  // La face de coupe de la moitié "au-dessus" regarde vers -n, celle du dessous vers +n.
  const above = finish(up, -1);
  const below = finish(down, +1);
  return { above, below, capped };
}

function normalize(v) {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

/**
 * Bouche les trous situés dans le plan de coupe.
 * @param {number[]} pos  positions de tous les sommets
 * @param {number[]} tris  triangles d'une moitié
 * @param {boolean[]} onPlane  sommets situés sur le plan
 * @param {number[]} n  normale du plan
 * @param {number} normalSign  côté vers lequel le bouchon regarde (+1 : vers n, -1 : vers -n)
 * @returns {{ok: boolean, tris: number[]}}  ok faux si un contour n'a pas pu être fermé ou triangulé
 */
function buildCap(pos, tris, onPlane, n, normalSign) {
  const next = openEdgesOnPlane(tris, onPlane);
  if (next.size === 0) return { ok: true, tris: [] };
  const chained = chainEdges(next);
  if (chained.loops.length === 0) return { ok: false, tris: [] };
  let ok = chained.ok;

  // Repère 2D dans le plan
  const u = perpendicular(n);
  const w = cross(n, u);
  const to2D = (i) => new Vector2(
    pos[i * 3] * u[0] + pos[i * 3 + 1] * u[1] + pos[i * 3 + 2] * u[2],
    pos[i * 3] * w[0] + pos[i * 3 + 1] * w[1] + pos[i * 3 + 2] * w[2],
  );
  const polys = chained.loops
    .map((loop) => {
      const pts = loop.map(to2D);
      return { loop, pts, area: Math.abs(ShapeUtils.area(pts)) };
    })
    .filter((p) => p.area > 1e-12)
    .sort((a, b) => b.area - a.area);
  nestPolygons(polys);

  const out = [];
  for (let i = 0; i < polys.length; i++) {
    if (polys[i].depth % 2 !== 0) continue; // un trou : triangulé avec le contour qui le contient
    const holes = polys.filter((p) => p.parent === i);
    const contourPts = polys[i].pts.slice();
    const holePts = holes.map((h) => h.pts.slice());
    const ids = polys[i].loop.concat(...holes.map((h) => h.loop));
    let faces;
    try {
      faces = ShapeUtils.triangulateShape(contourPts, holePts);
    } catch {
      ok = false;
      continue;
    }
    for (const f of faces) {
      const a = ids[f[0]];
      let b = ids[f[1]], c = ids[f[2]];
      const normal = triNormal(pos, a, b, c);
      const facing = (normal[0] * n[0] + normal[1] * n[1] + normal[2] * n[2]) * normalSign;
      if (facing < 0) [b, c] = [c, b];
      out.push(a, b, c);
    }
  }
  return { ok, tris: out };
}

/**
 * Arêtes de bord (présentes dans un seul triangle) dont les deux sommets sont sur le plan.
 * @returns {Map<number, number[]>}  sommet de départ -> sommets d'arrivée
 */
function openEdgesOnPlane(tris, onPlane) {
  const count = new Map();
  const keyOf = (a, b) => (a < b ? a + ',' + b : b + ',' + a);
  for (let t = 0; t < tris.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const k = keyOf(tris[t + e], tris[t + (e + 1) % 3]);
      count.set(k, (count.get(k) || 0) + 1);
    }
  }
  const next = new Map();
  for (let t = 0; t < tris.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = tris[t + e], b = tris[t + (e + 1) % 3];
      if (count.get(keyOf(a, b)) !== 1) continue;
      if (!onPlane[a] || !onPlane[b]) continue;
      if (!next.has(a)) next.set(a, []);
      next.get(a).push(b);
    }
  }
  return next;
}

/**
 * Assemble les arêtes en contours fermés (les arêtes de `next` sont consommées).
 * @returns {{loops: number[][], ok: boolean}}  ok faux si une chaîne ne se referme pas
 */
function chainEdges(next) {
  const loops = [];
  let ok = true;
  for (const start of Array.from(next.keys())) {
    while (next.get(start) && next.get(start).length) {
      const loop = [start];
      let cur = next.get(start).pop();
      let guard = 0;
      while (cur !== start && guard++ < 1e7) {
        loop.push(cur);
        const outs = next.get(cur);
        if (!outs || outs.length === 0) {
          ok = false;
          break;
        }
        cur = outs.pop();
      }
      if (cur === start && loop.length >= 3) loops.push(loop);
    }
  }
  return { loops, ok };
}

/**
 * Imbrication des contours, triés du plus grand au plus petit : chacun reçoit `parent` (indice du
 * plus petit contour qui le contient, -1 sinon) et `depth` (pair = contour extérieur, impair = trou).
 */
function nestPolygons(polys) {
  for (let i = 0; i < polys.length; i++) {
    polys[i].parent = -1;
    polys[i].depth = 0;
    for (let j = i - 1; j >= 0; j--) {
      if (pointInPolygon(polys[i].pts[0], polys[j].pts)) {
        polys[i].parent = j;
        polys[i].depth = polys[j].depth + 1;
        break;
      }
    }
  }
}

/** Vecteur unitaire perpendiculaire à n. */
function perpendicular(n) {
  const a = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return normalize(cross(n, a));
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Normale (non normalisée) du triangle a, b, c. */
function triNormal(p, a, b, c) {
  const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
  const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

/** Vrai si le point est dans le polygone (règle pair-impair). */
export function pointInPolygon(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y;
    const crosses = (yi > pt.y) !== (yj > pt.y) && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

/**
 * Coupe successivement un maillage en tranches le long d'un axe.
 * `cuts` : positions le long de `normal`.
 * Retourne { pieces, capped } : les tranches non vides, et capped faux si un bouchage a échoué.
 */
export function sliceAlong(mesh, normal, cuts) {
  const n = normalize(normal);
  const sorted = [...cuts].sort((a, b) => a - b);
  const pieces = [];
  let rest = mesh;
  let capped = true;
  for (const c of sorted) {
    if (!rest) break;
    const r = splitByPlane(rest, n, [n[0] * c, n[1] * c, n[2] * c]);
    if (!r.capped) capped = false;
    if (r.below) pieces.push(r.below);
    rest = r.above;
  }
  if (rest) pieces.push(rest);
  return { pieces, capped };
}
