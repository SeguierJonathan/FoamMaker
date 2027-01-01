// Réglages de découpe d'une pièce : orientation par rapport au fil, bloc de mousse, placement sur la table.
// Une pièce = un bloc (première version).
//
// Repère « vue machine » : x = X machine (horizontal), y = W (le long du fil), z = Y machine (hauteur).
import { transformMesh, computeBounds } from '../geometry/mesh.js';
import { multiply, rotationX, rotationY, rotationZ, translation } from '../geometry/matrix.js';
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
    const delta = spar.b.map((v, i) => Math.abs(v - spar.a[i]));
    const length = Math.hypot(...delta), main = delta.indexOf(Math.max(...delta));
    if (length > 0 && delta[main] / length > 0.99) k = main;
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
    spindle: {
      on: false,
      pieceAxis: null,
      flip: false,
      gap: 15,
      neck: 12,
      passes: [{ angle: 0, twist: 0 }, { angle: 90, twist: 0 }],
    },
  };
}

/** Réglages complets (valeurs par défaut pour les champs manquants). */
export function cutSettings(piece) {
  const d = defaultCut(piece);
  const c = piece.cut || {};
  return {
    ...d,
    ...c,
    block: {
      ...d.block,
      ...(c.block || {}),
      offset: { ...d.block.offset, ...((c.block || {}).offset || {}) },
    },
    place: { ...d.place, ...(c.place || {}) },
    sparAccess: { ...d.sparAccess, ...(c.sparAccess || {}) },
    spindle: { ...d.spindle, ...(c.spindle || {}) },
  };
}

/** Vrai si la pièce se coupe avec la broche rotative (machine 5 axes et broche activée pour la pièce). */
export function usesSpindle(piece, machine) {
  return !!machine && machine.type === '5axes' && !!cutSettings(piece).spindle.on;
}

// ------------------------------------------------------------------ orientation

const IDENTITY = translation(0, 0, 0);

/** Efface le bruit numérique des quarts de tour (cos 90° = 6e-17 devient 0). */
function clean(matrix) {
  return matrix.map((v) => {
    if (Math.abs(v) < 1e-12) return 0;
    return Math.abs(v - Math.round(v)) < 1e-12 ? Math.round(v) : v;
  });
}

/**
 * Orientation de la pièce pour la coupe : l'axe choisi passe le long du fil (y), puis rotation autour
 * du fil, puis retournement.
 */
export function orientMatrix(cut) {
  let m = IDENTITY;
  if (cut.wireAxis === 'x') m = rotationZ(90);
  else if (cut.wireAxis === 'z') m = rotationX(-90);
  if (cut.rotation) m = multiply(rotationY(cut.rotation), m);
  if (cut.flip) m = multiply(rotationZ(180), m);
  return clean(m);
}

/** Encombrement des pièces orientées, gardé par maillage (la liste des pièces le redemande souvent). */
const orientedCache = new WeakMap();

function orientedBounds(mesh, orient) {
  const key = orient.join(',');
  let byOrientation = orientedCache.get(mesh);
  if (!byOrientation) {
    byOrientation = new Map();
    orientedCache.set(mesh, byOrientation);
  }
  if (!byOrientation.has(key)) byOrientation.set(key, computeBounds(transformMesh(mesh, orient)));
  return byOrientation.get(key);
}

// ------------------------------------------------------------------ placement sur la table

/**
 * Calcule le bloc et la position de la pièce sur la machine.
 * @returns {{
 *   cut: object,            réglages complets de la pièce
 *   matrix: number[],       modèle -> machine
 *   mesh: object,           pièce placée (x = X machine, y = le long du fil, z = hauteur)
 *   block: {min, max, size},
 *   piece: {min, max, size}, encombrement de la pièce placée
 *   shift: {x, w, z},       déplacement de la pièce orientée vers sa place sur la machine
 *   rib: object|null,       aile tournée à plat : { matrix, toMachine, yaw } (voir plus bas)
 *   rotary?: object,        coupe sur la broche rotative (voir layoutRotary)
 *   spars: Array, sync: Array,
 *   checks: Array<{level, text}>
 * }}
 */
