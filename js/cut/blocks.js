// Mise en bloc : plusieurs pièces rangées dans un même bloc de mousse et coupées à la suite, du haut vers
// le bas (tranches de fuselage, couples, nervures…). Le fil traverse le bloc dans son épaisseur ; les pièces
// sont rangées dans le plan perpendiculaire au fil (la « section » du bloc).
//
// Repère de la section : x = profondeur depuis la face avant du bloc (côté origine X), y = hauteur depuis
// le dessous du bloc ; w = le long du fil. Chaque pièce est orientée comme dans la découpe classique
// (axe du modèle le long du fil, quart de tour autour du fil), voir cut/job.js.
//
// Bloc : { kind: 'block', id, name, color, members: [{ id, rotation, x, y }], ...BLOCK_DEFAULTS }
//   members : pièces du bloc, dans l'ordre de coupe choisi à la main ; x, y : coin bas-avant de la pièce
//   dans la section (rangement manuel, null : pas encore placé) ; rotation : quart de tour autour du fil.
import { transformMesh, computeBounds, mergeMeshes } from '../geometry/mesh.js';
import { multiply, translation } from '../geometry/matrix.js';
import { silhouetteLoop } from '../geometry/section.js';
import { orientMatrix, checkPlacement } from './job.js';
import { ARC_DEFAULT } from './pathLead.js';
import { materials } from './materials.js';
import { store } from '../core/store.js';

export const BLOCK_DEFAULTS = {
  wireAxis: null,      // axe du modèle le long du fil (x, y, z) ; null : celui où les pièces sont le plus minces
  layout: 'auto',      // 'auto' : rangées du haut vers le bas ; 'manual' : positions choisies (members[].x, y)
  order: 'auto',       // 'auto' : du haut vers le bas, puis de l'avant vers l'arrière ; 'manual' : ordre des members
  lay: true,           // rangement auto : une pièce est couchée (quart de tour) si elle est moins haute ainsi
  size: null,          // null : bloc ajusté aux pièces ; { x, y, w } : bloc dont on dispose (profondeur, hauteur, longueur)
  maxDepth: 500,       // bloc ajusté : profondeur maxi des rangées
  gap: 10,             // espace entre les pièces (le fil y passe d'une pièce à l'autre)
  margin: 10,          // devant et derrière
  marginTop: 10,
  marginBottom: 10,
  marginEnds: 0,       // à chaque bout, le long du fil
  materialId: null,    // null : matériau par défaut
  place: { x: null, w: null }, // position sur la table, null : centré
  lead: 10,            // distance d'entrée, devant le bloc
  arc: ARC_DEFAULT,    // rayon des arcs d'entrée et de sortie tangents au contour de chaque pièce (mm)
};

const BLOCK_COLORS = ['#f26b0f', '#2f6fdb', '#3f9c35', '#9b59d0', '#d6364f', '#13a3a3'];
/** Taille de la grille des contours affichés (cases) : assez fin pour voir, assez léger pour des dizaines de pièces. */
const OUTLINE_CELLS = 250_000;

/** Nouveau bloc avec ces pièces. */
export function makeBlock({ name, pieceIds = [] }) {
  const id = 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  return {
    kind: 'block',
    id,
    name,
    color: BLOCK_COLORS[store.blocks.length % BLOCK_COLORS.length],
    members: pieceIds.map((pieceId) => ({ id: pieceId, rotation: 0, x: null, y: null })),
    ...structuredClone(BLOCK_DEFAULTS),
  };
}

export function isBlock(item) {
  return !!item && item.kind === 'block';
}

/** Réglages complets (valeurs par défaut pour les champs manquants). */
export function blockSettings(block) {
  return { ...BLOCK_DEFAULTS, ...block, place: { ...BLOCK_DEFAULTS.place, ...(block.place || {}) } };
}

