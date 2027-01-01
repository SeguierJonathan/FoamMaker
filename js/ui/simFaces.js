// Vues en bout de la page « Simulation & G-code » : deux dessins 2D qui montrent le travail du fil sur
// chaque face de la pièce (côté gauche = face A, chariot X / Y ; côté droit = face B, chariot U / V).
// En tournage (broche rotative), une seule vue : la passe en cours, dans l'axe du fil.
// Dans ces vues, x = X machine (vers la droite) et y = hauteur (vers le haut), en mm.
// La forme des trajectoires (WirePath, Frame) est décrite dans js/cut/pathResult.js.
import { h } from './dom.js';
import { cssVar } from './theme.js';
import { shapeOutline } from '../cut/spars.js';
import { HOT_WIRE_COLOR, COLD_WIRE_COLOR } from './machineScene.js';
import { machines } from '../machine/machineStore.js';
import { wireEnds } from '../machine/machine.js';

const MARGIN = 14;                 // px : marge autour du dessin
const BLOCK_SIDE_MARGIN = 40;      // mm : place gardée à gauche et à droite du bloc pour choisir la hauteur
const BLOCK_VERTICAL_MARGIN = 20;  // mm : idem en hauteur
const CANVAS_EXTRA_HEIGHT = 28;    // px : ajoutés à la hauteur calculée (marges du dessin)
const CANVAS_MIN_HEIGHT = 90;      // px
const CANVAS_MAX_HEIGHT = 260;     // px
const HEIGHT_TOLERANCE = 2;        // px : écart toléré avant de retoucher la hauteur de la vue
const AXIS_OVERHANG = 10;          // mm : l'axe de la broche dépasse du bloc
const AXIS_DASH = [6, 3, 2, 3];    // px : trait d'axe
const TODO_DASH = [4, 3];          // px : trajet restant
const DONE_LINE_WIDTH = 2.2;       // px : trajet coupé
const WIRE_HALO_RADIUS = 7;        // px
const WIRE_DOT_RADIUS = 3.2;       // px

const PIECE_STROKE = '#4a6fc4';    // contour de la pièce, axe de la broche
const PIECE_FILL_FREED = 'rgba(122,162,247,0.85)';
const PIECE_FILL_GHOST = 'rgba(122,162,247,0.25)';
const HOLE_STROKE = '#2b2f36';
const HOLE_FILL_CUT = 'rgba(20,22,26,0.85)';
const HOLE_FILL_TODO = 'rgba(20,22,26,0.12)';
const WIRE_HALO_HOT = 'rgba(255,59,31,0.25)';
const WIRE_HALO_COLD = 'rgba(150,150,150,0.25)';

/**
 * Crée la légende et les deux vues en bout dans `pane`.
 * @param {HTMLElement} pane  volet « Vues en bout »
 * @param {{path: object|null, job: object|null}} sim  état de la simulation (lu, jamais modifié ici)
 * @param {() => void} redraw  redessine la simulation à l'instant courant (appelé quand une vue change
 *   de taille)
 * @returns {{draw: (pose: object|null, passed?: number) => void}}  draw : dessine les vues pour la position
 *   `pose` du fil (null : vues cachées) ; passed : nombre d'images de coupe déjà passées
 */
export function createFaceViews(pane, sim, redraw) {
  const faceA = createFaceCard('Côté gauche', 'face de la pièce côté chariot X / Y');
  const faceB = createFaceCard('Côté droit', 'face de la pièce côté chariot U / V');
  const legend = h('div', { class: 'face-legend card' },
    h('span', {}, h('i', { class: 'lg block' }), 'bloc'),
    h('span', {}, h('i', { class: 'lg piece' }), 'pièce'),
    h('span', {}, h('i', { class: 'lg todo' }), 'à couper'),
    h('span', {}, h('i', { class: 'lg done' }), 'coupé'));
  pane.append(legend, faceA.card, faceB.card);

  // Taille affichée des vues : gardée ici quand elle change, pour ne pas la lire à chaque image (lire
  // clientWidth après une modification de la page force le navigateur à recalculer toute la mise en page,
  // liste du G-code comprise : la lecture saccadait)
  const resizeObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const box = entry.contentRect;
      canvasSize.set(entry.target, { width: Math.round(box.width), height: Math.round(box.height) });
    }
    redraw();
  });
  resizeObserver.observe(faceA.canvas);
  resizeObserver.observe(faceB.canvas);

  // Dernier dessin demandé : refait tel quel quand le thème change
  let lastPose = null;
  let lastPassed = 0;

  function draw(pose, passed = 0) {
    lastPose = pose;
    lastPassed = passed;
    const rotary = sim.path && sim.path.mode === 'rotary';
    faceA.card.classList.toggle('hidden', !pose);
    faceB.card.classList.toggle('hidden', !pose || rotary);
    // Côté où l'opérateur voit chaque face (l'origine peut être devant lui, voir machine.js)
    const ends = machines.current ? wireEnds(machines.current) : null;
    const faceTitle = (end, fallback) => (end ? `Côté ${end.side}` : fallback);
    const faceSub = (end, fallback) => (end ? `face de la pièce côté chariot ${end.letters.replace('/', ' / ')}` : fallback);
    faceA.head.textContent = rotary ? 'Passe en cours' : faceTitle(ends && ends.L, faceA.title);
    faceA.subEl.textContent = rotary
      ? 'vue dans l’axe du fil, bloc tourné à l’angle de la broche'
      : faceSub(ends && ends.L, faceA.subtitle);
    faceB.head.textContent = faceTitle(ends && ends.R, faceB.title);
    faceB.subEl.textContent = faceSub(ends && ends.R, faceB.subtitle);
    if (!pose) return;
    drawFace(faceA, 'a', sim, pose, passed);
    if (!rotary) drawFace(faceB, 'b', sim, pose, passed);
  }

  document.addEventListener('fm:theme', () => {
    if (lastPose) draw(lastPose, lastPassed);
  });

  return { draw };
}

