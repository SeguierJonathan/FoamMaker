// Pièce réelle : forme de la mousse qui reste une fois la découpe finie, déduite du mouvement du fil et
// de la saignée du matériau (et non du modèle 3D), avec l'écart au modèle en chaque point.
//
// Principe : on coupe la pièce en tranches le long du fil. Dans chaque tranche, le fil est un point qui
// se déplace ; il fond un disque dont le rayon dépend de sa vitesse à cet endroit. La surface de la
// pièce est le bord de la zone fondue, du côté de la pièce :
//  1. chaque point de la trajectoire donne une « colonne » : le point situé à un rayon du fil ;
//  2. les colonnes qui tombent dans une zone fondue par un autre passage (angle, pointe fine, entrée de
//     fente) n'existent pas : elles sont repliées sur l'endroit où les deux passages se rencontrent.
// Toutes les tranches ont ainsi les mêmes colonnes : il suffit de les relier pour obtenir la surface.
//
// Suppositions : fil toujours droit, saignée qui ne dépend que de la vitesse. Le tournage (broche
// rotative) n'est pas traité.
import { sectionLoops, loopDistance } from '../geometry/section.js';
import { transformMesh, computeBounds } from '../geometry/mesh.js';
import { applyPoint, invertRigid } from '../geometry/matrix.js';
import { pointInPolygon } from '../geometry/split.js';
import { signedArea } from '../geometry/curves.js';
import { kerfAt, hasKerfCurve, SPEED_WINDOW } from './materials.js';

/** Nombre de tranches le long du fil ; moins pour un maillage très lourd. */
const STATIONS = 21;
const STATIONS_HEAVY = 11;
const HEAVY_TRIANGLES = 200_000;
/** Pénétration (mm) dans la zone fondue à partir de laquelle un point n'existe plus (arrondis de calcul). */
const MELTED = 0.005;
/** Distance (mm) sous laquelle deux passages fondus se rejoignent au même endroit. */
const SEVERED = 0.1;
/** Longueur (mm) minimale du morceau gardé quand on en retire la chute. */
const KEPT_MIN = 2;
/** Angle (radians) à partir duquel un changement de direction du fil est un vrai coin. */
const CORNER = (8 * Math.PI) / 180;
/** Pas (radians) de l'arrondi laissé par le fil dans un angle rentrant. */
const FAN_STEP = (12 * Math.PI) / 180;
/** Colonnes ajoutées sur un long segment : une par `SEGMENT_STEP` mm, `SEGMENT_MAX` au plus. */
const SEGMENT_STEP = 1;
const SEGMENT_MAX = 30;
/** Distance (mm) à partir de laquelle un pas du fil donne une direction. */
const DIRECTION_STEP = 0.05;
/** Hauteur (mm) minimale d'une bande pour fermer les bouts. */
const CAP_BAND = 0.01;
/** Écart (mm) à partir duquel un point du modèle manquant est reporté sur la pièce. */
const MISSING = 0.03;

/** @type {WeakMap<object, object|null>}  trajectoire -> pièce réelle déjà calculée */
const cache = new WeakMap();

/**
 * @typedef {object} RealPiece
 * @property {Float32Array} positions  sommets dans le repère de la vue (x, le long du fil, hauteur)
 * @property {Uint32Array} indices
 * @property {Float64Array} stripEnds  les triangles sont rangés par bandes (d'un bout à l'autre du fil), dans
 *           l'ordre de la coupe : instant (s) où chaque bande est finie. Les bouts de la pièce viennent après.
 * @property {number} stripSize  nombre d'indices par bande
 * @property {Float32Array} deviation  écart au modèle de chaque sommet (mm) : positif = trop de mousse,
 *           négatif = trop enlevé ; NaN dans les fentes et trous de clé d'aile (voulus)
 * @property {number} excess  plus grand surplus (mm)
 * @property {number} loss  plus grand manque (mm, positif)
 * @property {number} typical  écart (mm, sans signe) que 98 % de la surface ne dépasse pas
 * @property {boolean} bySpeed  vrai si la saignée du matériau dépend de la vitesse
 */

/**
 * Calcule la pièce réelle (ou reprend le calcul précédent de la même trajectoire).
 * @param {object} job  pièce placée (layoutJob)
 * @param {import('./pathResult.js').WirePath} path
 * @returns {RealPiece|null}  null en tournage, sans trajectoire, ou si le fil ne laisse rien de la pièce
 */
