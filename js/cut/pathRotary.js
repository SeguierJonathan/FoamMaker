// Trajectoire en tournage : le bloc est tenu par la broche rotative (machine 5 axes).
//
// L'axe de la broche suit X (perpendiculaire au fil), à la hauteur c.y et à la position c.w le long du fil.
// Pour un angle r (°), un point du bloc (w, y) est vu sur la machine tourné de r autour de l'axe.
// Chaque passe : la broche est mise à un angle, le fil suit la silhouette de la pièce vue dans l'axe du
// fil (comme une coupe normale), en laissant un tenon qui relie la pièce au mandrin. Avec une torsion,
// la broche tourne pendant la coupe, proportionnellement à l'avance le long de la pièce (pièces vrillées).
// Images : { a, b, L, R, cut, t, r, pass } avec r l'angle de la broche en degrés.
import { silhouetteLoop, offsetLoop } from '../geometry/section.js';
import { frNumber } from '../core/format.js';
import { failedPath } from './pathResult.js';

const HOME = { x: 0, y: 0 };
const fail = (text) => failedPath(text, 'rotary', 'rotary', 'broche rotative');

/** Point machine (w le long du fil, y hauteur) -> repère du bloc pour un angle r (°) de la broche autour de c. */
export function rotaryLocal(w, y, r, c) {
  const angle = (r * Math.PI) / 180, cos = Math.cos(angle), sin = Math.sin(angle);
  const dw = w - c.w, dy = y - c.y;
  return { w: c.w + dw * cos + dy * sin, y: c.y - dw * sin + dy * cos };
}

/** Maillage tourné de r (°) autour de l'axe de la broche (position sur la machine quand la broche est à r). */
function rotateMesh(mesh, r, c) {
  const angle = (r * Math.PI) / 180, cos = Math.cos(angle), sin = Math.sin(angle);
  const src = mesh.positions, out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    const dw = src[i + 1] - c.w, dy = src[i + 2] - c.y;
    out[i] = src[i];
    out[i + 1] = c.w + dw * cos - dy * sin;
    out[i + 2] = c.y + dw * sin + dy * cos;
  }
  return { positions: out, indices: mesh.indices };
}

/**
 * Premier croisement (x le plus petit, x > x0) de la droite horizontale y avec le contour.
 * @returns {{x:number, i:number, u:number}|null}  i : segment croisé, u : position sur ce segment
 */
function hitRight(loop, x0, y) {
  let best = null;
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i], q = loop[(i + 1) % loop.length];
    if ((p.y - y) * (q.y - y) > 0 || p.y === q.y) continue;
    const u = (y - p.y) / (q.y - p.y), x = p.x + (q.x - p.x) * u;
    if (x > x0 && (!best || x < best.x)) best = { x, i, u };
  }
  return best;
}

/**
 * Chemin d'une passe : du tenon (haut) au tenon (bas) en contournant la pièce par son bout arrière.
 * @param {Array} K  silhouette décalée de la demi-saignée
 * @param {object} top  croisement du contour avec le haut du tenon (hitRight)
 * @param {object} bottom  croisement avec le bas du tenon
 * @returns {{over: Array, under: Array}}  dessus (du tenon au bout arrière) et dessous (du bout au tenon)
 */
function passAroundPiece(K, top, bottom) {
  const n = K.length;
  // Point le plus en arrière du contour : le fil ressort par là, vers l'arrière du bloc
  let rear = 0;
  for (let i = 1; i < n; i++) if (K[i].x > K[rear].x) rear = i;
  const pointAt = (hit) => {
    const p = K[hit.i], q = K[(hit.i + 1) % n];
    return { x: p.x + (q.x - p.x) * hit.u, y: p.y + (q.y - p.y) * hit.u };
  };
  // Parcours du contour dans un sens (+1 ou -1), du croisement haut au croisement bas
  const walk = (dir) => {
    const pts = [pointAt(top)];
    const stop = dir > 0 ? bottom.i : (bottom.i + 1) % n;
    let i = dir > 0 ? (top.i + 1) % n : top.i;
    let passedRear = false;
    for (let guard = 0; guard <= n; guard++) {
      pts.push(K[i]);
      if (i === rear) passedRear = true;
      if (i === stop) break;
      i = (i + dir + n) % n;
    }
    pts.push(pointAt(bottom));
    return { pts, passedRear };
  };
  let path;
  if (top.i === bottom.i) {
    // Les deux croisements sur le même segment : un seul sens ne repasse pas entre eux
    path = walk(bottom.u > top.u ? -1 : 1);
  } else {
    path = walk(1);
    if (!path.passedRear) path = walk(-1);
  }
  const turn = path.passedRear ? path.pts.indexOf(K[rear]) : path.pts.length - 1;
  return { over: path.pts.slice(0, turn + 1), under: path.pts.slice(turn) };
}