/** Carte d'une vue : titre, sous-titre et zone de dessin. */
function createFaceCard(title, subtitle) {
  const canvas = h('canvas', { class: 'face-canvas' });
  const head = h('h2', {}, title);
  const subEl = h('div', { class: 'p-sub' }, subtitle);
  const card = h('section', { class: 'card face-card' }, head, subEl, canvas);
  // layout : cadrage de la trajectoire affichée, gardé d'un dessin à l'autre (voir faceLayout)
  return { card, canvas, head, subEl, title, subtitle, layout: null };
}

/**
 * Dessine une vue en bout.
 * @param {object} face  carte de la vue (createFaceCard)
 * @param {'a'|'b'} side  face de la pièce montrée
 * @param {{path: object|null, job: object|null}} sim
 * @param {object} pose  position du fil (poseAt)
 * @param {number} passed  nombre d'images de coupe déjà passées
 */
function drawFace(face, side, sim, pose, passed) {
  const { path, job } = sim;
  const canvas = face.canvas;
  // Hauteur adaptée à la forme du bloc (un profil d'aile est plat)
  if (path && job) fitCanvasHeight(canvas, job.block);
  const surface = prepareCanvas(canvas);
  if (!surface) return;
  if (!path || !job) return;

  const { ctx, width, height } = surface;
  const block = job.block;
  const layout = faceLayout(face, side, path, job);
  const cutFrames = layout.cutFrames;
  // Broche : vue dans l'axe du fil, passe en cours seulement (profil de la pièce vue sous l'angle de la passe)
  const rotary = path.mode === 'rotary' ? path.rotary : null;
  let passIndex = 0;
  if (rotary) {
    path.cuts.forEach(([start], index) => {
      if (passed >= start - path.cutStart) passIndex = index;
    });
  }

  // Cadrage : bloc + départ du fil, centré dans la zone de dessin
  const { x0, x1, y0, y1 } = layout.bounds;
  const scale = Math.min((width - 2 * MARGIN) / (x1 - x0 || 1), (height - 2 * MARGIN) / (y1 - y0 || 1));
  const offsetX = (width - (x1 - x0) * scale) / 2;
  const offsetY = (height - (y1 - y0) * scale) / 2;
  const view = {
    ctx,
    scale,
    X: (x) => offsetX + (x - x0) * scale,
    Y: (y) => height - (offsetY + (y - y0) * scale),
  };

  drawBlock(view, block, path.material.color, rotary, pose);

  // Pièce (profil sans saignée)
  if (path.loops) {
    // Bloc de plusieurs pièces : chacune est libérée quand son contour est fini
    for (const loop of path.loops) drawPieceProfile(view, side === 'a' ? loop.A : loop.B, passed >= loop.doneAt - path.cutStart);
  } else {
    const profile = rotary ? rotary.passes[passIndex].loop : side === 'a' ? path.profiles.A : path.profiles.B;
    drawPieceProfile(view, profile, passed >= cutFrames.length);
  }

  // Cycles de chauffe en indices de cutFrames : [début, fin[ ; en tournage, seulement la passe en cours
  const runs = path.cuts
    .map(([start, end]) => [start - path.cutStart, end - path.cutStart + 1])
    .filter((_, index) => !rotary || index === passIndex);
  drawSparHoles(view, path, side, runs, passed);

  // Trajet restant (pointillés) et trajet coupé (rouge) : un trait par cycle de chauffe
  const points = { frames: cutFrames, side, runs };
  drawRuns(view, points, Math.max(0, passed - 1), cutFrames.length, cssVar('--muted') || '#888', 1, TODO_DASH);
  if (passed > 0) {
    drawRuns(view, points, 0, passed, HOT_WIRE_COLOR, DONE_LINE_WIDTH);
    if (passed < cutFrames.length && cutFrames[passed].cut) {
      drawCurrentSegment(view, cutFrames[passed - 1][side], pose[side]);
    }
  }
  if (pose) drawWire(view, pose[side], pose.cut);
}

