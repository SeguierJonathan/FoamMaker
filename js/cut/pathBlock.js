// Trajectoire du fil pour un bloc de plusieurs pièces (page Mise en bloc), en un seul cycle de chauffe.
//
// Les pièces sont coupées dans l'ordre choisi (par défaut du haut vers le bas). Pour chacune, le fil :
//   1. va, tendu droit (les deux chariots ensemble), jusqu'au-dessus de la pièce en passant entre les
//      autres pièces : plus court chemin autour de leurs encombrements élargis (graphe de visibilité) ;
//   2. se place au-dessus du point d'entrée (choisi, sinon le bord d'attaque d'un profil d'aile, sinon le
//      point le plus haut du profil), descend et rejoint le contour par un arc tangent (pathLead.js) ;
//   3. fait le tour de la pièce (avec les fentes et trous des clés d'aile), le quitte par un second arc
//      tangent, remonte et se remet droit.
// Départ et arrivée devant le bloc, à la hauteur de la première et de la dernière pièce.
// Le fil ne traverse ainsi que de la chute : les pièces restent entières.
//
// Repère : x = X machine, w = le long du fil, y = hauteur (Y machine).
import { silhouetteLoop } from '../geometry/section.js';
import { round, frNumber } from '../core/format.js';
import { kerfAt } from './materials.js';
import { failedPath } from './pathResult.js';
import { readEndProfiles, applyKerf } from './pathProfiles.js';
import { WireRecorder } from './wireRecorder.js';
import { cutSettings } from './job.js';
import { resolveTubes, planHoles } from './spars.js';
import { travelOrder, findSlots, syncSlots, contourPoints } from './pathContour.js';
import { entryIndex, entryInfo, leadArcs, crossesPair, openCount } from './pathLead.js';

const EPS = 1e-6;

/**
 * @param {object} job  bloc posé sur la machine (layoutBlock, cut/blocks.js)
 * @param {object} machine
 * @param {object} material
 * @param {Function} timed  mesure d'une étape (journal de rapidité)
 * @returns {import('./pathResult.js').WirePath}  avec en plus `loops` : profils de chaque pièce et image
 *   où elle est finie (vues en bout de la simulation)
 */
