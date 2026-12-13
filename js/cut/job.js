// Réglages de découpe d'une pièce : orientation par rapport au fil, bloc de mousse, placement sur la table.
// Une pièce = un bloc (première version).
//
// Repère « vue machine » : x = X machine (horizontal), y = W (le long du fil), z = Y machine (hauteur).
import { transformMesh, computeBounds } from '../geometry/mesh.js';
import { materials } from './materials.js';
import { store } from '../core/store.js';
import { perfTime } from '../core/perfLog.js';

export function defaultCut(piece) {
  // Par défaut, la plus grande dimension de la pièce est mise le long du fil (ex. envergure d'une aile)
  const b = computeBounds(piece.mesh);
  let k = b.size.indexOf(Math.max(...b.size));
  // Un tube de carbone doit passer le long du fil : son axe l'emporte (sinon un morceau court de l'aile se couche)
  const spar = (piece.spars || [])[0];
  if (spar) {
    const d = spar.b.map((v, i) => Math.abs(v - spar.a[i])), L = Math.hypot(...d), j = d.indexOf(Math.max(...d));
    if (L > 0 && d[j] / L > 0.99) k = j;
  }
  return {
    wireAxis: ['x', 'y', 'z'][k],
    materialId: null,  // null = matériau par défaut de la bibliothèque
    rotation: 0,
    flip: false,
    // Rotation de l'aile à plat sur la table (°, autour de la verticale), méthode Lauverjat : pour une aile à
    // forte flèche, on la tourne jusqu'à mettre le bord d'attaque parallèle au fil (ou entre les deux).
    yaw: 0,
    block: {
      mode: 'auto',
      margin: 10,        // de chaque côté en X
      marginTop: 10,
      marginBottom: 10,  // laisse le fil passer sous la pièce (saignée, prolongement vers les chariots)
      marginEnds: 0,     // à chaque extrémité le long du fil (en général aucune)
      // Bloc commun (réglé dans Préparation) : les pièces qui portent le même identifiant partagent la
      // profondeur et la hauteur du bloc, chacune gardant sa position réelle (avant / arrière, hauteur) :
      // les dépouilles des tronçons d'une aile se raccordent au collage. null : bloc minimal de la pièce.
      shared: null,
      alignGroup: false, // ancienne version (bloc commun à tout le groupe), lue comme shared = groupe
      size: null,        // mode manuel : { x, w, y }
      offset: { x: 0, w: 0, y: 0 }, // mode manuel : décalage de la pièce dans le bloc
    },
    place: { x: null, w: null }, // null = centré sur la table
    sparAccess: {},      // clés d'aile (définies dans Préparation) : fente d'accès de chaque tube, par identifiant
    // Broche rotative (machine 5 axes, axe le long de X) : on = le bloc est tenu par le mandrin ; sinon coupe normale.
    // pieceAxis : axe de la pièce le long de la broche (null : le plus long) ; flip : l'autre bout dans le mandrin ;
    // gap : mousse entre les mors et la pièce ; neck : rayon du tenon qui relie la pièce au mandrin ;
    // passes : une coupe par angle de la broche (angle en °), twist : rotation pendant la coupe, du début à la fin de la pièce.
    spindle: { on: false, pieceAxis: null, flip: false, gap: 15, neck: 12, passes: [{ angle: 0, twist: 0 }, { angle: 90, twist: 0 }] },
  };
}

/** Réglages complets (valeurs par défaut pour les champs manquants). */
export function cutSettings(piece) {
  const d = defaultCut(piece);
  const c = piece.cut || {};
  return {
    ...d, ...c,
    block: { ...d.block, ...(c.block || {}), offset: { ...d.block.offset, ...((c.block || {}).offset || {}) } },
    place: { ...d.place, ...(c.place || {}) },
    sparAccess: { ...d.sparAccess, ...(c.sparAccess || {}) },
    spindle: { ...d.spindle, ...(c.spindle || {}) },
  };
}