export function realPiece(job, path) {
  if (!path.frames.length || !path.contour) return null;
  if (!cache.has(path)) cache.set(path, buildRealPiece(job, path));
  return cache.get(path);
}

function buildRealPiece(job, path) {
  // Repère des nervures : les tranches sont parallèles aux bouts de la pièce, même tournée à plat
  const toMachine = path.mode !== 'silhouette' && job.rib ? job.rib.toMachine : null;
  const mesh = toMachine ? transformMesh(job.mesh, invertRigid(toMachine)) : job.mesh;
  const bounds = computeBounds(mesh);
  const faceA = bounds.min[1], faceB = bounds.max[1];
  const inset = Math.min(0.05, (faceB - faceA) * 0.001);

  const wire = cutWire(path, toMachine, faceA, faceB);
  const wall = wallVertices(wire, path.contour);
  // Le fil n'est pas toujours perpendiculaire aux tranches (aile en flèche) : le disque fondu y est une
  // ellipse. On travaille dans un plan resserré en x de `squeeze`, où elle redevient un disque.
  const lean = wire.reduce((sum, { a, b }) => sum + b.x - a.x, 0) / wire.length / (faceB - faceA);
  const squeeze = 1 / Math.hypot(1, lean);
  const count = mesh.indices.length / 3 > HEAVY_TRIANGLES ? STATIONS_HEAVY : STATIONS;
  const slices = Array.from({ length: count }, (_, j) => {
    const u = j / (count - 1);
    return wireSlice(wire, wall, { u, squeeze, material: path.material });
  });
  const columns = planColumns(slices, wall);
  const keep = keptColumn(columns, wall, wire, path.contour);

  const n = columns.length;
  const positions = new Float32Array(n * count * 3);
  const deviation = new Float32Array(n * count);
  const outlines = [];
  const sliceW = (j) => faceA + ((faceB - faceA) * j) / (count - 1);
  const place = (p, j) => {
    const q = [p.x, sliceW(j), p.y];
    return toMachine ? applyPoint(toMachine, q) : q;
  };
  let excess = 0, loss = 0;
  for (let j = 0; j < count; j++) {
    const outline = sliceOutline(slices[j], columns, keep);
    if (!outline) return null;
    outlines.push(outline);
    const model = sectionLoops(mesh, Math.max(faceA + inset, Math.min(faceB - inset, sliceW(j))));
    const result = compareToModel(outline, columns, model);
    excess = Math.max(excess, result.excess);
    loss = Math.max(loss, result.loss);
    deviation.set(result.deviation, j * n);
    outline.forEach((p, i) => positions.set(place(p, j), (j * n + i) * 3));
  }
  const sorted = Array.from(deviation, Math.abs).filter((v) => v >= 0).sort((a, b) => a - b);
  return {
    ...closedSurface(positions, deviation, {
      outlines, side: wall.side, place, times: columnTimes(wire, wall, columns),
    }),
    excess,
    loss,
    typical: sorted.length ? sorted[Math.floor((sorted.length - 1) * 0.98)] : 0,
    bySpeed: hasKerfCurve(path.material),
  };
}

// ---------------------------------------------------------------- mouvement du fil

/**
 * Images chaudes, avec les points où le fil traverse les plans des deux bouts de la pièce.
 * @returns {Array<{a:{x,y}, b:{x,y}, t:number, index:number}>}  index : numéro de l'image dans path.frames
 */
function cutWire(path, toMachine, faceA, faceB) {
  const inverse = toMachine && invertRigid(toMachine);
  const out = [];
  for (let i = path.cutStart; i <= path.cutEnd; i++) {
    const { a, b, t } = path.frames[i];
    if (!inverse) {
      out.push({ a, b, t, index: i });
      continue;
    }
    const p = applyPoint(inverse, [a.x, a.w, a.y]), q = applyPoint(inverse, [b.x, b.w, b.y]);
    const at = (w) => {
      const u = (w - p[1]) / (q[1] - p[1]);
      return { x: p[0] + (q[0] - p[0]) * u, y: p[2] + (q[2] - p[2]) * u };
    };
    out.push({ a: at(faceA), b: at(faceB), t, index: i });
  }
  return out;
}