/** Pièces du bloc encore présentes, avec leur réglage dans le bloc. */
export function blockPieces(block) {
  return block.members.map((member) => ({ member, piece: store.get(member.id) })).filter((m) => m.piece);
}

/** Axe du modèle le long du fil : celui choisi, sinon celui où la plus épaisse des pièces est la plus mince. */
export function blockWireAxis(block) {
  if (block.wireAxis) return block.wireAxis;
  const pieces = blockPieces(block).map((m) => m.piece);
  if (!pieces.length) return 'y';
  const widest = [0, 1, 2].map((k) => Math.max(...pieces.map((piece) => computeBounds(piece.mesh).size[k])));
  return ['x', 'y', 'z'][widest.indexOf(Math.min(...widest))];
}

// ------------------------------------------------------------------ pièces orientées

/** Pièce orientée pour le bloc, gardée par maillage et par orientation. */
const orientedCache = new WeakMap();

/**
 * Pièce orientée : fil le long de y, section dans (x, z).
 * @returns {{matrix, bounds, outline: Array<{x, y}>|null}}  outline : silhouette vue dans l'axe du fil
 */
export function orientedPiece(piece, wireAxis, rotation) {
  const matrix = orientMatrix({ wireAxis, rotation, flip: false });
  const key = matrix.join(',');
  let byOrientation = orientedCache.get(piece.mesh);
  if (!byOrientation) {
    byOrientation = new Map();
    orientedCache.set(piece.mesh, byOrientation);
  }
  let hit = byOrientation.get(key);
  if (!hit) {
    const mesh = transformMesh(piece.mesh, matrix);
    hit = { matrix, mesh, bounds: computeBounds(mesh), outlineLoop: undefined };
    byOrientation.set(key, hit);
  }
  return hit;
}

/** Silhouette de la pièce orientée (calculée à la première demande). */
export function outlineOf(oriented) {
  if (oriented.outlineLoop === undefined) {
    const result = silhouetteLoop(oriented.mesh, { maxCells: OUTLINE_CELLS });
    oriented.outlineLoop = result ? result.loop : null;
  }
  return oriented.outlineLoop;
}

// ------------------------------------------------------------------ rangement dans la section

/**
 * Range les pièces dans la section du bloc.
 * @returns {{
 *   wireAxis: string,
 *   size: number[],   [profondeur, longueur le long du fil, hauteur]
 *   items: Array<{piece, member, rotation, oriented, x, y, w, width, height, length}>,
 *     x, y : coin bas-avant de la pièce dans la section ; w : début de la pièce le long du fil ;
 *     width, height, length : encombrement dans la section et le long du fil
 *   order: number[],  rangs des items dans l'ordre de coupe
 *   checks: Array<{level, text}>
 * }}
 */
export function layoutSection(block) {
  const s = blockSettings(block);
  const wireAxis = blockWireAxis(block);
  const checks = [];
  const items = blockPieces(block).map(({ piece, member }) => {
    let rotation = member.rotation || 0;
    if (s.layout === 'auto' && s.lay) rotation = lyingRotation(piece, wireAxis, rotation, s);
    return makeItem(piece, member, wireAxis, rotation);
  });

  let depth, height;
  if (s.layout === 'auto') {
    ({ depth, height } = shelfLayout(items, s, checks));
  } else {
    ({ depth, height } = manualLayout(items, s, checks));
  }
  const length = s.size ? s.size.w : Math.max(0, ...items.map((item) => item.length)) + 2 * s.marginEnds;
  for (const item of items) item.w = (length - item.length) / 2;
  if (items.some((item) => item.length > length + 0.01)) {
    checks.push({ level: 'error', text: 'Une pièce est plus longue que le bloc le long du fil.' });
  }
  checkOverlaps(items, s, checks);
  return { wireAxis, size: [depth, length, height], items, order: cutOrder(items, s), checks };
}