/** Vrai si la pièce se coupe avec la broche rotative (machine 5 axes et broche activée pour la pièce). */
export function usesSpindle(piece, machine) {
  return !!machine && machine.type === '5axes' && !!cutSettings(piece).spindle.on;
}

// ------------------------------------------------------------------ matrices (column-major 4x4)
function mul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
function rotX(deg) { const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]; }
function rotY(deg) { const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]; }
function rotZ(deg) { const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; }
function trans(x, y, z) { return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]; }
const clean = (m) => m.map((v) => (Math.abs(v) < 1e-12 ? 0 : Math.abs(v - Math.round(v)) < 1e-12 ? Math.round(v) : v));

/** Orientation : l'axe choisi de la pièce passe le long du fil (y), puis rotation autour du fil, puis retournement. */
export function orientMatrix(cut) {
  let m = cut.wireAxis === 'x' ? rotZ(90) : cut.wireAxis === 'z' ? rotX(-90) : trans(0, 0, 0);
  if (cut.rotation) m = mul(rotY(cut.rotation), m);
  if (cut.flip) m = mul(rotZ(180), m);
  return clean(m);
}

/**
 * Calcule le bloc et la position de la pièce sur la machine.
 * Retourne { cut, matrix, mesh (pièce placée), block:{min,max,size}, piece:{min,max,size}, checks:[{level,text}] }.
 */
export function layoutJob(piece, machine) {
  return perfTime('placement sur la machine', () => layoutJobNow(piece, machine));
}

function layoutJobNow(piece, machine) {
  const cut = cutSettings(piece);
  if (machine && machine.type === '5axes' && cut.spindle.on) return layoutRotary(piece, machine, cut);
  const orient0 = orientMatrix(cut);
  const yaw = cut.yaw || 0;
  const orient = yaw ? mul(rotZ(yaw), orient0) : orient0; // rotation à plat après l'orientation
  const local = orientedBounds(piece.mesh, orient);
  const { size, inner } = blockFrame(piece, cut, orient, local);

  const t = machine.table;
  const bx = cut.place.x ?? t.offsetX + (t.depth - size[0]) / 2;
  const bw = cut.place.w ?? t.offsetW + (t.width - size[1]) / 2;
  const bz = t.top;
  const blockMin = [bx, bw, bz];
  const block = { min: blockMin, max: blockMin.map((v, k) => v + size[k]), size };

  // Décalage du repère de l'aile (orientée, avant placement) vers la machine : x = X, w = le long du fil, z = hauteur
  const move = { x: bx + inner[0] - local.min[0], w: bw + inner[1] - local.min[1], z: bz + inner[2] - local.min[2] };
  const matrix = mul(trans(move.x, move.w, move.z), orient);
  const mesh = transformMesh(piece.mesh, matrix);
  const pb = computeBounds(mesh);

  // Aile tournée : les nervures (profils) se lisent sur l'aile non tournée (ribMatrix), puis ribToMachine les place
  const rib = yaw ? { matrix: orient0, toMachine: mul(trans(move.x, move.w, move.z), rotZ(yaw)), yaw } : null;
  return { cut, matrix, mesh, block, piece: pb, shift: move, rib, spars: piece.spars || [], sync: piece.sync || [], checks: checkJob(block, pb, machine, materials.resolve(cut.materialId)) };
}

/**
 * Bloc de mousse de la pièce dans son propre repère (celui de Préparation), sans machine :
 * { min, max, size (x, y, z du modèle), sizeCut: [profondeur, longueur le long du fil, hauteur], wireAxis }.
 * L'orientation ne fait que des quarts de tour : le bloc reste aligné sur les axes du modèle.
 */