/**
 * Suite fermée des points de la trajectoire qui bordent la pièce (sans l'entrée ni la fente du bloc).
 * @returns {{points: Array<{at:number[], slot:boolean}>, side: 1|-1}}
 *   at : indices dans `wire` (plusieurs si le fil repasse au même point) ; slot : fente ou trou de clé ;
 *   side : -1 si la pièce est à droite du fil qui avance, +1 si elle est à gauche
 */
function wallVertices(wire, { first, kinds }) {
  const offset = first - wire[0].index;
  const middle = (i) => ({ x: (wire[i].a.x + wire[i].b.x) / 2, y: (wire[i].a.y + wire[i].b.y) / 2 });
  const outline = [];
  kinds.forEach((kind, k) => {
    if (kind === 'contour') outline.push(middle(k + offset));
  });
  const turn = Math.sign(signedArea(outline));

  const points = [];
  const add = (i, slot) => {
    const last = points[points.length - 1];
    const same = (f, g) => Math.hypot(f.a.x - g.a.x, f.a.y - g.a.y) + Math.hypot(f.b.x - g.b.x, f.b.y - g.b.y) < 1e-6;
    if (last && last.slot === slot && same(wire[last.at[0]], wire[i])) last.at.push(i);
    else points.push({ at: [i], slot });
  };
  for (let k = 0; k < kinds.length; k++) {
    if (kinds[k] === 'contour') add(k + offset, false);
    if (kinds[k] !== 'slot') continue;
    const ring = [];
    for (; kinds[k] === 'slot'; k++) ring.push(k + offset);
    k--;
    // La pièce est autour du trou : en longeant son bord, on tourne à l'inverse du contour
    if (Math.sign(signedArea(ring.map(middle))) === turn) ring.reverse();
    for (const i of ring) add(i, true);
  }
  // Le dernier point referme sur le premier
  points[0].at.push(...points.pop().at);
  return { points, side: turn };
}

/**
 * Trajectoire dans une tranche : points, rayon fondu en chaque point, et profondeur dans la zone fondue.
 * @param {object} o
 * @param {number} o.u  position de la tranche, de 0 (face A) à 1 (face B)
 * @param {number} o.squeeze  resserrement en x (fil en biais)
 */
function wireSlice(wire, wall, { u, squeeze, material }) {
  const points = wire.map(({ a, b }) => ({ x: (a.x + (b.x - a.x) * u) * squeeze, y: a.y + (b.y - a.y) * u }));
  const radius = speeds(points, wire, (SPEED_WINDOW / material.feed) * 60).map((v) => kerfAt(material, v) / 2);
  levelSlots(radius, wall);
  return {
    squeeze,
    points: wall.points.map((v) => points[v.at[0]]),
    radius: wall.points.map((v) => Math.max(...v.at.map((i) => radius[i]))),
    melted: meltedDepth(points, radius),
  };
}

/**
 * Vitesse du fil (mm/min) autour de chaque point, en moyenne sur `window` secondes avant et après : la
 * mousse ne réagit pas à un changement de vitesse sur une fraction de millimètre.
 */