/** Taille affichée de chaque vue (px CSS), tenue à jour par l'observateur de taille de createFaceViews. */
const canvasSize = new WeakMap();

/** Taille affichée d'une vue : celle gardée, sinon lue une fois (avant le premier relevé de l'observateur). */
function sizeOf(canvas) {
  let size = canvasSize.get(canvas);
  if (!size) {
    size = { width: canvas.clientWidth, height: canvas.clientHeight };
    if (size.width && size.height) canvasSize.set(canvas, size);
  }
  return size;
}

/** Donne à la zone de dessin une hauteur proportionnée au bloc. */
function fitCanvasHeight(canvas, block) {
  const size = sizeOf(canvas);
  if (!size.width) return;
  const ratio = (block.size[2] + BLOCK_VERTICAL_MARGIN) / (block.size[0] + BLOCK_SIDE_MARGIN);
  const wanted = Math.round(
    Math.max(CANVAS_MIN_HEIGHT, Math.min(CANVAS_MAX_HEIGHT, size.width * ratio + CANVAS_EXTRA_HEIGHT)),
  );
  // Changer la hauteur relance l'observateur de taille, qui met la nouvelle taille à jour
  if (Math.abs(size.height - wanted) > HEIGHT_TOLERANCE && canvas.style.height !== wanted + 'px') canvas.style.height = wanted + 'px';
}

/**
 * Ajuste la définition du canvas à sa taille affichée (écrans à haute densité) et l'efface.
 * @returns {{ctx: CanvasRenderingContext2D, width: number, height: number}|null}  dimensions en px CSS ;
 *   null si le canvas n'est pas affiché
 */
function prepareCanvas(canvas) {
  const pixelRatio = window.devicePixelRatio || 1;
  const { width, height } = sizeOf(canvas);
  if (!width || !height) return null;
  if (canvas.width !== Math.round(width * pixelRatio) || canvas.height !== Math.round(height * pixelRatio)) {
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, width, height };
}

/**
 * Images de coupe et étendue à cadrer (bloc + trajet du fil sur cette face) d'une trajectoire.
 * Le résultat ne dépend que de la trajectoire : il est gardé sur la carte tant qu'elle ne change pas,
 * au lieu d'être recalculé à chaque image de la lecture.
 * @returns {{cutFrames: object[], bounds: {x0: number, x1: number, y0: number, y1: number}}}
 */
function faceLayout(face, side, path, job) {
  const cached = face.layout;
  if (cached && cached.path === path && cached.job === job && cached.side === side) return cached;

  const block = job.block;
  const cutFrames = path.frames.slice(path.cutStart, path.cutEnd + 1);
  let x0 = block.min[0];
  let x1 = block.max[0];
  let y0 = block.min[2];
  let y1 = block.max[2];
  for (const frame of cutFrames) {
    x0 = Math.min(x0, frame[side].x);
    x1 = Math.max(x1, frame[side].x);
    y0 = Math.min(y0, frame[side].y);
    y1 = Math.max(y1, frame[side].y);
  }
  if (path.mode === 'rotary' && path.rotary) {
    const rotary = path.rotary;
    y0 = Math.min(y0, rotary.c.y - rotary.swing);
    y1 = Math.max(y1, rotary.c.y + rotary.swing);
  }
  face.layout = { path, job, side, cutFrames, bounds: { x0, x1, y0, y1 } };
  return face.layout;
}

/** Trace une ligne brisée dans le chemin courant (sans la dessiner). */
function tracePolyline({ ctx, X, Y }, points) {
  points.forEach((point, i) => {
    if (i) ctx.lineTo(X(point.x), Y(point.y));
    else ctx.moveTo(X(point.x), Y(point.y));
  });
}