export function blockBox(piece) {
  const cut = cutSettings(piece);
  const orient = orientMatrix(cut);
  const local = orientedBounds(piece.mesh, orient);
  const { size, inner } = blockFrame(piece, cut, orient, local);
  // coins du bloc dans le repère orienté, ramenés dans le repère du modèle (inverse d'une rotation = transposée)
  const o = local.min.map((v, k) => v - inner[k]);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < 8; i++) {
    const q = [0, 1, 2].map((k) => o[k] + ((i >> k) & 1 ? size[k] : 0));
    for (let r = 0; r < 3; r++) {
      const v = orient[r * 4] * q[0] + orient[r * 4 + 1] * q[1] + orient[r * 4 + 2] * q[2];
      min[r] = Math.min(min[r], v); max[r] = Math.max(max[r], v);
    }
  }
  return { min, max, size: max.map((v, k) => v - min[k]), sizeCut: size, wireAxis: cut.wireAxis };
}

/** Taille du bloc [x, w, y] (repère orienté) et position du min de la pièce dans le bloc. */
function blockFrame(piece, cut, orient, local) {
  const B = cut.block;
  const P = local.size; // [x, w, y]
  let size, inner; // inner : position du min de la pièce dans le bloc
  if (B.mode === 'manual' && B.size) {
    size = [B.size.x, B.size.w, B.size.y];
    inner = [
      (size[0] - P[0]) / 2 + (B.offset.x || 0),
      (size[1] - P[1]) / 2 + (B.offset.w || 0),
      B.marginBottom + (B.offset.y || 0),
    ];
  } else {
    size = [P[0] + 2 * B.margin, P[1] + 2 * B.marginEnds, P[2] + B.marginTop + B.marginBottom];
    inner = [B.margin, B.marginEnds, B.marginBottom];
    const U = sharedBounds(piece, orient);
    if (U) {
      // Profondeur et hauteur de l'ensemble du groupe ; la pièce garde sa place dans l'ensemble
      size[0] = U.size[0] + 2 * B.margin;
      size[2] = U.size[2] + B.marginTop + B.marginBottom;
      inner[0] = B.margin + (local.min[0] - U.min[0]);
      inner[2] = B.marginBottom + (local.min[2] - U.min[2]);
    }
  }
  return { size, inner };
}

// Encombrement des pièces orientées, gardé par maillage (la liste des pièces recalcule souvent)
const orientedCache = new WeakMap();
function orientedBounds(mesh, orient) {
  const key = orient.join(',');
  let m = orientedCache.get(mesh);
  if (!m) { m = new Map(); orientedCache.set(mesh, m); }
  if (!m.has(key)) m.set(key, computeBounds(transformMesh(mesh, orient)));
  return m.get(key);
}

/** Identifiant du bloc commun de la pièce (null : bloc à elle seule). */
export function sharedKey(piece) {
  const B = (piece.cut && piece.cut.block) || {}; // lu tel quel (cutSettings recalcule l'encombrement : trop lent ici)
  if (B.mode === 'manual') return null;
  if (B.shared) return B.shared;
  return B.alignGroup && piece.groupId != null ? 'g:' + piece.groupId : null;
}

/** Pièces qui partagent le bloc de `piece` (elle comprise), ou [piece] seule. */
export function blockMembers(piece) {
  const k = sharedKey(piece);
  if (!k) return [piece];
  const list = store.pieces.filter((p) => p.id === piece.id || sharedKey(p) === k);
  return list.length ? list : [piece];
}

/**
 * Encombrement de toutes les pièces du bloc commun de `piece`, avec l'orientation de `piece`
 * (les pièces gardent leurs positions relatives d'origine). null si la pièce a son propre bloc.
 */
function sharedBounds(piece, orient) {
  const list = blockMembers(piece);
  if (list.length < 2) return null;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of list) {
    const b = orientedBounds(p.mesh, orient);
    for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], b.min[k]); max[k] = Math.max(max[k], b.max[k]); }
  }
  return { min, max, size: max.map((v, k) => v - min[k]) };
}

