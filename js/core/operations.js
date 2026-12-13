// Opérations de préparation appliquées aux pièces (sans interface).
import { makePiece, nextColor } from './store.js';
import { transformSpars, mergeSpars } from '../cut/spars.js';
import { transformSync } from '../geometry/sync.js';
import { splitByPlane, sliceAlong } from '../geometry/split.js';
import { splitConnected, mergeMeshes, weldMesh, transformMesh, boundsOfMany, computeBounds, countOpenEdges } from '../geometry/mesh.js';

/** Les morceaux issus d'une coupe gardent l'orientation et le mode de bloc, mais pas le placement. */
function inheritCut(p) {
  return p.cut ? { ...p.cut, place: { x: null, w: null } } : null;
}

export const AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const AXIS_INDEX = { x: 0, y: 1, z: 2 };

const openEdgeCache = new WeakMap();
export function isClosed(mesh) {
  if (!openEdgeCache.has(mesh)) openEdgeCache.set(mesh, countOpenEdges(mesh));
  return openEdgeCache.get(mesh) === 0;
}
const boundsCache = new WeakMap();
export function boundsOf(mesh) {
  if (!boundsCache.has(mesh)) boundsCache.set(mesh, computeBounds(mesh));
  return boundsCache.get(mesh);
}
export function selectionBounds(pieces) {
  return boundsOfMany(pieces.map((p) => p.mesh));
}

/** Normale d'un plan perpendiculaire à `axis`, inclinée de tiltA/tiltB degrés autour des deux autres axes. */
export function planeNormal(axis, tiltA = 0, tiltB = 0) {
  const others = { x: ['y', 'z'], y: ['z', 'x'], z: ['x', 'y'] }[axis];
  let n = AXES[axis].slice();
  n = rotateAbout(n, others[0], tiltA);
  n = rotateAbout(n, others[1], tiltB);
  return n;
}
function rotateAbout(v, axis, deg) {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const [x, y, z] = v;
  if (axis === 'x') return [x, y * c - z * s, y * s + z * c];
  if (axis === 'y') return [x * c + z * s, y, -x * s + z * c];
  return [x * c - y * s, x * s + y * c, z];
}

/** Point du plan : centre de la sélection, coordonnée `pos` sur l'axe. */
export function planePoint(bounds, axis, pos) {
  const p = bounds.center.slice();
  p[AXIS_INDEX[axis]] = pos;
  return p;
}

/** Coupe chaque pièce en deux. Retourne { created, capped }. */
export function cutPieces(pieces, normal, point) {
  const created = [];
  let capped = true;
  for (const p of pieces) {
    const r = splitByPlane(p.mesh, normal, point);
    if (!r.capped) capped = false;
    const parts = [r.below, r.above].filter(Boolean);
    if (parts.length < 2) { created.push(p); continue; } // le plan ne traverse pas la pièce
    parts.forEach((m, i) => created.push(makePiece({ name: `${p.name} · ${i + 1}`, mesh: m, color: i === 0 ? p.color : nextColor(), source: p.source, groupId: p.groupId, cut: inheritCut(p), spars: structuredClone(p.spars || []) })));
  }
  return { created, capped };
}

/** Calcule les positions de coupe pour diviser `size` en tronçons. */
export function divisionCuts(bounds, axis, mode, value) {
  const i = AXIS_INDEX[axis];
  const min = bounds.min[i], len = bounds.size[i];
  let n = mode === 'count' ? Math.max(1, Math.round(value)) : Math.max(1, Math.ceil(len / Math.max(1e-6, value) - 1e-9));
  n = Math.min(n, 200);
  const cuts = [];
  for (let k = 1; k < n; k++) cuts.push(min + (len * k) / n);
  return { cuts, count: n, length: len / n };
}