/**
 * Prépare les passes : silhouette de la pièce pour chaque angle de la broche, et chemin du fil.
 * @returns {{passes: object[]}|{error: string}}
 */
function planPasses(job, kerf, checks) {
  const { rotary, mesh } = job;
  const center = rotary.c;
  const neckY = rotary.neck + kerf / 2;
  const requested = job.cut.spindle.passes && job.cut.spindle.passes.length
    ? job.cut.spindle.passes
    : [{ angle: 0, twist: 0 }];
  const passes = [];
  for (const [k, pass] of requested.entries()) {
    const silhouette = silhouetteLoop(rotateMesh(mesh, pass.angle, center));
    if (!silhouette) return { error: `Passe ${k + 1} : impossible de calculer la silhouette de la pièce.` };
    const loop = silhouette.loop, K = offsetLoop(loop, kerf / 2);
    const top = hitRight(K, rotary.xJ, center.y + neckY), bottom = hitRight(K, rotary.xJ, center.y - neckY);
    if (!top || !bottom) {
      checks.push({
        level: 'error',
        text: `Passe ${k + 1} (${pass.angle}°) : le tenon (Ø ${Math.round(2 * rotary.neck)} mm) est plus gros que la pièce au bout du mandrin. Réduis son rayon.`,
      });
      continue;
    }
    passes.push({ ...pass, loop, K, ...passAroundPiece(K, top, bottom) });
  }
  return { passes };
}

/**
 * @param {object} job  pièce placée sur la broche (layoutJob, avec job.rotary)
 * @returns {import('./pathResult.js').WirePath}
 */