function speeds(points, wire, window) {
  const n = points.length;
  const travelled = new Float64Array(n); // chemin parcouru depuis le premier point
  for (let i = 1; i < n; i++) {
    travelled[i] = travelled[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  const start = wire[0].t, end = wire[n - 1].t;
  let cursor = 1; // les instants demandés vont en croissant
  const travelledAt = (t) => {
    while (cursor < n - 1 && wire[cursor].t < t) cursor++;
    const t0 = wire[cursor - 1].t, dt = wire[cursor].t - t0;
    const u = dt > 1e-9 ? Math.min(1, (t - t0) / dt) : 1;
    return travelled[cursor - 1] + (travelled[cursor] - travelled[cursor - 1]) * u;
  };
  const from = wire.map(({ t }) => travelledAt(Math.max(start, t - window)));
  cursor = 1;
  const to = wire.map(({ t }) => travelledAt(Math.min(end, t + window)));
  return wire.map(({ t }, i) => {
    const seconds = Math.min(end, t + window) - Math.max(start, t - window);
    return seconds > 1e-9 ? ((to[i] - from[i]) / seconds) * 60 : Infinity;
  });
}

/** Fente parcourue à l'aller et au retour : le passage le plus large fixe la largeur des deux côtés. */
function levelSlots(radius, { points }) {
  const n = points.length;
  for (let i = 0; i < n; i++) {
    if (!points[i].slot || points[i - 1].slot) continue;
    let end = i;
    while (points[end % n].slot) end++;
    const ends = [...points[i - 1].at, ...points[i].at, ...points[end - 1].at, ...points[end % n].at];
    const widest = Math.max(...ends.map((k) => radius[k]));
    for (const k of ends) radius[k] = widest;
  }
}

/**
 * Fonction p -> profondeur (mm) dans la zone fondue : positive dedans, négative ou nulle dehors (au-delà
 * d'un rayon, -Infinity). Les segments sont rangés dans une grille pour ne regarder que les proches.
 */
function meltedDepth(points, radius) {
  const cell = Math.max(0.5, 2 * Math.max(...radius));
  const cells = new Map();
  const key = (cx, cy) => cx * 1_000_003 + cy;
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1], q = points[i];
    const steps = Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / (cell / 2)) + 1;
    for (let s = 0; s <= steps; s++) {
      const cx = Math.floor((p.x + ((q.x - p.x) * s) / steps) / cell);
      const cy = Math.floor((p.y + ((q.y - p.y) * s) / steps) / cell);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const k = key(cx + dx, cy + dy);
          let list = cells.get(k);
          if (!list) cells.set(k, (list = []));
          if (list[list.length - 1] !== i) list.push(i);
        }
      }
    }
  }
  return (p) => {
    let depth = -Infinity;
    for (const i of cells.get(key(Math.floor(p.x / cell), Math.floor(p.y / cell))) || []) {
      const a = points[i - 1], b = points[i];
      const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
      const r = radius[i - 1] + (radius[i] - radius[i - 1]) * t;
      depth = Math.max(depth, r - Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y));
    }
    return depth;
  };
}

// ---------------------------------------------------------------- bord de la pièce

/**
 * Direction du fil au départ de chaque point, vers le premier point assez éloigné : sur une pièce aux
 * deux bouts différents, un côté fait souvent des pas minuscules dont la direction ne veut rien dire.
 */
function directions(points) {
  const n = points.length;
  return points.map((p, i) => {
    let q = points[(i + 1) % n];
    for (let k = 2; k < n && Math.hypot(q.x - p.x, q.y - p.y) < DIRECTION_STEP; k++) q = points[(i + k) % n];
    return Math.atan2(q.y - p.y, q.x - p.x);
  });
}

const angleBetween = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

/**
 * Colonnes communes à toutes les tranches : une par point du fil, plusieurs aux coins, et quelques-unes
 * le long des grands segments (leurs deux bouts peuvent être fondus sans que le milieu le soit).
 * @returns {Array<{i:number, turn:number, along:number, slot:boolean}>}
 *   i : point du bord ; turn : part du virage déjà faite (0 : segment d'arrivée, 1 : segment de départ) ;
 *   along : avancement sur le segment de départ
 */
function planColumns(slices, { points, side }) {
  const n = points.length;
  for (const slice of slices) Object.assign(slice, { side, angle: directions(slice.points) });
  const columns = [];
  for (let i = 0; i < n; i++) {
    const before = (i - 1 + n) % n;
    let bend = 0;
    for (const { angle } of slices) bend = Math.max(bend, Math.abs(angleBetween(angle[before], angle[i])));
    const slotIn = points[i].slot || points[before].slot, slotOut = points[i].slot || points[(i + 1) % n].slot;
    if (bend < CORNER) {
      columns.push({ i, turn: 0.5, along: 0, slot: slotIn && slotOut });
    } else {
      const steps = Math.ceil(bend / FAN_STEP);
      for (let s = 0; s <= steps; s++) {
        columns.push({ i, turn: s / steps, along: 0, slot: s < steps / 2 ? slotIn : slotOut });
      }
    }
    let length = 0;
    for (const slice of slices) {
      const p = slice.points[i], q = slice.points[(i + 1) % n];
      length = Math.max(length, Math.hypot(q.x - p.x, q.y - p.y));
    }
    const inner = Math.min(SEGMENT_MAX, Math.floor(length / SEGMENT_STEP));
    for (let s = 1; s <= inner; s++) columns.push({ i, turn: 1, along: s / (inner + 1), slot: slotOut });
  }
  return columns;
}

