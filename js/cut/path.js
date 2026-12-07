// Trajectoire du fil pour une pièce placée sur la machine.
//
// Deux modes :
//  - « profils » : la pièce est une surface réglée le long du fil (aile, empennage…) ;
//    chaque extrémité du fil suit le profil de son côté (4 axes : profils différents possibles).
//  - « silhouette » : le fil suit le contour de la pièce vue dans l'axe du fil (fuselage…) ;
//    les deux extrémités font le même mouvement.
//
// Repère : x = X machine, w = le long du fil, y = hauteur (Y machine).
// Les profils sont calculés sur les faces de la pièce (w = wA et w = wB) puis prolongés
// jusqu'aux points d'attache du fil (w = 0 : chariot XY, w = span : chariot UV).
import { sectionLoops, outerLoop, silhouetteLoop, offsetLoop, distanceToLoop } from '../geometry/section.js';
import { prepareProfiles } from '../geometry/loft.js';
import { materials } from './materials.js';
import { planHoles, holeRing, rectRing, ringSegments, resolveTubes } from './spars.js';

export const PATH_DEFAULTS = { mode: 'auto', lead: 10, entry: 'front' };

export function pathSettings(cut) {
  return { ...PATH_DEFAULTS, ...((cut && cut.path) || {}) };
}

const cache = new WeakMap(); // maillage placé -> { key, result }

/**
 * job : résultat de layoutJob (pièce placée). Retourne
 * { mode, autoMode, reason, frames, length, duration, feed, kerf, checks, faces:{wA,wB} }
 * frames : [{ a:{x,y}, b:{x,y}, L:{x,y}, R:{x,y}, cut, t }] (t en secondes depuis le départ).
 */
export function computePath(job, machine, owner = job.mesh) {
  const mat = materials.resolve(job.cut.materialId);
  const ps = pathSettings(job.cut);
  // owner : objet stable (maillage d'origine de la pièce) pour garder le calcul en cache
  const key = JSON.stringify([job.cut, job.spars, mat, machine.id, machine.updatedAt, machine.span, machine.travel, machine.feed, machine.type, machine.table, machine.spindle]);
  const hit = cache.get(owner);
  if (hit && hit.key === key) return hit.result;
  const result = build(job, machine, mat, ps);
  cache.set(owner, { key, result });
  return result;
}