function makeItem(piece, member, wireAxis, rotation) {
  const oriented = orientedPiece(piece, wireAxis, rotation);
  const b = oriented.bounds;
  return {
    piece, member, rotation, oriented,
    x: 0, y: 0, w: 0,
    width: b.size[0], height: b.size[2], length: b.size[1],
  };
}

/** Quart de tour qui rend la pièce la moins haute (sans dépasser la profondeur disponible). */
function lyingRotation(piece, wireAxis, rotation, s) {
  const room = (s.size ? s.size.x : s.maxDepth) - 2 * s.margin;
  const here = orientedPiece(piece, wireAxis, rotation).bounds.size;
  const turned = orientedPiece(piece, wireAxis, (rotation + 90) % 360).bounds.size;
  if (turned[2] < here[2] - 0.5 && turned[0] <= room) return (rotation + 90) % 360;
  if (here[0] > room && turned[0] <= room) return (rotation + 90) % 360;
  return rotation;
}

/**
 * Rangement automatique par rangées, du haut vers le bas : les pièces les plus hautes d'abord, de l'avant
 * vers l'arrière ; chaque rangée est alignée sur le haut de sa plus haute pièce.
 */
function shelfLayout(items, s, checks) {
  const room = (s.size ? s.size.x : s.maxDepth) - 2 * s.margin;
  const sorted = items.map((item, i) => ({ item, i })).sort((a, b) => b.item.height - a.item.height || a.i - b.i);
  const rows = [];
  for (const { item } of sorted) {
    let row = rows[rows.length - 1];
    if (!row || (row.width + s.gap + item.width > room + 0.01 && row.items.length)) {
      row = { items: [], width: -s.gap, height: 0 };
      rows.push(row);
    }
    row.items.push(item);
    row.width += s.gap + item.width;
    row.height = Math.max(row.height, item.height);
  }
  if (items.some((item) => item.width > room + 0.01)) {
    checks.push({ level: 'error', text: 'Une pièce est plus profonde que le bloc : agrandis la profondeur (ou couche-la).' });
  }
  const content = rows.reduce((sum, row) => sum + row.height, 0) + s.gap * Math.max(0, rows.length - 1);
  const height = s.size ? s.size.y : content + s.marginTop + s.marginBottom;
  const depth = s.size ? s.size.x : Math.max(0, ...rows.map((row) => row.width)) + 2 * s.margin;
  if (s.size && content > s.size.y - s.marginTop - s.marginBottom + 0.01) {
    checks.push({ level: 'error', text: `Les pièces ne tiennent pas dans la hauteur du bloc : il manque ${Math.ceil(content - (s.size.y - s.marginTop - s.marginBottom))} mm.` });
  }
  let top = height - s.marginTop;
  for (const row of rows) {
    let x = s.margin;
    for (const item of row.items) {
      item.x = x;
      item.y = top - item.height;
      x += item.width + s.gap;
    }
    top -= row.height + s.gap;
  }
  return { depth, height };
}

/** Rangement manuel : positions choisies ; une pièce pas encore placée va sous les autres. */
function manualLayout(items, s, checks) {
  let bottom = Infinity;
  for (const item of items) {
    if (item.member.x != null && item.member.y != null) {
      item.x = item.member.x;
      item.y = item.member.y;
      bottom = Math.min(bottom, item.y);
    }
  }
  if (!Number.isFinite(bottom)) bottom = s.size ? s.size.y - s.marginTop : 0;
  for (const item of items) {
    if (item.member.x != null && item.member.y != null) continue;
    bottom -= s.gap + item.height;
    item.x = s.margin;
    item.y = bottom;
  }
  // Bloc ajusté : tout ce qui est sous la marge du bas remonte
  const lowest = Math.min(...items.map((item) => item.y));
  if (!s.size && items.length && lowest < s.marginBottom) {
    for (const item of items) item.y += s.marginBottom - lowest;
  }
  const depth = s.size ? s.size.x : Math.max(0, ...items.map((item) => item.x + item.width)) + s.margin;
  const height = s.size ? s.size.y : Math.max(0, ...items.map((item) => item.y + item.height)) + s.marginTop;
  const outside = items.filter((item) => item.x < -0.01 || item.y < -0.01 || item.x + item.width > depth + 0.01
    || item.y + item.height > height + 0.01);
  if (outside.length) {
    checks.push({ level: 'error', text: `${outside.map((item) => item.piece.name).join(', ')} : en dehors du bloc.` });
  }
  return { depth, height };
}