/** Axe de la pièce mis le long de la broche (X machine) ; les deux autres suivent en ordre circulaire (fil, hauteur). */
export function rotaryAxisOf(piece, cut) {
  if (cut.spindle.pieceAxis) return cut.spindle.pieceAxis;
  const b = computeBounds(piece.mesh);
  return ['x', 'y', 'z'][b.size.indexOf(Math.max(...b.size))];
}
function rotaryOrient(axis, flip) {
  let m = axis === 'y' ? [0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1]
    : axis === 'z' ? [0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1]
      : trans(0, 0, 0);
  if (flip) m = mul(rotZ(180), m);
  return clean(m);
}

/**
 * Mode broche (5 axes) : le bloc, barreau de section carrée, est serré par un bout dans le mandrin.
 * L'axe de la pièce choisi suit l'axe de la broche (X) ; le centre de sa section est sur l'axe.
 * La pièce commence après les mors et l'espace « gap » ; un tenon de rayon « neck » la relie au mandrin.
 * Retourne le même objet que layoutJob, avec rotary : { c:{w,y}, faceX, xJ, x0, x1, side, swing, neck }.
 */
function layoutRotary(piece, m, cut) {
  const S = cut.spindle, s = m.spindle;
  const orient = rotaryOrient(rotaryAxisOf(piece, cut), S.flip);
  const local = computeBounds(transformMesh(piece.mesh, orient));
  const B = cut.block;
  const margin = Math.max(2, B.margin);
  const side = Math.max(local.size[1], local.size[2]) + 2 * margin;
  const gap = Math.max(2, S.gap ?? 15);
  const x0 = s.faceX + s.jaws + gap;
  const len = s.jaws + gap + local.size[0] + Math.max(5, B.marginEnds || 0);
  const blockMin = [s.faceX, s.axisW - side / 2, s.axisY - side / 2];
  const size = [len, side, side];
  const block = { min: blockMin, max: blockMin.map((v, k) => v + size[k]), size };
  const move = { x: x0 - local.min[0], w: s.axisW - (local.min[1] + local.max[1]) / 2, z: s.axisY - (local.min[2] + local.max[2]) / 2 };
  const matrix = mul(trans(move.x, move.w, move.z), orient);
  const mesh = transformMesh(piece.mesh, matrix);
  const pb = computeBounds(mesh);
  const rotary = {
    c: { w: s.axisW, y: s.axisY }, faceX: s.faceX, xJ: s.faceX + s.jaws + Math.min(2, gap / 2), x0, x1: pb.max[0],
    side, swing: (side / 2) * Math.SQRT2, neck: Math.max(1, S.neck ?? 12),
  };
  return { cut, matrix, mesh, block, piece: pb, shift: move, spars: piece.spars || [], rotary, checks: checkRotary(block, rotary, m, materials.resolve(cut.materialId), cut, piece) };
}