export function buildBlockPath(job, machine, material, timed = (name, fn) => fn()) {
  const checks = [];
  const block = job.block;
  if (!job.items.length) return failedPath('Le bloc est vide.', 'block', 'block', '');
  const feed = Math.min(material.feed, machine.feed.rapid);
  const kerf = round(kerfAt(material, feed), 3);

  // ---------------------------------------------------------------- 1. profils de chaque pièce
  const parts = [];
  for (const index of job.order) {
    const item = job.items[index];
    const part = pieceProfiles(item, machine, { material, kerf, feed, timed, checks });
    if (!part) return failedPath(`Impossible de lire le contour de « ${item.piece.name} ».`, 'block', 'block', '');
    parts.push(part);
  }

  // ---------------------------------------------------------------- 2. passages entre les pièces
  const lead = Math.max(2, job.cut.path.lead ?? 10);
  const gap = job.cut.gap ?? 10;
  const clearance = Math.max(0.5, Math.min(5, gap * 0.35));
  // Les arcs d'entrée restent dans l'encombrement élargi de la pièce : ils ne gênent pas les voisines
  const radius = Math.min(job.cut.path.arc ?? 0, clearance);
  const region = {
    x0: block.min[0] - lead,
    x1: block.max[0] + lead,
    y0: block.min[2] + 0.5,
    y1: Math.min(machine.travel.y, block.max[2] + 10),
  };
  const obstacles = parts.map((part) => inflate(part.box, clearance));
  const graph = visibilityGraph(obstacles, region);
  // Entrée de chaque pièce et point d'attente au-dessus, sur le bord haut de son encombrement élargi
  for (const [i, part] of parts.entries()) {
    const box = obstacles[i];
    Object.assign(part, entryPath(part, radius, box.y1, checks));
    const [a, b] = part.down[0];
    const x = Math.min(box.x1, Math.max(box.x0, (a.x + b.x) / 2));
    part.above = { x, y: box.y1 };
  }

  // ---------------------------------------------------------------- 3. suite des points
  const points = [];
  // Fil droit : les deux bouts au même point (w : faces de la dernière pièce, pour le calcul des durées)
  let faces = { a: block.min[1], b: block.max[1] };
  const straight = (p) => [{ x: p.x, y: p.y, w: faces.a }, { x: p.x, y: p.y, w: faces.b }];
  let blocked = 0;
  const route = (from, to) => {
    const way = graph.route(from, to);
    if (!way) blocked++;
    for (const p of (way || [from, to]).slice(1)) points.push(straight(p));
  };
  const start = { x: region.x0, y: parts[0].above.y };
  let here = start;
  const loops = [];
  const holes = [];
  for (const part of parts) {
    route(here, part.above);
    faces = { a: part.faces.a, b: part.faces.b };
    points.push(...part.down);
    const contourAt = points.length; // indice du point d'entrée
    points.push(...part.contour.points, ...part.up);
    points.push(straight(part.above));
    loops.push({ A: part.profiles.A, B: part.profiles.B, done: points.length, name: part.item.piece.name });
    for (const hole of part.contour.holes) {
      holes.push({ ...hole, cycle: 0, done: contourAt + hole.done, wA: part.faces.a, wB: part.faces.b });
    }
    here = part.above;
  }
  const exit = { x: region.x0, y: here.y };
  route(here, exit);
  if (blocked) {
    checks.push({ level: 'error', text: `Le fil ne trouve pas de passage entre certaines pièces (${blocked}) : écarte-les ou augmente l’espace entre les pièces.` });
  }

  // ---------------------------------------------------------------- 4. déroulement
  const recorder = new WireRecorder({
    toCarriages: carriageProjector(machine.span),
    wA: block.min[1],
    wB: block.max[1],
    feed,
    rapid: machine.feed.rapid,
    safeY: region.y1,
    preheat: material.preheat || 0,
  });
  const [sa, sb] = straight(start);
  const first = recorder.cycle({ a: sa, b: sb, side: 'front' }, points, null);
  for (const loop of loops) loop.doneAt = first + loop.done;
  for (const hole of holes) hole.doneAt = first + 1 + hole.done;
  recorder.goHome();
  const { frames, cuts } = recorder;
  checks.push(...travelChecks(frames, machine));
  const modes = new Set(parts.map((part) => part.mode));
  checks.push({
    level: 'ok',
    text: `${parts.length} pièce${parts.length > 1 ? 's' : ''} coupée${parts.length > 1 ? 's' : ''} à la suite, du haut vers le bas, sans sortir du bloc (${modes.has('profiles') ? 'profils aux extrémités' : 'silhouette'}${modes.size > 1 ? ' ou silhouette selon la pièce' : ''}).`,
  });

  return {
    mode: 'block', autoMode: 'block', reason: 'plusieurs pièces dans un bloc',
    frames, cuts, cutStart: cuts[0][0], cutEnd: cuts[cuts.length - 1][1],
    holes,
    contour: null,
    loops,
    length: cutLength(frames, cuts), duration: recorder.time, feed: recorder.feed,
    kerf, kerfRange: parts.find((part) => part.kerfRange)?.kerfRange || null,
    checks, faces: { wA: block.min[1], wB: block.max[1] }, material,
    profiles: { A: [], B: [] }, block, span: machine.span,
    ends: null, synced: 0, sweep: null, yaw: 0,
    // Choix du point d'entrée de chaque pièce sur son profil (page Découpe), dans l'ordre de coupe
    entries: parts.map((part) => part.entry).filter(Boolean),
  };
}

/**
 * Profils d'une pièce placée, décalés de la demi-saignée, et trous de ses clés d'aile.
 * @returns {{item, mode, profiles, A, B, holes, faces: {a, b}, box, kerfRange}|null}
 *   A, B : profils décalés (sans point de fermeture), chaque point avec son w ; faces : w des deux faces
 */
