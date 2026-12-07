// Réglages de découpe d'une pièce : orientation par rapport au fil, bloc de mousse, placement sur la table.
// Une pièce = un bloc (première version).
//
// Repère « vue machine » : x = X machine (horizontal), y = W (le long du fil), z = Y machine (hauteur).
import { transformMesh, computeBounds } from '../geometry/mesh.js';
import { materials } from './materials.js';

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
    block: {
      mode: 'auto',
      margin: 10,        // de chaque côté en X
      marginTop: 10,
      marginBottom: 10,  // laisse le fil passer sous la pièce (saignée, prolongement vers les chariots)
      marginEnds: 0,     // à chaque extrémité le long du fil (en général aucune)
      size: null,        // mode manuel : { x, w, y }
      offset: { x: 0, w: 0, y: 0 }, // mode manuel : décalage de la pièce dans le bloc
    },
    place: { x: null, w: null }, // null = centré sur la table
    sparAccess: {},      // clés d'aile (définies dans Préparation) : fente d'accès de chaque tube, par identifiant
    // Broche rotative (machine 5 axes) : on = coupe en tournant le bloc ; sinon coupe normale sur la table.
    // gap : espace entre les mors et la pièce ; rough : tours d'ébauche en spirale avant la finition ;
    // step : pas angulaire (°) ; dx, dz : décalage de l'axe de rotation par rapport au centre de la pièce.
    spindle: { on: false, gap: 10, rough: 0, step: 1, dx: 0, dz: 0 },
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
  const cut = cutSettings(piece);
  if (machine && machine.type === '5axes' && cut.spindle.on) return layoutLathe(piece, machine, cut);
  const orient = orientMatrix(cut);
  const local = computeBounds(transformMesh(piece.mesh, orient));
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
  }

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

  return { cut, matrix, mesh, block, piece: pb, shift: move, spars: piece.spars || [], checks: checkJob(block, pb, machine, materials.resolve(cut.materialId)) };
}

/**
 * Mode broche : le bloc (section carrée) est serré dans le mandrin, son axe sur l'axe de la broche.
 * La pièce tourne autour d'un axe parallèle au fil passant par le centre de sa section (décalable : dx, dz).
 * Retourne le même objet que layoutJob, avec lathe : { ax, az, rMax, swing, grip:[w0, w1], tailW, gap }.
 */
function layoutLathe(piece, m, cut) {
  const orient = orientMatrix(cut);
  const om = transformMesh(piece.mesh, orient);
  const local = computeBounds(om);
  const s = m.spindle, S = cut.spindle;
  const cx = (local.min[0] + local.max[0]) / 2 + (S.dx || 0);
  const cz = (local.min[2] + local.max[2]) / 2 + (S.dz || 0);
  // Rayon de la pièce autour de l'axe de rotation
  let rMax = 0;
  const P = om.positions;
  for (let i = 0; i < P.length; i += 3) rMax = Math.max(rMax, Math.hypot(P[i] - cx, P[i + 2] - cz));
  const B = cut.block;
  const side = 2 * (rMax + Math.max(2, B.margin));     // section carrée du bloc
  const gap = Math.max(0, S.gap ?? 10);
  const len = s.jaws + gap + local.size[1] + Math.max(5, B.marginEnds || 0);
  const ax = s.x, az = s.y;
  const blockMin = [ax - side / 2, s.w, az - side / 2];
  const size = [side, len, side];
  const block = { min: blockMin, max: blockMin.map((v, k) => v + size[k]), size };
  const move = { x: ax - cx, w: s.w + s.jaws + gap - local.min[1], z: az - cz };
  const matrix = mul(trans(move.x, move.w, move.z), orient);
  const mesh = transformMesh(piece.mesh, matrix);
  const pb = computeBounds(mesh);
  const swing = (side / 2) * Math.SQRT2; // rayon balayé par les coins du bloc
  const lathe = { ax, az, rMax, swing, grip: [s.w, s.w + s.jaws], tailW: block.max[1], gap };
  return { cut, matrix, mesh, block, piece: pb, shift: move, spars: piece.spars || [], lathe, checks: checkLathe(block, pb, lathe, m, materials.resolve(cut.materialId), cut) };
}

function checkLathe(block, piece, L, m, mat, cut) {
  const out = [];
  const f = (v) => Math.round(v);
  const s = m.spindle;
  if (mat && mat.feed > m.feed.rapid) out.push({ level: 'warn', text: `La vitesse de coupe de « ${mat.name} » (${mat.feed} mm/min) dépasse la vitesse maxi de la machine : elle sera limitée à ${m.feed.rapid} mm/min.` });
  if (block.max[1] > m.span + 0.01) out.push({ level: 'error', text: `Le bloc (${f(block.size[1])} mm, mors compris) dépasse le chariot droit : il faut ${f(block.max[1] - m.span)} mm de plus entre les chariots, ou une pièce plus courte.` });
  if (L.az - L.swing < m.table.top - 0.01) out.push({ level: 'error', text: `Le bloc touche la table en tournant : ses coins balaient un rayon de ${f(L.swing)} mm, mais l’axe n’est qu’à ${f(L.az - m.table.top)} mm au-dessus de la table. Remonte l’axe de la broche ou réduis la marge.` });
  if (L.az + L.rMax > m.travel.y + 0.01) out.push({ level: 'error', text: `La pièce (rayon ${f(L.rMax)} mm) dépasse la course Y au-dessus de l’axe : le fil ne monte pas assez haut.` });
  else if (L.az + L.swing + 5 > m.travel.y) out.push({ level: 'warn', text: `Le fil ne peut pas passer au-dessus des coins du bloc en rotation (rayon ${f(L.swing)} mm) : il partira du haut de sa course, dans la mousse. Prends un bloc moins gros ou baisse l’axe.` });
  if (block.size[0] > s.capacity + 0.01) out.push({ level: 'warn', text: `Le bloc (${f(block.size[0])} mm de côté) est plus gros que la capacité du mandrin (${f(s.capacity)} mm) : prévois un moyeu collé dans la mousse.` });
  if (s.tail) out.push({ level: 'ok', text: `Contre-pointe : place-la en bout de bloc, à ${f(block.max[1])} mm du chariot gauche.` });
  if ((cut.spindle.rough || 0) === 0 && L.swing - L.rMax > 40) out.push({ level: 'warn', text: `Beaucoup de mousse à enlever (${f(L.swing - L.rMax)} mm entre les coins du bloc et la pièce) : un tour d’ébauche en spirale soulage le fil.` });
  if (!out.some((c) => c.level !== 'ok')) out.push({ level: 'ok', text: 'Le bloc tient dans le mandrin, tourne sans toucher la table, et la pièce est sous la course du fil.' });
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