export function layoutJob(piece, machine) {
  return perfTime('placement sur la machine', () => layoutJobNow(piece, machine));
}

function layoutJobNow(piece, machine) {
  const cut = cutSettings(piece);
  if (machine && machine.type === '5axes' && cut.spindle.on) return layoutRotary(piece, machine, cut);

  const ribOrient = orientMatrix(cut);
  const yaw = cut.yaw || 0;
  const orient = yaw ? multiply(rotationZ(yaw), ribOrient) : ribOrient; // rotation à plat après l'orientation
  const local = orientedBounds(piece.mesh, orient);
  const { size, inner } = blockFrame(piece, cut, orient, local);

  const table = machine.table;
  const blockMin = [
    cut.place.x ?? table.offsetX + (table.depth - size[0]) / 2,
    cut.place.w ?? table.offsetW + (table.width - size[1]) / 2,
    table.top,
  ];
  const block = { min: blockMin, max: blockMin.map((v, k) => v + size[k]), size };

  // De la pièce orientée (avant placement) vers la machine : x = X, w = le long du fil, z = hauteur
  const shift = {
    x: blockMin[0] + inner[0] - local.min[0],
    w: blockMin[1] + inner[1] - local.min[1],
    z: blockMin[2] + inner[2] - local.min[2],
  };
  const toPlace = translation(shift.x, shift.w, shift.z);
  const matrix = multiply(toPlace, orient);
  const mesh = transformMesh(piece.mesh, matrix);
  const placed = computeBounds(mesh);

  // Aile tournée à plat : les nervures (profils) se lisent sur l'aile non tournée (rib.matrix : modèle ->
  // repère des nervures), puis rib.toMachine place chaque point sur la machine.
  const rib = yaw ? { matrix: ribOrient, toMachine: multiply(toPlace, rotationZ(yaw)), yaw } : null;
  return {
    cut,
    matrix,
    mesh,
    block,
    piece: placed,
    shift,
    rib,
    spars: piece.spars || [],
    sync: piece.sync || [],
    entry: piece.entry || null, // point d'entrée du fil choisi dans Préparation (pathLead.js)
    checks: checkJob(block, placed, machine, materials.resolve(cut.materialId)),
  };
}

// ------------------------------------------------------------------ bloc de mousse

/**
 * Bloc de mousse de la pièce dans son propre repère (celui de Préparation), sans machine.
 * L'orientation ne fait que des quarts de tour : le bloc reste aligné sur les axes du modèle.
 * @returns {{min, max, size, sizeCut: number[], wireAxis: string}}
 *   size : x, y, z du modèle ; sizeCut : [profondeur, longueur le long du fil, hauteur]
 */
export function blockBox(piece) {
  const cut = cutSettings(piece);
  const orient = orientMatrix(cut);
  const local = orientedBounds(piece.mesh, orient);
  const { size, inner } = blockFrame(piece, cut, orient, local);
  // Coins du bloc dans le repère orienté, ramenés dans le repère du modèle (inverse d'une rotation =
  // transposée)
  const origin = local.min.map((v, k) => v - inner[k]);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let corner = 0; corner < 8; corner++) {
    const q = [0, 1, 2].map((k) => origin[k] + ((corner >> k) & 1 ? size[k] : 0));
    for (let r = 0; r < 3; r++) {
      const v = orient[r * 4] * q[0] + orient[r * 4 + 1] * q[1] + orient[r * 4 + 2] * q[2];
      min[r] = Math.min(min[r], v);
      max[r] = Math.max(max[r], v);
    }
  }
  return { min, max, size: max.map((v, k) => v - min[k]), sizeCut: size, wireAxis: cut.wireAxis };
}