function checkRotary(block, R, m, mat, cut, piece) {
  const out = [];
  const f = (v) => Math.round(v);
  const s = m.spindle;
  if (mat && mat.feed > m.feed.rapid) out.push({ level: 'warn', text: `La vitesse de coupe de « ${mat.name} » (${mat.feed} mm/min) dépasse la vitesse maxi de la machine : elle sera limitée à ${m.feed.rapid} mm/min.` });
  if (R.c.y - R.swing < m.table.top - 0.01) out.push({ level: 'error', text: `Le bloc touche la table en tournant : ses coins balaient un rayon de ${f(R.swing)} mm, mais l’axe n’est qu’à ${f(R.c.y - m.table.top)} mm au-dessus de la table. Remonte l’axe de la broche ou réduis la marge.` });
  if (R.c.y + R.swing + 5 > m.travel.y) out.push({ level: 'error', text: `Le fil ne peut pas passer au-dessus du bloc en rotation (rayon ${f(R.swing)} mm) : course Y trop courte. Prends un bloc moins gros ou baisse l’axe.` });
  if (block.min[1] < 0 || block.max[1] > m.span) out.push({ level: 'error', text: 'Le bloc dépasse un des chariots le long du fil : rapproche l’axe de la broche du milieu ou réduis le bloc.' });
  if (block.max[0] + 15 > m.travel.x) out.push({ level: 'error', text: `Le bloc (${f(block.size[0])} mm, mors compris) est trop long : le fil doit pouvoir passer derrière son bout (X = ${f(block.max[0] + 15)} mm, course ${m.travel.x} mm).` });
  if (block.size[1] > s.capacity + 0.01) out.push({ level: 'warn', text: `Le bloc (${f(block.size[1])} mm de côté) est plus gros que la capacité du mandrin (${f(s.capacity)} mm) : prévois un moyeu collé dans la mousse.` });
  if ((piece.spars || []).length) out.push({ level: 'warn', text: 'Les clés d’aile ne sont pas percées en mode broche : désactive la broche pour les couper.' });
  if (!cut.spindle.passes || !cut.spindle.passes.length) out.push({ level: 'error', text: 'Ajoute au moins une passe (un angle de la broche).' });
  if (!out.some((c) => c.level !== 'ok')) out.push({ level: 'ok', text: 'Le bloc tient dans le mandrin, tourne sans toucher la table, et le fil passe autour.' });
  out.push({ level: 'ok', text: `Laisse un tenon de ${f(2 * R.neck)} mm entre le mandrin et la pièce : coupe-le à la main à la fin.` });
  return out;
}
function checkJob(block, piece, m, mat) {
  const out = [];
  if (mat && mat.feed > m.feed.rapid) out.push({ level: 'warn', text: `La vitesse de coupe de « ${mat.name} » (${mat.feed} mm/min) dépasse la vitesse maxi de la machine : elle sera limitée à ${m.feed.rapid} mm/min.` });
  const t = m.table;
  const f = (v) => Math.round(v);
  if (block.min[1] < -0.01 || block.max[1] > m.span + 0.01) {
    out.push({ level: 'error', text: `Le bloc (${f(block.size[1])} mm le long du fil) ne tient pas entre les chariots (${f(m.span)} mm).` });
  }
  if (piece.min[2] < -0.01) out.push({ level: 'error', text: `Le bas de la pièce est ${f(-piece.min[2])} mm sous la position Y = 0 : le fil ne peut pas descendre assez bas.` });
  if (piece.max[2] > m.travel.y + 0.01) out.push({ level: 'error', text: `La pièce dépasse la course Y de ${f(piece.max[2] - m.travel.y)} mm.` });
  if (block.max[2] > m.travel.y + 0.01) out.push({ level: 'warn', text: 'Le dessus du bloc est plus haut que la course Y : le fil ne pourra pas passer au-dessus.' });
  if (piece.min[0] < -0.01 || piece.max[0] > m.travel.x + 0.01) out.push({ level: 'error', text: 'La pièce sort de la course X : déplace le bloc sur la table.' });
  else if (block.min[0] < 0 || block.max[0] > m.travel.x) out.push({ level: 'warn', text: 'Le bloc déborde de la course X : le fil ne pourra pas en faire le tour complet.' });
  const onTable = block.min[0] >= t.offsetX - 0.01 && block.max[0] <= t.offsetX + t.depth + 0.01
    && block.min[1] >= t.offsetW - 0.01 && block.max[1] <= t.offsetW + t.width + 0.01;
  if (!onTable) out.push({ level: 'warn', text: 'Le bloc dépasse de la table.' });
  if (!out.length) out.push({ level: 'ok', text: 'Le bloc tient sur la table et la pièce est dans les courses de la machine.' });
  return out;
}

export function worstLevel(checks) {
  return checks.some((c) => c.level === 'error') ? 'error' : checks.some((c) => c.level === 'warn') ? 'warn' : 'ok';
}