function build(job, machine, mat, ps) {
  if (job.lathe) return buildLathe(job, machine, mat);
  const mesh = job.mesh;
  const pb = job.piece;
  const len = pb.max[1] - pb.min[1];
  const tol = Math.max(0.3, 0.002 * Math.max(...pb.size));
  const checks = [];

  // ---------------------------------------------------------------- profils aux extrémités
  const inset = Math.min(0.05, len * 0.001);
  const wA = pb.min[1], wB = pb.max[1];
  let ruled = null;
  const endA = outerLoop(sectionLoops(mesh, wA + inset));
  const endB = outerLoop(sectionLoops(mesh, wB - inset));
  if (endA && endB) {
    const prep = prepareProfiles(endA, endB, { count: 240, alignLeadingEdge: false });
    const A = prep.A.pts, B = prep.B.pts;
    // Réglée si la coupe au milieu correspond à l'interpolation des deux extrémités
    let dev = 0;
    for (const f of [0.25, 0.5, 0.75]) {
      const mid = outerLoop(sectionLoops(mesh, wA + (wB - wA) * f));
      if (!mid) { dev = Infinity; break; }
      for (let i = 0; i < A.length; i += 2) {
        const p = { x: A[i].x + (B[i].x - A[i].x) * f, y: A[i].y + (B[i].y - A[i].y) * f };
        dev = Math.max(dev, distanceToLoop(p, mid));
      }
    }
    let diff = 0; // différence entre les deux profils (2 axes : doivent être identiques)
    for (let i = 0; i < A.length; i++) diff = Math.max(diff, Math.hypot(A[i].x - B[i].x, A[i].y - B[i].y));
    ruled = { A, B, dev, diff };
  }
  const isRuled = !!ruled && ruled.dev <= tol;
  const autoMode = isRuled ? 'profiles' : 'silhouette';
  const reason = isRuled
    ? (ruled.diff <= tol ? 'pièce à section constante' : 'pièce réglée (profils différents aux deux bouts)')
    : 'la section change le long du fil';
  const mode = ps.mode === 'auto' ? autoMode : ps.mode;

  let A, B;
  if (mode === 'profiles') {
    if (!ruled) return fail('Impossible de lire les profils aux extrémités de la pièce.', mode, autoMode, reason);
    if (!isRuled) checks.push({ level: 'warn', text: `La pièce n'est pas réglée (écart de ${ruled.dev.toFixed(1)} mm au milieu) : le mode « profils » ne la reproduira pas exactement.` });
    if (machine.type === '2axes' && ruled.diff > tol) {
      checks.push({ level: 'error', text: 'Les deux bouts de la pièce ont des profils différents : il faut une machine 4 axes (ou le mode silhouette).' });
    }
    A = ruled.A; B = ruled.B;
  } else {
    const s = silhouetteLoop(mesh);
    if (!s) return fail('Impossible de calculer la silhouette de la pièce.', mode, autoMode, reason);
    A = s.loop; B = s.loop;
  }

  // ---------------------------------------------------------------- saignée
  const kerf = mat.kerf || 0;
  const profiles = { A, B }; // profils de la pièce (sans saignée), pour les vues en bout
  // clés d'aile (trous coupés avant le contour) : où passe chaque tube dans cette pièce ?
  const resolved = resolveTubes(job);
  checks.push(...resolved.notes);
  const holes = planHoles(resolved.tubes, profiles, kerf, checks);
  A = offsetLoop(A, kerf / 2);
  B = mode === 'silhouette' ? A : offsetLoop(B, kerf / 2);

  // Point d'entrée : le plus en avant (ou en arrière) ; parcours depuis ce point
  const score = (i) => (ps.entry === 'back' ? -1 : 1) * (A[i].x + B[i].x);
  let entry = 0;
  for (let i = 1; i < A.length; i++) if (score(i) < score(entry) - 1e-9) entry = i;
  // Sens de parcours : toujours par le dessus d'abord. Si le dessous était coupé en premier,
  // la pièce s'affaisserait sur le fil et le haut serait coupé de travers.
  const n = A.length;
  const look = Math.max(2, Math.round(n * 0.05));
  const height = (step) => {
    let s = 0;
    for (let k = 1; k <= look; k++) { const i = (entry + step * k + n * k) % n; s += A[i].y + B[i].y; }
    return s;
  };
  const step = height(1) >= height(-1) ? 1 : -1;
  const order = [];
  for (let k = 0; k <= n; k++) order.push((entry + step * k + n * (k + 1)) % n);

  // Départ hors du bloc, à la hauteur du point d'entrée
  const blk = job.block;
  const outX = ps.entry === 'back' ? blk.max[0] + ps.lead : blk.min[0] - ps.lead;
  const sA = { x: outX, y: A[entry].y }, sB = { x: outX, y: B[entry].y };

  // ---------------------------------------------------------------- prolongement jusqu'aux chariots
  const span = machine.span;
  const toCarriages = (a, b) => {
    if (mode === 'silhouette' || Math.abs(wB - wA) < 1e-6) return { L: { ...a }, R: { ...a } };
    const fl = (0 - wA) / (wB - wA), fr = (span - wA) / (wB - wA);
    return {
      L: { x: a.x + (b.x - a.x) * fl, y: a.y + (b.y - a.y) * fl },
      R: { x: a.x + (b.x - a.x) * fr, y: a.y + (b.y - a.y) * fr },
    };
  };

  const feed = Math.min(mat.feed, machine.feed.rapid);
  const rapid = machine.feed.rapid;
  const frames = [];
  let t = 0;
  const push = (a, b, cut, pause = 0) => {
    const c = toCarriages(a, b);
    const prev = frames[frames.length - 1];
    if (prev) {
      // Coupe : vitesse appliquée au côté de la pièce qui va le plus vite. Hors mousse : chariots.
      const d = cut
        ? Math.max(Math.hypot(a.x - prev.a.x, a.y - prev.a.y), Math.hypot(b.x - prev.b.x, b.y - prev.b.y))
        : Math.max(Math.hypot(c.L.x - prev.L.x, c.L.y - prev.L.y), Math.hypot(c.R.x - prev.R.x, c.R.y - prev.R.y));
      t += (d / (cut ? feed : rapid)) * 60;
    }
    t += pause;
    frames.push({ a, b, L: c.L, R: c.R, cut, t });
  };
  const home = { x: 0, y: 0 };
  // Le fil passe au-dessus du bloc pour aller derrière (et revenir) ou entrer par le dessus
  const safeY = Math.min(machine.travel.y, blk.max[2] + 10);
  const sideOf = (dir) => (dir === 'x+' ? 'back' : dir === 'x-' ? 'front' : 'top');
  if (ps.entry === 'back' && blk.max[2] + 2 > machine.travel.y) {
    checks.push({ level: 'error', text: 'Entrée par l’arrière : le fil ne peut pas passer au-dessus du bloc (course Y trop courte). Choisis l’entrée par l’avant.' });
  } else if (holes.some((hl) => sideOf(hl.dir) !== 'front') && blk.max[2] + 2 > machine.travel.y) {
    checks.push({ level: 'error', text: 'Clé d’aile : le fil doit passer au-dessus du bloc, mais la course Y est trop courte. Choisis la fente par le bord d’attaque ou raccourcis le bloc.' });
  }
  frames.push({ a: home, b: home, L: home, R: home, cut: false, t: 0 });

  // Déplacement à vide d'un point de départ (hors du bloc) à un autre.
  // Depuis l'origine vers l'avant, le fil monte d'abord à la verticale (il ne frotte pas sur la table).
  let cur = { a: home, b: home, side: 'home' };
  const travel = (to) => {
    const from = cur;
    if (from.side === to.side && (to.side === 'front' || to.side === 'back')) {
      push(to.a, to.b, false);
    } else if (from.side === 'home' && to.side === 'front') {
      push({ x: 0, y: to.a.y }, { x: 0, y: to.b.y }, false); // monte à la hauteur d'entrée
      push(to.a, to.b, false);
    } else if (from.side === 'front' && to.side === 'home') {
      push({ x: 0, y: from.a.y }, { x: 0, y: from.b.y }, false); // recule à la même hauteur
      push(to.a, to.b, false);
    } else {
      push({ x: from.a.x, y: safeY }, { x: from.b.x, y: safeY }, false); // monte
      push({ x: to.a.x, y: safeY }, { x: to.b.x, y: safeY }, false);     // passe au-dessus du bloc
      push(to.a, to.b, false);                                           // redescend
    }
    cur = to;
  };
  // Un cycle de chauffe : préchauffage au point de départ, puis coupe. Retourne [image de départ, dernière image].
  const cuts = [];
  const cycle = (st, pts, label) => {
    travel(st);
    push(st.a, st.b, false, mat.preheat || 0);  // chauffe du fil avant d'entrer
    const s = frames.length - 1;
    for (const [a, b] of pts) push(a, b, true);
    cuts.push(label ? [s, frames.length - 1, label] : [s, frames.length - 1]);
  };

  // Clés d'aile : fente depuis l'extérieur, tour du trou, retour par la fente
  const holeOut = [];
  for (const hl of holes) {
    const side = sideOf(hl.dir);
    const sign = hl.dir === 'x+' ? 1 : hl.dir === 'x-' ? -1 : 0;
    const startOf = (c) => {
      if (side === 'top') return { x: c.x, y: safeY };
      return { x: sign > 0 ? blk.max[0] + ps.lead : blk.min[0] - ps.lead, y: c.y };
    };
    let ringA, ringB;
    if (hl.shape.kind === 'rect') {
      ringA = rectRing(hl.A, hl.shape, hl.inset, hl.dir); ringB = rectRing(hl.B, hl.shape, hl.inset, hl.dir);
    } else {
      const n = ringSegments(hl.rho);
      ringA = holeRing(hl.A, hl.rho, hl.dir, n); ringB = holeRing(hl.B, hl.rho, hl.dir, n);
    }
    const st = { a: startOf(hl.A), b: startOf(hl.B), side };
    if (side === 'top' && safeY < blk.max[2] + 2) {
      checks.push({ level: 'error', text: `Clé d’aile ${hl.index + 1} : le fil ne peut pas entrer par le dessus (course Y trop courte).` });
    }
    const pts = ringA.map((p, k) => [p, ringB[k]]);
    pts.unshift([ringA[0], ringB[0]]);   // arrive au trou par la fente
    pts.push([st.a, st.b]);              // ressort par la même fente
    cycle(st, pts, `cle d'aile ${hl.n} : ${hl.code}`);
    holeOut.push({ ...hl, cycle: cuts.length - 1, side });
  }

  // Contour de la pièce
  const contour = { a: sA, b: sB, side: ps.entry === 'back' ? 'back' : 'front' };
  cycle(contour, [...order.map((i) => [A[i], B[i]]), [sA, sB]], holes.length ? 'contour de la piece' : null); // tour complet par le dessus, sortie par la saignée
  travel({ a: home, b: home, side: 'home' }); // retour à l'origine (descente verticale)
  const cutStart = cuts[0][0], cutEnd = cuts[cuts.length - 1][1];

  // ---------------------------------------------------------------- longueur et vérifications
  let length = 0;
  for (const [s, e] of cuts) {
    for (let i = s + 1; i <= e; i++) {
      length += Math.max(Math.hypot(frames[i].a.x - frames[i - 1].a.x, frames[i].a.y - frames[i - 1].a.y),
        Math.hypot(frames[i].b.x - frames[i - 1].b.x, frames[i].b.y - frames[i - 1].b.y));
    }
  }
  const lim = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const f of frames) for (const p of [f.L, f.R]) {
    lim.minX = Math.min(lim.minX, p.x); lim.maxX = Math.max(lim.maxX, p.x);
    lim.minY = Math.min(lim.minY, p.y); lim.maxY = Math.max(lim.maxY, p.y);
  }
  const r = (v) => String(Math.round(v * 10) / 10).replace('.', ',');
  if (lim.minX < -0.01) checks.push({ level: 'error', text: `Le fil doit aller à X = ${r(lim.minX)} mm : ${ps.entry === 'back' ? 'les chariots sortent de la course' : 'pas assez de place devant le bloc, recule-le ou réduis la distance d’entrée'}.` });
  if (lim.maxX > machine.travel.x + 0.01) checks.push({ level: 'error', text: `Le fil doit aller à X = ${r(lim.maxX)} mm, au-delà de la course (${machine.travel.x} mm).` });
  if (lim.minY < -0.01) checks.push({ level: 'error', text: `Un chariot doit descendre à Y = ${r(lim.minY)} mm, sous l’origine : augmente la marge sous la pièce (bloc de mousse) ou vérifie la hauteur de la table.` });
  if (lim.maxY > machine.travel.y + 0.01) checks.push({ level: 'error', text: `Un chariot doit monter à Y = ${r(lim.maxY)} mm, au-delà de la course (${machine.travel.y} mm).` });

  return { mode, autoMode, reason, frames, cuts, cutStart, cutEnd, holes: holeOut, length, duration: t, feed, kerf, checks, faces: { wA, wB }, material: mat, profiles, block: blk, span };
}