/**
 * Taille du bloc et place de la pièce dedans, dans le repère orienté [x, w, y].
 * @returns {{size: number[], inner: number[]}}  inner : position du coin min de la pièce dans le bloc
 */
function blockFrame(piece, cut, orient, local) {
  const settings = cut.block;
  const pieceSize = local.size;
  if (settings.mode === 'manual' && settings.size) {
    const size = [settings.size.x, settings.size.w, settings.size.y];
    const inner = [
      (size[0] - pieceSize[0]) / 2 + (settings.offset.x || 0),
      (size[1] - pieceSize[1]) / 2 + (settings.offset.w || 0),
      settings.marginBottom + (settings.offset.y || 0),
    ];
    return { size, inner };
  }
  const size = [
    pieceSize[0] + 2 * settings.margin,
    pieceSize[1] + 2 * settings.marginEnds,
    pieceSize[2] + settings.marginTop + settings.marginBottom,
  ];
  const inner = [settings.margin, settings.marginEnds, settings.marginBottom];
  const shared = sharedBounds(piece, orient);
  if (shared) {
    // Profondeur et hauteur de l'ensemble des pièces du bloc commun ; la pièce garde sa place dans l'ensemble
    size[0] = shared.size[0] + 2 * settings.margin;
    size[2] = shared.size[2] + settings.marginTop + settings.marginBottom;
    inner[0] = settings.margin + (local.min[0] - shared.min[0]);
    inner[2] = settings.marginBottom + (local.min[2] - shared.min[2]);
  }
  return { size, inner };
}

/** Identifiant du bloc commun de la pièce (null : bloc à elle seule). */
export function sharedKey(piece) {
  // Lu tel quel : cutSettings recalculerait l'encombrement de la pièce, trop lent ici
  const settings = (piece.cut && piece.cut.block) || {};
  if (settings.mode === 'manual') return null;
  if (settings.shared) return settings.shared;
  return settings.alignGroup && piece.groupId != null ? 'g:' + piece.groupId : null;
}

/** Pièces qui partagent le bloc de `piece` (elle comprise), ou [piece] seule. */
export function blockMembers(piece) {
  const key = sharedKey(piece);
  if (!key) return [piece];
  const members = store.pieces.filter((p) => p.id === piece.id || sharedKey(p) === key);
  return members.length ? members : [piece];
}

/**
 * Encombrement de toutes les pièces du bloc commun de `piece`, avec l'orientation de `piece`
 * (les pièces gardent leurs positions relatives d'origine). null si la pièce a son propre bloc.
 */
function sharedBounds(piece, orient) {
  const members = blockMembers(piece);
  if (members.length < 2) return null;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const member of members) {
    const b = orientedBounds(member.mesh, orient);
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], b.min[k]);
      max[k] = Math.max(max[k], b.max[k]);
    }
  }
  return { min, max, size: max.map((v, k) => v - min[k]) };
}

// ------------------------------------------------------------------ broche rotative (machine 5 axes)

/** Axe de la pièce mis le long de la broche (X machine) : celui qui est choisi, sinon le plus long. */
export function rotaryAxisOf(piece, cut) {
  if (cut.spindle.pieceAxis) return cut.spindle.pieceAxis;
  const b = computeBounds(piece.mesh);
  return ['x', 'y', 'z'][b.size.indexOf(Math.max(...b.size))];
}

/** L'axe choisi de la pièce va sur X ; les deux autres suivent en ordre circulaire (fil, hauteur). */
function rotaryOrient(axis, flip) {
  let m = IDENTITY;
  if (axis === 'y') m = [0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1];
  else if (axis === 'z') m = [0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1];
  if (flip) m = multiply(rotationZ(180), m);
  return clean(m);
}