/** Colonne qui borde la pièce à coup sûr (path.contour.keep), -1 si la trajectoire n'en indique pas. */
function keptColumn(columns, { points }, wire, { first, keep }) {
  if (keep === undefined) return -1;
  const index = first + keep - wire[0].index;
  const point = points.findIndex(({ at }) => at.includes(index));
  return columns.findIndex(({ i }) => i === point);
}

/**
 * Contour de la pièce dans une tranche : un point par colonne.
 * Les colonnes fondues par un autre passage sont repliées sur les bouts de la partie qui existe.
 * @returns {Array<{x:number, y:number}>|null}  null s'il ne reste rien
 */
function sliceOutline(slice, columns, keep) {
  const { points, radius, angle, side, melted, squeeze } = slice;
  const n = points.length, m = columns.length;
  const raw = columns.map(({ i, turn, along }) => {
    const from = angle[(i - 1 + n) % n], bend = angleBetween(from, angle[i]);
    const normal = from + bend * turn + (side * Math.PI) / 2;
    if (along) {
      const j = (i + 1) % n;
      const reach = radius[i] + (radius[j] - radius[i]) * along;
      return {
        x: points[i].x + (points[j].x - points[i].x) * along + Math.cos(normal) * reach,
        y: points[i].y + (points[j].y - points[i].y) * along + Math.sin(normal) * reach,
      };
    }
    // Petit virage (un seul point) : onglet, pour rester à un rayon des deux segments
    const reach = turn === 0.5 && Math.abs(bend) < CORNER ? radius[i] / Math.cos(bend / 2) : radius[i];
    return { x: points[i].x + Math.cos(normal) * reach, y: points[i].y + Math.sin(normal) * reach };
  });
  const exists = raw.map((p) => melted(p) <= MELTED);
  const start = exists.findIndex((ok, i) => ok && !exists[(i + 1) % m]);
  if (start < 0) return exists[0] ? raw.map((p) => ({ x: p.x / squeeze, y: p.y })) : null;

  const out = raw.slice();
  const gaps = []; // parties fondues : { from, to } en rang depuis `start`, { leave, enter } points qui les bordent
  for (let k = 1; k <= m; k++) {
    if (exists[(start + k) % m]) continue;
    let end = k;
    while (!exists[(start + end) % m]) end++;
    // Colonnes k … end - 1 fondues : où le bord disparaît, et où il reprend
    const leave = lastSolid(raw[(start + k - 1) % m], raw[(start + k) % m], melted);
    const enter = lastSolid(raw[(start + end) % m], raw[(start + end - 1) % m], melted);
    for (let j = k; j < end; j++) out[(start + j) % m] = j - k < (end - k) / 2 ? leave : enter;
    if (end - k === 1) out[(start + k) % m] = { x: (leave.x + enter.x) / 2, y: (leave.y + enter.y) / 2 };
    gaps.push({ from: k, to: end, leave, enter });
    k = end;
  }
  if (keep >= 0) keepAround(out, start, gaps, keep);
  else dropSevered(out, start, gaps);
  unfold(out, start, (k) => {
    const { i, turn } = columns[k];
    const from = angle[(i - 1 + n) % n];
    return from + angleBetween(from, angle[i]) * turn;
  });
  return out.map((p) => ({ x: p.x / squeeze, y: p.y }));
}

/**
 * Retire les morceaux détachés. Quand les passages du dessus et du dessous se rejoignent avant la pointe
 * (bord de fuite très fin), ce qui est derrière tombe : le bord disparaît d'un côté là où il reprend de
 * l'autre. On garde le plus grand des deux morceaux, l'autre est replié sur le point de rencontre.
 */
function dropSevered(outline, start, gaps) {
  const m = outline.length;
  const ranks = (from, to) => Array.from({ length: to - from }, (_, s) => (start + from + s) % m);
  const apart = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
  for (let g = 0; g < gaps.length; g++) {
    if (apart(gaps[g].leave, gaps[g].enter) < SEVERED) continue;
    const back = gaps.findIndex((gap, i) => i > g && apart(gap.enter, gaps[g].leave) < SEVERED);
    if (back < 0) continue;
    const inside = ranks(gaps[g].from, gaps[back].to);
    const outside = ranks(gaps[back].to, gaps[g].from + m);
    const area = (list) => Math.abs(signedArea(list.map((i) => outline[i])));
    const lost = area(inside) < area(outside) ? inside : outside;
    const meeting = lost === inside ? gaps[g].leave : gaps[g].enter;
    for (const i of lost) outline[i] = { ...meeting };
    if (lost === outside) return; // il ne reste que le morceau intérieur
    g = back;
  }
}