export function slicePieces(pieces, axis, cuts) {
  const created = [];
  let capped = true;
  for (const p of pieces) {
    const r = sliceAlong(p.mesh, AXES[axis], cuts);
    if (!r.capped) capped = false;
    if (r.pieces.length < 2) { created.push(p); continue; }
    r.pieces.forEach((m, k) => created.push(makePiece({ name: `${p.name} · T${k + 1}`, mesh: m, color: k === 0 ? p.color : nextColor(), source: p.source, groupId: p.groupId, cut: inheritCut(p), spars: structuredClone(p.spars || []) })));
  }
  return { created, capped };
}

export function separatePieces(pieces) {
  const created = [];
  for (const p of pieces) {
    const parts = splitConnected(p.mesh);
    if (parts.length < 2) { created.push(p); continue; }
    parts.forEach((m, k) => created.push(makePiece({ name: `${p.name} · ${k + 1}`, mesh: m, color: k === 0 ? p.color : nextColor(), source: p.source, groupId: p.groupId, cut: inheritCut(p), spars: structuredClone(p.spars || []) })));
  }
  return created;
}

export function mergePieces(pieces, name) {
  const mesh = weldMesh(mergeMeshes(pieces.map((p) => p.mesh)), 1e-4);
  return makePiece({ name: name || pieces[0].name, mesh, color: pieces[0].color, source: pieces[0].source, groupId: pieces[0].groupId, cut: inheritCut(pieces[0]), spars: mergeSpars(pieces.map((p) => p.spars)) });
}

/** Matrice 4x4 column-major de rotation de `deg` autour de `axis`, centrée sur `c`. */
export function rotationMatrix(axis, deg, c) {
  const a = (deg * Math.PI) / 180, co = Math.round(Math.cos(a) * 1e12) / 1e12, si = Math.round(Math.sin(a) * 1e12) / 1e12;
  let r;
  if (axis === 'x') r = [1, 0, 0, 0, co, si, 0, -si, co];
  else if (axis === 'y') r = [co, 0, -si, 0, 1, 0, si, 0, co];
  else r = [co, si, 0, -si, co, 0, 0, 0, 1];
  return affine(r, c);
}
export function mirrorMatrix(axis, c) {
  const r = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  r[AXIS_INDEX[axis] * 4] = -1;
  return affine(r, c);
}
function affine(r, c) {
  // x' = R (x - c) + c ; r est column-major 3x3
  const t = [
    c[0] - (r[0] * c[0] + r[3] * c[1] + r[6] * c[2]),
    c[1] - (r[1] * c[0] + r[4] * c[1] + r[7] * c[2]),
    c[2] - (r[2] * c[0] + r[5] * c[1] + r[8] * c[2]),
  ];
  return [r[0], r[1], r[2], 0, r[3], r[4], r[5], 0, r[6], r[7], r[8], 0, t[0], t[1], t[2], 1];
}
export function translationMatrix(d) {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, d[0], d[1], d[2], 1];
}

export function transformPieces(pieces, m) {
  return pieces.map((p) => ({ ...p, mesh: transformMesh(p.mesh, m), spars: transformSpars(p.spars, m), sync: transformSync(p.sync, m) }));
}

export function mirrorCopies(pieces, axis) {
  const b = selectionBounds(pieces);
  const m = mirrorMatrix(axis, b.center);
  // La copie est décalée pour ne pas se superposer à l'original
  const shift = [0, 0, 0];
  shift[AXIS_INDEX[axis]] = b.size[AXIS_INDEX[axis]] + Math.max(20, b.size[AXIS_INDEX[axis]] * 0.1);
  const t = translationMatrix(shift);
  const ids = new Map(); // une même clé sur plusieurs morceaux reste une seule clé (nouvel identifiant commun)
  return pieces.map((p) => makePiece({
    name: `${p.name} (miroir)`,
    mesh: transformMesh(transformMesh(p.mesh, m), t),
    color: nextColor(),
    source: p.source,
    groupId: p.groupId,
    spars: transformSpars(transformSpars(p.spars, m, ids), t), // le miroir de la clé suit le miroir de l'aile
    sync: transformSync(transformSync(p.sync, m), t)
  }));
}