/**
 * Mode broche (5 axes) : le bloc, barreau de section carrée, est serré par un bout dans le mandrin.
 * L'axe de la pièce choisi suit l'axe de la broche (X) ; le centre de sa section est sur l'axe.
 * La pièce commence après les mors et l'espace « gap » ; un tenon de rayon « neck » la relie au mandrin.
 * Retourne le même objet que layoutJob, avec en plus
 * rotary : {
 *   c: {w, y}   position de l'axe de la broche (le long du fil, hauteur)
 *   faceX       face du mandrin
 *   xJ          X où le fil descend, juste après les mors
 *   x0, x1      début et fin de la pièce le long de l'axe
 *   side        côté du barreau
 *   swing       rayon balayé par les coins du barreau
 *   neck        rayon du tenon
 * }
 */
function layoutRotary(piece, machine, cut) {
  const settings = cut.spindle, spindle = machine.spindle;
  const orient = rotaryOrient(rotaryAxisOf(piece, cut), settings.flip);
  const local = computeBounds(transformMesh(piece.mesh, orient));
  const margin = Math.max(2, cut.block.margin);
  const side = Math.max(local.size[1], local.size[2]) + 2 * margin;
  const gap = Math.max(2, settings.gap ?? 15);
  const x0 = spindle.faceX + spindle.jaws + gap;
  const length = spindle.jaws + gap + local.size[0] + Math.max(5, cut.block.marginEnds || 0);

  const blockMin = [spindle.faceX, spindle.axisW - side / 2, spindle.axisY - side / 2];
  const size = [length, side, side];
  const block = { min: blockMin, max: blockMin.map((v, k) => v + size[k]), size };

  const shift = {
    x: x0 - local.min[0],
    w: spindle.axisW - (local.min[1] + local.max[1]) / 2,
    z: spindle.axisY - (local.min[2] + local.max[2]) / 2,
  };
  const matrix = multiply(translation(shift.x, shift.w, shift.z), orient);
  const mesh = transformMesh(piece.mesh, matrix);
  const placed = computeBounds(mesh);
  const rotary = {
    c: { w: spindle.axisW, y: spindle.axisY },
    faceX: spindle.faceX,
    xJ: spindle.faceX + spindle.jaws + Math.min(2, gap / 2),
    x0,
    x1: placed.max[0],
    side,
    swing: (side / 2) * Math.SQRT2,
    neck: Math.max(1, settings.neck ?? 12),
  };
  const material = materials.resolve(cut.materialId);
  return {
    cut,
    matrix,
    mesh,
    block,
    piece: placed,
    shift,
    spars: piece.spars || [],
    rotary,
    checks: checkRotary(block, rotary, machine, material, cut, piece),
  };
}

// ------------------------------------------------------------------ contrôles

/** Petit carnet de messages : `error(texte)`, `warn(texte)`, `ok(texte)` ajoutent à `list`. */
function checkList() {
  const list = [];
  const add = (level) => (text) => list.push({ level, text });
  return { list, error: add('error'), warn: add('warn'), ok: add('ok') };
}

function feedWarning(material, machine) {
  return `La vitesse de coupe de « ${material.name} » (${material.feed} mm/min) dépasse la vitesse maxi de la machine : elle sera limitée à ${machine.feed.rapid} mm/min.`;
}