/**
 * Comme dropSevered, quand on connaît une colonne de la pièce (mode Delta : la chute derrière le bord de
 * fuite peut être plus grosse que le morceau gardé). En partant d'elle dans les deux sens, on s'arrête au
 * premier endroit où les deux passages se rejoignent ; tout le reste est replié dessus.
 */
function keepAround(outline, start, gaps, keep) {
  const m = outline.length;
  const rank = (keep - start + m) % m;
  // Nombre de colonnes gardées de chaque côté de `keep` avant chaque partie fondue
  const ahead = gaps.map((gap) => ({ steps: (gap.from - 1 - rank + m) % m, point: gap.leave }));
  const behind = gaps.map((gap) => ({ steps: (rank - gap.to + m) % m, point: gap.enter }));
  const apart = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
  let best = null;
  for (const a of ahead) {
    if (apart(a.point, outline[keep]) < KEPT_MIN) continue; // petit repli juste à côté, pas une séparation
    for (const b of behind) {
      const size = a.steps + b.steps;
      if (size >= m || (best && size >= best.size)) continue;
      if (apart(a.point, b.point) < SEVERED) best = { size, a, b };
    }
  }
  if (!best) return;
  for (let s = best.a.steps + 1; s < m - best.b.steps; s++) outline[(keep + s) % m] = { ...best.a.point };
}

/**
 * Le bord de la pièce avance dans le même sens que le fil. Un point en arrière du précédent est un petit
 * repli (deux passages presque parallèles) : on le ramène sur le précédent.
 * @param {number} start  colonne de départ
 * @param {(k:number) => number} heading  direction du fil (radians) à la colonne k
 */
function unfold(outline, start, heading) {
  const m = outline.length;
  for (let s = 1; s < m; s++) {
    const k = (start + s) % m, p = outline[k], last = outline[(k - 1 + m) % m];
    const angle = heading(k);
    if ((p.x - last.x) * Math.cos(angle) + (p.y - last.y) * Math.sin(angle) < 0) outline[k] = { ...last };
  }
}

/** Dernier point non fondu en allant de `solid` (qui existe) vers `gone` (fondu). */
function lastSolid(solid, gone, melted) {
  let lo = 0, hi = 1;
  const at = (u) => ({ x: solid.x + (gone.x - solid.x) * u, y: solid.y + (gone.y - solid.y) * u });
  for (let k = 0; k < 20; k++) {
    const mid = (lo + hi) / 2;
    if (melted(at(mid)) <= MELTED) lo = mid;
    else hi = mid;
  }
  return at(lo);
}

/** Instant (s) où le fil passe devant chaque colonne. */
function columnTimes(wire, { points }, columns) {
  const passage = (i) => wire[points[i].at[0]].t;
  return columns.map(({ i, along }) => {
    if (!along) return passage(i);
    const { at } = points[0];
    const next = i + 1 < points.length ? passage(i + 1) : wire[at[at.length - 1]].t;
    return passage(i) + (next - passage(i)) * along;
  });
}

// ---------------------------------------------------------------- écart au modèle

/**
 * Compare une tranche de la pièce réelle à la coupe du modèle au même endroit, dans les deux sens : la
 * distance de la pièce au modèle ne voit pas une pointe raccourcie, celle du modèle à la pièce si.
 */
function compareToModel(outline, columns, model) {
  const deviation = new Float32Array(outline.length).fill(NaN);
  let excess = 0, loss = 0;
  if (!model.length) return { deviation, excess, loss };
  const distances = model.map(loopDistance);
  outline.forEach((p, i) => {
    if (columns[i].slot) return;
    const d = Math.min(...distances.map((distance) => distance(p)));
    const inside = model.filter((loop) => pointInPolygon(p, loop)).length % 2 === 1;
    deviation[i] = inside ? -d : d;
  });

  // Contour sans les fentes de clé, qui sont voulues
  const skin = outline.map((_, i) => i).filter((i) => !columns[i].slot);
  const skinLoop = skin.map((i) => outline[i]);
  const toPiece = loopDistance(skinLoop);
  for (const p of model.flat()) {
    const d = toPiece(p);
    if (d < MISSING || pointInPolygon(p, skinLoop)) continue;
    let nearest = skin[0], best = Infinity;
    for (const i of skin) {
      const d2 = (outline[i].x - p.x) ** 2 + (outline[i].y - p.y) ** 2;
      if (d2 < best) {
        best = d2;
        nearest = i;
      }
    }
    if (d > Math.abs(deviation[nearest])) deviation[nearest] = -d;
  }
  for (const i of skin) {
    excess = Math.max(excess, deviation[i]);
    loss = Math.max(loss, -deviation[i]);
  }
  return { deviation, excess, loss };
}