function fail(text, mode, autoMode, reason) {
  return { mode, autoMode, reason, frames: [], length: 0, duration: 0, checks: [{ level: 'error', text }], faces: null };
}

// ------------------------------------------------------------------ broche rotative (5 axes)
//
// Le bloc tourne autour d'un axe parallèle au fil (x = ax, hauteur = az). Le fil reste au-dessus de l'axe (x = ax) :
// pour un angle de rotation r, il est à la hauteur az + rayon de la pièce dans la direction qui passe sous lui.
// Les deux bouts du fil suivent chacun leur face de la pièce (profils différents possibles, surface réglée).
// Images : { a, b, L, R, cut, t, r } avec r l'angle de la broche en degrés.

/** Point machine (x, hauteur) -> repère du bloc (avant rotation) pour un angle r (°) autour de c. */
export function toBlockFrame(p, r, c) {
  const a = (r * Math.PI) / 180, co = Math.cos(a), si = Math.sin(a);
  const x = p.x - c.x, y = p.y - c.y;
  return { x: c.x + x * co - y * si, y: c.y + x * si + y * co };
}

/** Distance du centre c au bord le plus éloigné du contour dans la direction d (0 si aucun). */
function rayFar(loop, c, d) {
  let best = 0;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const p = loop[j], q = loop[i];
    const ex = q.x - p.x, ey = q.y - p.y;
    const den = d.x * ey - d.y * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((p.x - c.x) * ey - (p.y - c.y) * ex) / den;
    const s = ((p.x - c.x) * d.y - (p.y - c.y) * d.x) / den;
    if (t > 0 && s >= -1e-9 && s <= 1 + 1e-9) best = Math.max(best, t);
  }
  return best;
}