export function buildRotaryPath(job, machine, material) {
  const rotary = job.rotary, center = rotary.c;
  const checks = [];
  const kerf = material.kerf || 0;
  const neckY = rotary.neck + kerf / 2;
  const xOut = job.block.max[0] + 10; // derrière le bloc
  const yHigh = Math.min(machine.travel.y, center.y + rotary.swing + 10); // au-dessus du bloc qui tourne
  const pieceLength = Math.max(1, rotary.x1 - rotary.x0);
  // Angle de la broche quand le fil est en x (torsion répartie du début à la fin de la pièce)
  const angleAt = (pass, x) =>
    pass.angle + (pass.twist || 0) * Math.max(0, Math.min(1, (x - rotary.x0) / pieceLength));

  const plan = planPasses(job, kerf, checks);
  if (plan.error) return fail(plan.error);
  const passes = plan.passes;

  const feed = Math.min(material.feed, machine.feed.rapid);
  const rapid = machine.feed.rapid;
  const frames = [{ a: HOME, b: HOME, L: HOME, R: HOME, cut: false, t: 0, r: 0, pass: -1 }];
  let time = 0;
  const blockSides = [center.w - rotary.side / 2, center.w + rotary.side / 2]; // le fil traverse le bloc entre les deux
  /** Ajoute une image : fil en q, broche à l'angle r. */
  const push = (q, r, cut, pass, pause = 0) => {
    const prev = frames[frames.length - 1];
    let distance;
    if (cut) {
      // Chemin du fil dans la mousse (repère du bloc) : le côté du bloc qui bouge le plus
      distance = Math.max(...blockSides.map((w) => {
        const now = rotaryLocal(w, q.y, r, center), before = rotaryLocal(w, prev.a.y, prev.r, center);
        return Math.hypot(q.x - prev.a.x, now.w - before.w, now.y - before.y);
      }));
    } else {
      // À vide : les degrés de la broche comptent comme des mm
      distance = Math.max(Math.hypot(q.x - prev.a.x, q.y - prev.a.y), Math.abs(r - prev.r));
    }
    time += (distance / (cut ? feed : rapid)) * 60;
    time += pause;
    const a = { x: q.x, y: q.y };
    frames.push({ a, b: a, L: a, R: a, cut, t: time, r, pass });
  };

  push({ x: 0, y: yHigh }, 0, false, -1); // monte à la verticale devant la broche
  const cuts = [];
  for (const [k, pass] of passes.entries()) {
    const angle = pass.angle;
    if (k === 0) {
      push({ x: 0, y: yHigh }, angle, false, k); // broche à l'angle de la passe (fil devant)
    } else {
      push({ x: xOut, y: frames[frames.length - 1].a.y }, angle, false, k); // broche tournée, fil derrière le bloc
      push({ x: xOut, y: yHigh }, angle, false, k);
    }
    push({ x: rotary.xJ, y: yHigh }, angle, false, k); // au-dessus du bloc, juste après les mors
    push({ x: rotary.xJ, y: yHigh }, angle, false, k, material.preheat || 0); // préchauffage
    const first = frames.length - 1;
    const cutTo = (q) => push(q, angleAt(pass, q.x), true, k);
    cutTo({ x: rotary.xJ, y: center.y + neckY }); // descend jusqu'au tenon
    for (const q of pass.over) cutTo(q); // dessus de la pièce jusqu'au bout arrière
    for (const q of pass.under.slice(1)) cutTo(q); // dessous, retour vers le tenon
    cutTo({ x: rotary.xJ, y: center.y - neckY });
    for (const q of [...pass.under].reverse()) cutTo(q); // revient par sa saignée jusqu'au bout arrière
    cutTo({ x: xOut, y: pass.over[pass.over.length - 1].y }); // sort derrière le bloc
    const twist = pass.twist ? `, torsion ${pass.twist} deg` : '';
    cuts.push([first, frames.length - 1, `passe ${k + 1} : broche a ${pass.angle} deg${twist}`]);
  }
  if (!passes.length) return { ...fail(checks[0] ? checks[0].text : 'Aucune passe.'), checks };

  // Retour : broche ramenée à 0 derrière le bloc, puis le fil passe au-dessus et revient à l'origine
  push({ x: xOut, y: frames[frames.length - 1].a.y }, 0, false, -1);
  push({ x: xOut, y: yHigh }, 0, false, -1);
  push({ x: 0, y: yHigh }, 0, false, -1);
  push(HOME, 0, false, -1);

  let length = 0;
  for (const [first, last] of cuts) {
    for (let i = first + 1; i <= last; i++) {
      length += Math.hypot(frames[i].a.x - frames[i - 1].a.x, frames[i].a.y - frames[i - 1].a.y);
    }
  }
  checks.push(...travelChecks(frames, machine));

  return {
    mode: 'rotary', autoMode: 'rotary', reason: 'broche rotative',
    rotary: {
      c: center, swing: rotary.swing, side: rotary.side, xJ: rotary.xJ,
      passes: passes.map((p) => ({ angle: p.angle, twist: p.twist || 0, loop: p.loop })),
    },
    frames, cuts, cutStart: cuts[0][0], cutEnd: cuts[cuts.length - 1][1],
    holes: [], length, duration: time, feed, kerf, checks,
    faces: { wA: job.block.min[1], wB: job.block.max[1] },
    material, profiles: { A: passes[0].loop, B: passes[0].loop }, block: job.block, span: machine.span,
  };
}

/** Vérifie que le fil reste dans les courses de la machine. */
function travelChecks(frames, machine) {
  let maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const frame of frames) {
    maxX = Math.max(maxX, frame.a.x);
    minY = Math.min(minY, frame.a.y);
    maxY = Math.max(maxY, frame.a.y);
  }
  const n = (v) => frNumber(v, 1);
  const errors = [];
  if (maxX > machine.travel.x + 0.01) {
    errors.push(`Le fil doit aller à X = ${n(maxX)} mm (derrière le bloc), au-delà de la course (${machine.travel.x} mm).`);
  }
  if (minY < -0.01) errors.push(`Le fil doit descendre à Y = ${n(minY)} mm, sous l’origine : remonte l’axe de la broche.`);
  if (maxY > machine.travel.y + 0.01) {
    errors.push(`Le fil doit monter à Y = ${n(maxY)} mm, au-delà de la course (${machine.travel.y} mm).`);
  }
  return errors.map((text) => ({ level: 'error', text }));
}