function pieceProfiles(item, machine, { material, kerf, feed, timed, checks }) {
  const bounds = item.bounds;
  const tol = Math.max(0.3, 0.002 * Math.max(...bounds.size));
  const wA = bounds.min[1], wB = bounds.max[1];
  const ruled = readEndProfiles(item.mesh, wA, wB, { sync: item.piece.sync || [], frameMatrix: item.matrix, tol, timed, checks: [] });
  const isRuled = !!ruled && ruled.dev <= tol;
  let mode = isRuled || (ruled && ruled.synced) ? 'profiles' : 'silhouette';
  if (mode === 'profiles' && machine.type === '2axes' && ruled.diff > tol) mode = 'silhouette';
  let A, B;
  if (mode === 'profiles') {
    A = ruled.A;
    B = ruled.B;
  } else {
    const silhouette = timed('silhouette', () => silhouetteLoop(item.mesh));
    if (!silhouette) return null;
    A = silhouette.loop;
    B = silhouette.loop;
  }
  const profiles = { A, B };
  const offset = applyKerf(A, B, { material, kerf, feed, mode, timed, checks });
  const n = openCount(offset.A);
  const OA = offset.A.slice(0, n).map((p) => ({ x: p.x, y: p.y, w: wA }));
  const OB = offset.B.slice(0, n).map((p) => ({ x: p.x, y: p.y, w: wB }));

  // Clés d'aile : comme pour une pièce seule (pathWire.js), d'après la position de la pièce dans le bloc
  const notes = [];
  const resolved = resolveTubes({ piece: bounds, matrix: item.matrix, spars: item.piece.spars || [], cut: cutSettings(item.piece) });
  notes.push(...resolved.notes);
  const holes = resolved.tubes.length ? timed('clés d’aile', () => planHoles(resolved.tubes, profiles, kerf, notes)) : [];
  checks.push(...named(item, notes));

  const all = [...OA, ...OB];
  const box = {
    x0: Math.min(...all.map((p) => p.x)), x1: Math.max(...all.map((p) => p.x)),
    y0: Math.min(...all.map((p) => p.y)), y1: Math.max(...all.map((p) => p.y)),
  };
  return { item, mode, profiles, A: OA, B: OB, holes, faces: { a: wA, b: wB }, box, kerfRange: offset.kerfRange };
}

/** Messages d'une pièce du bloc, précédés de son nom. */
const named = (item, notes) => notes.map((note) => ({ ...note, text: `« ${item.piece.name} » : ${note.text}` }));

/**
 * Entrée d'une pièce du bloc : contour ordonné depuis le point d'entrée (choisi dans Préparation, sinon
 * le point le plus haut), avec les fentes des clés d'aile et les arcs tangents, et les descentes
 * verticales depuis le bord haut de son encombrement (yTop).
 * @returns {{contour: {points, holes}, down: Array<[a, b]>, up: Array<[a, b]>}}
 *   down : du point au-dessus de l'entrée jusqu'au contour (exclu) ; up : du contour jusqu'au-dessus
 */