function buildLathe(job, machine, mat) {
  const mesh = job.mesh, pb = job.piece, L = job.lathe, S = job.cut.spindle;
  const checks = [];
  const c = { x: L.ax, y: L.az };
  const len = pb.max[1] - pb.min[1];
  const inset = Math.min(0.05, len * 0.001);
  const wA = pb.min[1], wB = pb.max[1];
  const endA = outerLoop(sectionLoops(mesh, wA + inset));
  const endB = outerLoop(sectionLoops(mesh, wB - inset));
  if (!endA || !endB) return fail('Impossible de lire les sections aux extrémités de la pièce.', 'lathe', 'lathe', 'broche rotative');
  const kerf = mat.kerf || 0;
  const offA = offsetLoop(endA, kerf / 2), offB = offsetLoop(endB, kerf / 2);
  const step = Math.max(0.25, Math.min(10, S.step || 1));
  const n = Math.round(360 / step);
  // Rayon sous le fil quand la broche est à l'angle r : direction (-sin r, cos r) dans le repère du bloc
  const radius = (loop, r) => { const a = (r * Math.PI) / 180; return rayFar(loop, c, { x: -Math.sin(a), y: Math.cos(a) }); };
  const rA = [], rB = [];
  let miss = 0;
  for (let k = 0; k <= n; k++) {
    const r = k * step;
    rA.push(radius(offA, r)); rB.push(radius(offB, r));
    if (radius(endA, r) < 1e-6 || radius(endB, r) < 1e-6) miss++;
  }
  if (miss) checks.push({ level: 'error', text: 'L’axe de rotation sort de la section de la pièce : décale l’axe (réglages de la broche) pour qu’il passe à l’intérieur.' });
  // Une section qui n'est pas « étoilée » depuis l'axe (creux que le fil ne voit pas) n'est pas reproduite
  const tol = Math.max(0.3, 0.002 * Math.max(...pb.size));
  let hidden = 0;
  for (const [loop, R] of [[endA, rA], [endB, rB]]) {
    for (let i = 0; i < loop.length; i += 3) {
      const q = loop[i], ang = Math.atan2(-(q.x - c.x), q.y - c.y) * 180 / Math.PI;
      const k = Math.round((((ang % 360) + 360) % 360) / step);
      hidden = Math.max(hidden, R[k] - kerf / 2 - Math.hypot(q.x - c.x, q.y - c.y));
    }
  }
  if (hidden > 2 * tol) checks.push({ level: 'warn', text: `La section a des creux que le fil ne peut pas atteindre en tournant (jusqu’à ${hidden.toFixed(1).replace('.', ',')} mm) : ils seront remplis.` });
  // Pièce réglée ? Le fil est droit entre les deux faces
  let dev = 0;
  for (const f of [0.25, 0.5, 0.75]) {
    const mid = outerLoop(sectionLoops(mesh, wA + (wB - wA) * f));
    if (!mid) continue;
    for (let k = 0; k < n; k += 4) {
      const want = radius(mid, k * step), got = (rA[k] + (rB[k] - rA[k]) * f) - kerf / 2;
      if (want > 0) dev = Math.max(dev, Math.abs(want - got));
    }
  }
  if (dev > Math.max(1, 2 * tol)) checks.push({ level: 'warn', text: `La section change le long du fil d’une façon que le fil droit ne suit pas (écart de ${dev.toFixed(1).replace('.', ',')} mm au milieu) : divise la pièce en tronçons plus courts.` });
  if ((job.spars || []).length) checks.push({ level: 'warn', text: 'Les clés d’aile ne sont pas percées en mode broche : désactive la broche pour les couper.' });

  // ---------------------------------------------------------------- trajectoire
  const span = machine.span;
  const toCarriages = (a, b) => {
    if (Math.abs(wB - wA) < 1e-6) return { L: { ...a }, R: { ...a } };
    const fl = (0 - wA) / (wB - wA), fr = (span - wA) / (wB - wA);
    return { L: { x: a.x + (b.x - a.x) * fl, y: a.y + (b.y - a.y) * fl }, R: { x: a.x + (b.x - a.x) * fr, y: a.y + (b.y - a.y) * fr } };
  };
  const feed = Math.min(mat.feed, machine.feed.rapid);
  const rapid = machine.feed.rapid;
  const frames = [];
  let t = 0;
  // Durée d'une image : en coupe, chemin du fil dans la mousse (repère du bloc), à vide, chemin des chariots / de la broche
  const push = (a, b, r, cut, pause = 0) => {
    const cc = toCarriages(a, b);
    const prev = frames[frames.length - 1];
    if (prev) {
      let d;
      if (cut) {
        const dA = Math.hypot(...['x', 'y'].map((k) => toBlockFrame(a, r, c)[k] - toBlockFrame(prev.a, prev.r, c)[k]));
        const dB = Math.hypot(...['x', 'y'].map((k) => toBlockFrame(b, r, c)[k] - toBlockFrame(prev.b, prev.r, c)[k]));
        d = Math.max(dA, dB);
      } else {
        d = Math.max(Math.hypot(cc.L.x - prev.L.x, cc.L.y - prev.L.y), Math.hypot(cc.R.x - prev.R.x, cc.R.y - prev.R.y), Math.abs(r - prev.r));
      }
      t += (d / (cut ? feed : rapid)) * 60;
    }
    t += pause;
    frames.push({ a, b, L: cc.L, R: cc.R, cut, t, r });
  };
  const at = (rad) => ({ x: c.x, y: c.y + rad });
  const home = { x: 0, y: 0 };
  const safeY = Math.min(machine.travel.y, c.y + L.swing + 10);
  frames.push({ a: home, b: home, L: home, R: home, cut: false, t: 0, r: 0 });
  push({ x: 0, y: safeY }, { x: 0, y: safeY }, 0, false);          // monte à la verticale
  push(at(safeY - c.y), at(safeY - c.y), 0, false);               // au-dessus de l'axe
  push(at(safeY - c.y), at(safeY - c.y), 0, false, mat.preheat || 0); // préchauffage
  const s0 = frames.length - 1;
  // Ébauche : spirale depuis les coins du bloc jusqu'à la pièce, puis un tour de finition
  const rough = Math.max(0, Math.round(S.rough || 0));
  const total = (rough + 1) * n;
  const start = rough ? Math.min(L.swing + 1, safeY - c.y) : null;
  push(at(rough ? start : rA[0]), at(rough ? start : rB[0]), 0, true);  // descente dans la mousse
  for (let k = 1; k <= total; k++) {
    const i = k % n === 0 ? n : k % n;
    const left = rough ? Math.max(0, 1 - k / (rough * n)) : 0;        // part d'ébauche restante (1 -> 0)
    const ra = rA[i] + (Math.max(start || 0, rA[i]) - rA[i]) * left;
    const rb = rB[i] + (Math.max(start || 0, rB[i]) - rB[i]) * left;
    push(at(ra), at(rb), k * step, true);
  }
  const rEnd = total * step;
  push(at(safeY - c.y), at(safeY - c.y), rEnd, true);            // sortie par la saignée de départ
  const cuts = [[s0, frames.length - 1, rough ? `tournage : ${rough} tour(s) d'ebauche + finition` : 'tournage']];
  push(at(safeY - c.y), at(safeY - c.y), 0, false);              // broche ramenée à 0 (fil au-dessus du bloc)
  push({ x: 0, y: safeY }, { x: 0, y: safeY }, 0, false);
  push(home, home, 0, false);

  // ---------------------------------------------------------------- longueur et vérifications
  let length = 0;
  for (let i = s0 + 1; i < cuts[0][1] + 1; i++) {
    const f = frames[i], p = frames[i - 1];
    length += Math.max(
      Math.hypot(toBlockFrame(f.a, f.r, c).x - toBlockFrame(p.a, p.r, c).x, toBlockFrame(f.a, f.r, c).y - toBlockFrame(p.a, p.r, c).y),
      Math.hypot(toBlockFrame(f.b, f.r, c).x - toBlockFrame(p.b, p.r, c).x, toBlockFrame(f.b, f.r, c).y - toBlockFrame(p.b, p.r, c).y));
  }
  const lim = { minY: Infinity, maxY: -Infinity };
  for (const f of frames) for (const q of [f.L, f.R]) { lim.minY = Math.min(lim.minY, q.y); lim.maxY = Math.max(lim.maxY, q.y); }
  const r1 = (v) => String(Math.round(v * 10) / 10).replace('.', ',');
  if (lim.minY < -0.01) checks.push({ level: 'error', text: `Un chariot doit descendre à Y = ${r1(lim.minY)} mm, sous l’origine : les deux bouts de la pièce sont trop différents pour la longueur du fil.` });
  if (lim.maxY > machine.travel.y + 0.01) checks.push({ level: 'error', text: `Un chariot doit monter à Y = ${r1(lim.maxY)} mm, au-delà de la course (${machine.travel.y} mm).` });
  return {
    mode: 'lathe', autoMode: 'lathe', reason: 'broche rotative', lathe: { c, step, swing: L.swing },
    frames, cuts, cutStart: s0, cutEnd: cuts[0][1], holes: [], length, duration: t, feed, kerf, checks,
    faces: { wA, wB }, material: mat, profiles: { A: endA, B: endB }, block: job.block, span,
  };
}