/** Pièces trop proches (le fil ne passe pas entre elles) ou qui se chevauchent. */
function checkOverlaps(items, s, checks) {
  const close = [];
  const clearance = Math.min(2, s.gap / 2);
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      const apart = a.x + a.width + clearance <= b.x || b.x + b.width + clearance <= a.x
        || a.y + a.height + clearance <= b.y || b.y + b.height + clearance <= a.y;
      if (!apart) close.push(`${a.piece.name} et ${b.piece.name}`);
    }
  }
  if (close.length) {
    checks.push({ level: 'error', text: `Pièces trop proches ou qui se chevauchent : ${close.slice(0, 4).join(', ')}${close.length > 4 ? '…' : ''}. Écarte-les (au moins ${clearance} mm).` });
  }
}

/** Ordre de coupe : choisi à la main, ou du haut vers le bas puis de l'avant vers l'arrière. */
function cutOrder(items, s) {
  const order = items.map((_, i) => i);
  if (s.order === 'manual') return order;
  const top = (item) => item.y + item.height;
  return order.sort((i, j) => (Math.abs(top(items[j]) - top(items[i])) > 1 ? top(items[j]) - top(items[i]) : items[i].x - items[j].x));
}

// ------------------------------------------------------------------ bloc posé sur la machine

/**
 * Pose le bloc sur la table. Rend un objet de même forme que layoutJob (cut/job.js), pour les pages
 * Simulation et Commande, avec en plus `items` (pièces placées) et `section`.
 * @returns {{kind:'block', cut, block, mesh, piece, items: Array, order, section, spars: [], sync: [], checks}}
 */
export function layoutBlock(block, machine) {
  const s = blockSettings(block);
  const section = layoutSection(block);
  const size = section.size;
  const table = machine.table;
  const blockMin = [
    s.place.x ?? table.offsetX + (table.depth - size[0]) / 2,
    s.place.w ?? table.offsetW + (table.width - size[1]) / 2,
    table.top,
  ];
  const box = { min: blockMin, max: blockMin.map((v, k) => v + size[k]), size };
  const items = section.items.map((item) => {
    const b = item.oriented.bounds;
    const shift = translation(blockMin[0] + item.x - b.min[0], blockMin[1] + item.w - b.min[1], blockMin[2] + item.y - b.min[2]);
    const matrix = multiply(shift, item.oriented.matrix);
    const mesh = transformMesh(item.piece.mesh, matrix);
    return { ...item, matrix, mesh, bounds: computeBounds(mesh) };
  });
  const mesh = items.length ? mergeMeshes(items.map((item) => item.mesh)) : { positions: new Float64Array(0), indices: new Uint32Array(0) };
  const placed = items.length ? computeBounds(mesh) : { min: blockMin, max: blockMin, size: [0, 0, 0] };
  const material = materials.resolve(s.materialId);
  const checks = [...section.checks];
  if (!items.length) checks.push({ level: 'error', text: 'Le bloc est vide : coche les pièces à y mettre.' });
  else checks.push(...checkPlacement(box, placed, machine, material).filter((c) => c.level !== 'ok' || !checks.length));
  return {
    kind: 'block',
    cut: { materialId: s.materialId, path: { lead: s.lead, arc: s.arc }, gap: s.gap },
    block: box,
    mesh,
    piece: placed,
    items,
    order: section.order,
    section,
    spars: [],
    sync: [],
    checks,
  };
}