function checkRotary(block, rotary, machine, material, cut, piece) {
  const { list, error, warn, ok } = checkList();
  const mm = (v) => Math.round(v);
  const { travel, table, spindle } = machine;
  const axisY = rotary.c.y, swing = rotary.swing;

  if (material && material.feed > machine.feed.rapid) warn(feedWarning(material, machine));
  if (axisY - swing < table.top - 0.01) {
    error(`Le bloc touche la table en tournant : ses coins balaient un rayon de ${mm(swing)} mm, mais l’axe n’est qu’à ${mm(axisY - table.top)} mm au-dessus de la table. Remonte l’axe de la broche ou réduis la marge.`);
  }
  if (axisY + swing + 5 > travel.y) {
    error(`Le fil ne peut pas passer au-dessus du bloc en rotation (rayon ${mm(swing)} mm) : course Y trop courte. Prends un bloc moins gros ou baisse l’axe.`);
  }
  if (block.min[1] < 0 || block.max[1] > machine.span) {
    error('Le bloc dépasse un des chariots le long du fil : rapproche l’axe de la broche du milieu ou réduis le bloc.');
  }
  if (block.max[0] + 15 > travel.x) {
    error(`Le bloc (${mm(block.size[0])} mm, mors compris) est trop long : le fil doit pouvoir passer derrière son bout (X = ${mm(block.max[0] + 15)} mm, course ${travel.x} mm).`);
  }
  if (block.size[1] > spindle.capacity + 0.01) {
    warn(`Le bloc (${mm(block.size[1])} mm de côté) est plus gros que la capacité du mandrin (${mm(spindle.capacity)} mm) : prévois un moyeu collé dans la mousse.`);
  }
  if ((piece.spars || []).length) {
    warn('Les clés d’aile ne sont pas percées en mode broche : désactive la broche pour les couper.');
  }
  if (!cut.spindle.passes || !cut.spindle.passes.length) error('Ajoute au moins une passe (un angle de la broche).');
  if (!list.some((c) => c.level !== 'ok')) {
    ok('Le bloc tient dans le mandrin, tourne sans toucher la table, et le fil passe autour.');
  }
  ok(`Laisse un tenon de ${mm(2 * rotary.neck)} mm entre le mandrin et la pièce : coupe-le à la main à la fin.`);
  return list;
}

function checkJob(block, piece, machine, material) {
  const { list, error, warn, ok } = checkList();
  const mm = (v) => Math.round(v);
  const { travel, table, span } = machine;

  if (material && material.feed > machine.feed.rapid) warn(feedWarning(material, machine));
  if (block.min[1] < -0.01 || block.max[1] > span + 0.01) {
    error(`Le bloc (${mm(block.size[1])} mm le long du fil) ne tient pas entre les chariots (${mm(span)} mm).`);
  }
  if (piece.min[2] < -0.01) {
    error(`Le bas de la pièce est ${mm(-piece.min[2])} mm sous la position Y = 0 : le fil ne peut pas descendre assez bas.`);
  }
  if (piece.max[2] > travel.y + 0.01) error(`La pièce dépasse la course Y de ${mm(piece.max[2] - travel.y)} mm.`);
  if (block.max[2] > travel.y + 0.01) {
    warn('Le dessus du bloc est plus haut que la course Y : le fil ne pourra pas passer au-dessus.');
  }
  if (piece.min[0] < -0.01 || piece.max[0] > travel.x + 0.01) {
    error('La pièce sort de la course X : déplace le bloc sur la table.');
  } else if (block.min[0] < 0 || block.max[0] > travel.x) {
    warn('Le bloc déborde de la course X : le fil ne pourra pas en faire le tour complet.');
  }
  const onTable = block.min[0] >= table.offsetX - 0.01
    && block.max[0] <= table.offsetX + table.depth + 0.01
    && block.min[1] >= table.offsetW - 0.01
    && block.max[1] <= table.offsetW + table.width + 0.01;
  if (!onTable) warn('Le bloc dépasse de la table.');
  if (!list.length) ok('Le bloc tient sur la table et la pièce est dans les courses de la machine.');
  return list;
}

/** Niveau le plus grave d'une liste de contrôles. */
export function worstLevel(checks) {
  if (checks.some((c) => c.level === 'error')) return 'error';
  return checks.some((c) => c.level === 'warn') ? 'warn' : 'ok';
}

/** Contrôles de placement d'un bloc sur la machine (aussi pour les blocs de plusieurs pièces, cut/blocks.js). */
export { checkJob as checkPlacement };