/** Bloc de mousse ; en tournage, bloc vu sous l'angle de la broche, avec l'axe de rotation. */
function drawBlock(view, block, color, rotary, pose) {
  const { ctx, X, Y, scale } = view;
  ctx.fillStyle = color;
  ctx.strokeStyle = cssVar('--line-2') || '#ccd';
  ctx.lineWidth = 1;
  const blockWidth = (block.max[0] - block.min[0]) * scale;
  if (!rotary) {
    ctx.fillRect(X(block.min[0]), Y(block.max[2]), blockWidth, (block.max[2] - block.min[2]) * scale);
    ctx.strokeRect(X(block.min[0]), Y(block.max[2]), blockWidth, (block.max[2] - block.min[2]) * scale);
    return;
  }
  // Demi-hauteur apparente du bloc carré tourné à l'angle de la broche
  const angle = ((pose ? pose.r : 0) * Math.PI) / 180;
  const halfHeight = (rotary.side / 2) * (Math.abs(Math.cos(angle)) + Math.abs(Math.sin(angle)));
  ctx.fillRect(X(block.min[0]), Y(rotary.c.y + halfHeight), blockWidth, 2 * halfHeight * scale);
  ctx.strokeRect(X(block.min[0]), Y(rotary.c.y + halfHeight), blockWidth, 2 * halfHeight * scale);
  ctx.setLineDash(AXIS_DASH);
  ctx.beginPath();
  ctx.moveTo(X(block.min[0] - AXIS_OVERHANG), Y(rotary.c.y));
  ctx.lineTo(X(block.max[0] + AXIS_OVERHANG), Y(rotary.c.y));
  ctx.strokeStyle = PIECE_STROKE;
  ctx.stroke();
  ctx.setLineDash([]);
}

/** Profil de la pièce : pâle pendant la coupe, plein une fois la pièce libérée. */
function drawPieceProfile(view, profile, freed) {
  const { ctx } = view;
  ctx.beginPath();
  tracePolyline(view, profile);
  ctx.closePath();
  ctx.fillStyle = freed ? PIECE_FILL_FREED : PIECE_FILL_GHOST;
  ctx.fill();
  ctx.strokeStyle = PIECE_STROKE;
  ctx.stroke();
}

/** Clés d'aile : trou du tube (tracé plein et foncé une fois coupé). */
function drawSparHoles(view, path, side, runs, passed) {
  const { ctx, X, Y, scale } = view;
  for (const hole of path.holes || []) {
    const center = hole[side === 'a' ? 'A' : 'B'];
    // trou coupé pendant le contour : fini à l'image doneAt (sinon à la fin de son cycle)
    const isCut = hole.doneAt != null ? passed >= hole.doneAt - path.cutStart : passed >= runs[hole.cycle][1];
    ctx.beginPath();
    if (hole.shape && hole.shape.kind === 'rect') {
      tracePolyline(view, shapeOutline(center, hole.shape));
      ctx.closePath();
    } else {
      ctx.arc(X(center.x), Y(center.y), hole.r * scale, 0, Math.PI * 2);
    }
    ctx.fillStyle = isCut ? HOLE_FILL_CUT : HOLE_FILL_TODO;
    ctx.fill();
    ctx.strokeStyle = HOLE_STROKE;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

/**
 * Trajet du fil sur la face entre les images `from` (incluse) et `to` (exclue) : un trait par cycle
 * de chauffe.
 * @param {{frames: object[], side: 'a'|'b', runs: number[][]}} points  images de coupe, face et cycles
 */
function drawRuns(view, points, from, to, style, lineWidth, dash) {
  const { ctx, X, Y } = view;
  const { frames, side, runs } = points;
  ctx.setLineDash(dash || []);
  ctx.strokeStyle = style;
  ctx.lineWidth = lineWidth;
  for (const [runStart, runEnd] of runs) {
    const first = Math.max(runStart, from);
    const end = Math.min(runEnd, to);
    if (end - first < 2) continue;
    ctx.beginPath();
    for (let i = first; i < end; i++) {
      const point = frames[i][side];
      if (i === first) ctx.moveTo(X(point.x), Y(point.y));
      else ctx.lineTo(X(point.x), Y(point.y));
    }
    ctx.stroke();
  }
  ctx.setLineDash([]);
}

/** Trait en cours de coupe : de la dernière image atteinte à la position du fil. */
function drawCurrentSegment({ ctx, X, Y }, last, wire) {
  ctx.beginPath();
  ctx.moveTo(X(last.x), Y(last.y));
  ctx.lineTo(X(wire.x), Y(wire.y));
  ctx.strokeStyle = HOT_WIRE_COLOR;
  ctx.lineWidth = DONE_LINE_WIDTH;
  ctx.stroke();
}

/** Fil : un point et son halo, rouges quand il chauffe. */
function drawWire({ ctx, X, Y }, wire, hot) {
  ctx.beginPath();
  ctx.arc(X(wire.x), Y(wire.y), WIRE_HALO_RADIUS, 0, Math.PI * 2);
  ctx.fillStyle = hot ? WIRE_HALO_HOT : WIRE_HALO_COLD;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(X(wire.x), Y(wire.y), WIRE_DOT_RADIUS, 0, Math.PI * 2);
  ctx.fillStyle = hot ? HOT_WIRE_COLOR : COLD_WIRE_COLOR;
  ctx.fill();
}