/** Position à l'instant t (interpolation entre deux images). Retourne { L, R, a, b, index, cut, r }. */
export function poseAt(path, t) {
  const F = path.frames;
  if (!F.length) return null;
  if (t <= 0) return { ...F[0], r: F[0].r || 0, index: 0 };
  if (t >= F[F.length - 1].t) return { ...F[F.length - 1], r: F[F.length - 1].r || 0, index: F.length - 1 };
  let lo = 0, hi = F.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (F[m].t <= t) lo = m; else hi = m; }
  const f0 = F[lo], f1 = F[hi];
  const u = f1.t > f0.t ? (t - f0.t) / (f1.t - f0.t) : 1;
  const lerp = (p, q) => ({ x: p.x + (q.x - p.x) * u, y: p.y + (q.y - p.y) * u });
  const r = (f0.r || 0) + ((f1.r || 0) - (f0.r || 0)) * u;
  return { L: lerp(f0.L, f1.L), R: lerp(f0.R, f1.R), a: lerp(f0.a, f1.a), b: lerp(f0.b, f1.b), index: lo, u, cut: f1.cut, r };
}

export function formatDuration(s) {
  s = Math.round(s);
  const m = Math.floor(s / 60), r = s % 60;
  return m ? `${m} min ${String(r).padStart(2, '0')} s` : `${r} s`;
}