function entryPath(part, radius, yTop, checks) {
  const { A, B, item, faces } = part;
  let top = 0;
  for (let i = 1; i < A.length; i++) if (A[i].y + B[i].y > A[top].y + B[top].y) top = i;
  const attempt = (entry) => {
    const order = travelOrder(A, B, 1, entry);
    let contourA = order.map((i) => A[i]), contourB = order.map((i) => B[i]);
    const notes = [];
    const slots = findSlots(part.holes, contourA, contourB, notes);
    let slotAt = [];
    if (slots.length) {
      const synced = syncSlots(contourA, contourB, slots, { entrySign: 1, measureDeviation: true, timed: (name, fn) => fn(), checks: notes });
      // Les points recalés n'ont plus de w : ceux des faces de la pièce
      contourA = synced.A.map((p) => ({ ...p, w: faces.a }));
      contourB = synced.B.map((p) => ({ ...p, w: faces.b }));
      slotAt = synced.slotAt;
    }
    const contour = contourPoints(contourA, contourB, { slots, slotAt, splitAt: -1, exitX: 0 });
    // Les points des fentes et des trous n'ont pas de w non plus
    contour.points = contour.points.map(([a, b]) => [a.w === undefined ? { ...a, w: faces.a } : a, b.w === undefined ? { ...b, w: faces.b } : b]);
    const arcs = leadArcs(contourA, contourB, radius);
    const entryPair = [contourA[0], contourB[0]];
    const first = arcs ? arcs.into[0] : entryPair;
    const last = arcs ? arcs.out[arcs.out.length - 1] : entryPair;
    const above = (pair) => pair.map((p) => ({ x: p.x, y: yTop, w: p.w }));
    const ok = !crossesPair(above(first), first, contourA, contourB) && !crossesPair(last, above(last), contourA, contourB);
    return { ok, notes, contour, down: [above(first), ...(arcs ? arcs.into : [])], up: [...(arcs ? arcs.out : []), above(last)] };
  };
  // Point choisi, sinon le bord d'attaque d'un profil d'aile, sinon le point le plus haut
  const entry = entryIndex(A, B, item.matrix, item.piece.entry);
  let index = entry.index;
  let result = index >= 0 ? attempt(index) : null;
  if (result && !result.ok) {
    if (entry.chosen) checks.push(...named(item, [{ level: 'warn', text: 'dans un bloc, le fil arrive par le dessus et ne peut pas rejoindre le point d’entrée choisi sans traverser la pièce : il entre par son point le plus haut.' }]));
    result = null;
  }
  if (!result) {
    index = top;
    result = attempt(top);
  }
  checks.push(...named(item, result.notes));
  const info = entryInfo(A, B, index, item.matrix, (faces.a + faces.b) / 2);
  return { contour: result.contour, down: result.down, up: result.up, entry: info && { ...info, id: item.piece.id, name: item.piece.name } };
}
function inflate(box, r) {
  return { x0: box.x0 - r, x1: box.x1 + r, y0: box.y0 - r, y1: box.y1 + r };
}

/** Le segment pq passe-t-il à l'intérieur du rectangle (bords exclus) ? Découpage de Liang-Barsky. */
function crosses(p, q, box) {
  const x0 = box.x0 + EPS, x1 = box.x1 - EPS, y0 = box.y0 + EPS, y1 = box.y1 - EPS;
  if (x0 >= x1 || y0 >= y1) return false;
  let t0 = 0, t1 = 1;
  const dx = q.x - p.x, dy = q.y - p.y;
  for (const [pk, qk] of [[-dx, p.x - x0], [dx, x1 - p.x], [-dy, p.y - y0], [dy, y1 - p.y]]) {
    if (Math.abs(pk) < 1e-12) {
      if (qk < 0) return false;
    } else {
      const t = qk / pk;
      if (pk < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
      if (t0 > t1) return false;
    }
  }
  return t1 - t0 > 1e-9;
}

/**
 * Graphe de visibilité entre les coins des rectangles : plus court chemin d'un point à un autre sans entrer
 * dans un rectangle. Les liens entre coins sont calculés une fois.
 */
function visibilityGraph(obstacles, region) {
  const inside = (p) => p.x >= region.x0 - EPS && p.x <= region.x1 + EPS && p.y >= region.y0 - EPS && p.y <= region.y1 + EPS;
  const strictlyIn = (p, box) => p.x > box.x0 + EPS && p.x < box.x1 - EPS && p.y > box.y0 + EPS && p.y < box.y1 - EPS;
  const corners = [];
  for (const box of obstacles) {
    for (const p of [{ x: box.x0, y: box.y0 }, { x: box.x1, y: box.y0 }, { x: box.x0, y: box.y1 }, { x: box.x1, y: box.y1 }]) {
      if (inside(p) && !obstacles.some((other) => strictlyIn(p, other))) corners.push(p);
    }
  }
  const clear = (p, q) => !obstacles.some((box) => crosses(p, q, box));
  const n = corners.length;
  const links = corners.map(() => []);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (!clear(corners[i], corners[j])) continue;
      const d = Math.hypot(corners[i].x - corners[j].x, corners[i].y - corners[j].y);
      links[i].push([j, d]);
      links[j].push([i, d]);
    }
  }
  return {
    /** Points du chemin de `from` à `to` (compris), ou null s'il n'y en a pas. */
    route(from, to) {
      if (clear(from, to)) return [from, to];
      const S = n, T = n + 1;
      const point = (i) => (i === S ? from : i === T ? to : corners[i]);
      const fromLinks = [], toLinks = [];
      for (let i = 0; i < n; i++) {
        if (clear(from, corners[i])) fromLinks.push([i, Math.hypot(from.x - corners[i].x, from.y - corners[i].y)]);
        if (clear(corners[i], to)) toLinks.push(i);
      }
      const toSet = new Set(toLinks);
      // Dijkstra (graphe petit : quelques centaines de coins)
      const dist = new Float64Array(n + 2).fill(Infinity);
      const prev = new Int32Array(n + 2).fill(-1);
      const done = new Uint8Array(n + 2);
      dist[S] = 0;
      for (;;) {
        let u = -1;
        for (let i = 0; i < n + 2; i++) if (!done[i] && dist[i] < Infinity && (u < 0 || dist[i] < dist[u])) u = i;
        if (u < 0 || u === T) break;
        done[u] = 1;
        const next = u === S ? fromLinks : links[u];
        for (const [v, d] of next) {
          if (dist[u] + d < dist[v]) {
            dist[v] = dist[u] + d;
            prev[v] = u;
          }
        }
        if (u !== S && toSet.has(u)) {
          const d = Math.hypot(corners[u].x - to.x, corners[u].y - to.y);
          if (dist[u] + d < dist[T]) {
            dist[T] = dist[u] + d;
            prev[T] = u;
          }
        }
      }
      if (dist[T] === Infinity) return null;
      const way = [];
      for (let v = T; v >= 0; v = prev[v]) way.unshift(point(v));
      return way;
    },
  };
}