// ---------------------------------------------------------------- surface

/**
 * Relie les tranches et ferme les deux bouts, faces tournées vers l'extérieur.
 * @param {object} o
 * @param {Array} o.outlines  contour de chaque tranche
 * @param {1|-1} o.side  +1 si les contours sont dans le sens trigo
 * @param {number[]} o.times  instant de passage du fil devant chaque colonne
 * @param {Function} o.place  (point d'une tranche, numéro de la tranche) -> position dans la vue
 */
function closedSurface(positions, deviation, { outlines, side, place, times }) {
  const n = outlines[0].length;
  const indices = [];
  const triangle = (a, b, c, direct) => indices.push(a, direct ? b : c, direct ? c : b);
  // Une bande par couple de colonnes voisines, dans l'ordre où le fil les coupe
  const stripEnd = (i) => Math.max(times[i], times[(i + 1) % n]);
  const strips = times.map((_, i) => i).sort((p, q) => stripEnd(p) - stripEnd(q));
  for (const i of strips) {
    for (let j = 0; j + 1 < outlines.length; j++) {
      const a = j * n + i, b = j * n + ((i + 1) % n);
      triangle(a, b, a + n, side < 0);
      triangle(b, b + n, a + n, side < 0);
    }
  }
  // Bouts : sommets à part (arête vive, pas d'écart à montrer sur une face coupée par le plan)
  const base = positions.length / 3;
  const capPositions = [];
  for (const j of [0, outlines.length - 1]) {
    const outline = outlines[j];
    for (const corners of fillOutline(outline)) {
      const first = base + capPositions.length / 3;
      for (const p of corners) capPositions.push(...place(p, j));
      triangle(first, first + 1, first + 2, j === 0);
    }
  }
  const all = new Float32Array(positions.length + capPositions.length);
  all.set(positions);
  all.set(capPositions, positions.length);
  const allDeviation = new Float32Array(all.length / 3).fill(NaN);
  allDeviation.set(deviation);
  return {
    positions: all,
    indices: Uint32Array.from(indices),
    deviation: allDeviation,
    stripEnds: Float64Array.from(strips, stripEnd),
    stripSize: (outlines.length - 1) * 6,
  };
}

/**
 * Triangles qui remplissent un contour, par bandes horizontales d'un sommet à l'autre. Contrairement à une
 * triangulation classique, les petits replis du contour ne laissent pas de trou.
 * @returns {Array<Array<{x:number, y:number}>>}  triangles dans le sens trigo
 */
function fillOutline(outline) {
  const heights = [];
  for (const y of outline.map((p) => p.y).sort((a, b) => a - b)) {
    if (!heights.length || y - heights[heights.length - 1] > CAP_BAND) heights.push(y);
  }
  const triangles = [];
  for (let k = 1; k < heights.length; k++) {
    const low = heights[k - 1], high = heights[k], middle = (low + high) / 2;
    const sides = []; // côtés du contour qui traversent la bande, de gauche à droite
    outline.forEach((p, i) => {
      const q = outline[(i + 1) % outline.length];
      if ((p.y > middle) === (q.y > middle)) return;
      const xAt = (y) => p.x + (q.x - p.x) * Math.max(0, Math.min(1, (y - p.y) / (q.y - p.y)));
      sides.push({ low: xAt(low), high: xAt(high), middle: xAt(middle) });
    });
    sides.sort((a, b) => a.middle - b.middle);
    for (let s = 0; s + 1 < sides.length; s += 2) {
      const left = sides[s], right = sides[s + 1];
      const a = { x: left.low, y: low }, b = { x: right.low, y: low };
      const c = { x: right.high, y: high }, d = { x: left.high, y: high };
      triangles.push([a, b, c], [a, c, d]);
    }
  }
  return triangles;
}