/** Prolonge le fil, qui passe par un point de chaque face (chacun avec son w), jusqu'aux deux chariots. */
function carriageProjector(span) {
  return (a, b) => {
    const wa = a.w, wb = b.w;
    if (Math.abs(wb - wa) < 1e-6 || (Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9)) {
      return { L: { x: a.x, y: a.y }, R: { x: a.x, y: a.y } };
    }
    const toLeft = (0 - wa) / (wb - wa), toRight = (span - wa) / (wb - wa);
    return {
      L: { x: a.x + (b.x - a.x) * toLeft, y: a.y + (b.y - a.y) * toLeft },
      R: { x: a.x + (b.x - a.x) * toRight, y: a.y + (b.y - a.y) * toRight },
    };
  };
}

function cutLength(frames, cuts) {
  let length = 0;
  for (const [first, last] of cuts) {
    for (let i = first + 1; i <= last; i++) {
      const f = frames[i], p = frames[i - 1];
      length += Math.max(Math.hypot(f.a.x - p.a.x, f.a.y - p.a.y), Math.hypot(f.b.x - p.b.x, f.b.y - p.b.y));
    }
  }
  return length;
}

function travelChecks(frames, machine) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const frame of frames) {
    for (const p of [frame.L, frame.R]) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
  }
  const n = (v) => frNumber(v, 1);
  const errors = [];
  if (minX < -0.01) errors.push(`Le fil doit aller à X = ${n(minX)} mm : pas assez de place devant le bloc, recule-le ou réduis la distance d’entrée.`);
  if (maxX > machine.travel.x + 0.01) errors.push(`Le fil doit aller à X = ${n(maxX)} mm, au-delà de la course (${machine.travel.x} mm).`);
  if (minY < -0.01) errors.push(`Un chariot doit descendre à Y = ${n(minY)} mm, sous l’origine : augmente la marge sous les pièces.`);
  if (maxY > machine.travel.y + 0.01) errors.push(`Un chariot doit monter à Y = ${n(maxY)} mm, au-delà de la course (${machine.travel.y} mm).`);
  return errors.map((text) => ({ level: 'error', text }));
}
