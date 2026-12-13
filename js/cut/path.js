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
import { sectionLoops, outerLoop, silhouetteLoop, offsetLoop, loopDistance } from '../geometry/section.js';
import { prepareProfiles } from '../geometry/loft.js';
import { materials, hasSlowKerf, kerfAt } from './materials.js';
import { planHoles, holeRing, rectRing, ringSegments, resolveTubes, leadingEdgeMax } from './spars.js';
import { perfActive, perfNote, perfAdd } from '../core/perfLog.js';
import { syncProfiles, syncLoops, verticalHit, nearestOnLoop, applyMatrix, invertRigid } from '../geometry/sync.js';
import { transformMesh, computeBounds } from '../geometry/mesh.js';
const perfAddTotal = (ms) => perfAdd('calcul des trajectoires', ms);

// split : fendre le bloc au point opposé à l'entrée (bord de fuite si entrée par l'avant) : le fil sort par
// la face opposée du bloc puis revient par sa saignée ; les dépouilles du dessus et du dessous sont séparées.
export const PATH_DEFAULTS = { mode: 'auto', lead: 10, entry: 'front', split: false };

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
  const key = JSON.stringify([job.cut, job.block, job.shift, job.spars, job.sync, mat, machine.id, machine.updatedAt, machine.span, machine.travel, machine.feed, machine.type, machine.table, machine.spindle]);
  const hit = cache.get(owner);
  if (hit && hit.key === key) return hit.result;
  // Journal de rapidité : durée de chaque étape du calcul, par pièce
  const T = perfActive() ? {} : null;
  const t0 = performance.now();
  const result = build(job, machine, mat, ps, T);
  if (T) {
    const total = performance.now() - t0;
    const tris = owner && owner.indices ? owner.indices.length / 3 : job.mesh.indices.length / 3;
    const steps = Object.entries(T).filter(([, v]) => v >= 1).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${Math.round(v)} ms`).join(', ');
    const pts = result.profiles && result.profiles.A ? result.profiles.A.length : 0;
    perfNote(`trajectoire d'une pièce : ${Math.round(total)} ms, ${Math.round(tris)} triangles, mode ${result.mode || '?'}, ${pts} points — ${steps || 'rien de notable'}`);
    perfAddTotal(total);
  }
  cache.set(owner, { key, result });
  return result;
}

function build(job, machine, mat, ps, T = null) {
  // mesure d'une étape (journal de rapidité)
  const timed = (name, fn) => { if (!T) return fn(); const a = performance.now(); try { return fn(); } finally { T[name] = (T[name] || 0) + performance.now() - a; } };
  if (job.rotary) return buildRotary(job, machine, mat);
  const mesh = job.mesh;
  const pb = job.piece;
  const len = pb.max[1] - pb.min[1];
  const tol = Math.max(0.3, 0.002 * Math.max(...pb.size));
  const checks = [];

  // ---------------------------------------------------------------- profils aux extrémités
  const wA = pb.min[1], wB = pb.max[1]; // faces de la pièce sur la machine (le long du fil)
  // Aile tournée à plat (méthode Lauverjat) : les profils se lisent sur les nervures de l'aile non tournée
  // (repère des nervures), puis sont placés sur la machine point par point (chaque point a son w).
  const rib = job.rib;
  const ribMesh = rib ? transformMesh(mesh, invertRigid(rib.toMachine)) : mesh;
  const rb = rib ? computeBounds(ribMesh) : pb;
  const fA = rb.min[1], fB = rb.max[1]; // faces dans le repère des nervures
  const frameMatrix = rib ? rib.matrix : job.matrix; // modèle -> repère des nervures
  const inset = Math.min(0.05, (fB - fA) * 0.001);
  let ruled = null, synced = 0;
  const endA = timed('coupes aux bouts', () => outerLoop(sectionLoops(ribMesh, fA + inset)));
  const endB = timed('coupes aux bouts', () => outerLoop(sectionLoops(ribMesh, fB - inset)));
  if (endA && endB) {
    const prep = timed('rééchantillonnage des profils', () => prepareProfiles(endA, endB, { count: 240, alignLeadingEdge: false }));
    let A = prep.A.pts, B = prep.B.pts;
    // Points de synchronisation de la pièce (couples de fuselage…) : imposent la correspondance
    if ((job.sync || []).length) {
      const s = timed('points de synchronisation', () => applySync(job.sync, frameMatrix, A, B, fA, fB, tol));
      checks.push(...s.notes);
      if (s.A) { A = s.A; B = s.B; synced = s.at.length; }
    }
    // Réglée si la coupe au milieu correspond à l'interpolation des deux extrémités
    let dev = 0;
    for (const f of [0.25, 0.5, 0.75]) {
      const mid = timed('coupes au milieu', () => outerLoop(sectionLoops(ribMesh, fA + (fB - fA) * f)));
      if (!mid) { dev = Infinity; break; }
      const distMid = timed('comparaison au milieu', () => loopDistance(mid));
      // ~200 points répartis sur le profil suffisent (avant : un point sur deux, soit un calcul en
      // n² qui prenait plusieurs secondes sur un profil de plusieurs milliers de points)
      for (let i = 0, stride = Math.max(1, Math.ceil(A.length / 200)); i < A.length; i += stride) {
        const p = { x: A[i].x + (B[i].x - A[i].x) * f, y: A[i].y + (B[i].y - A[i].y) * f };
        dev = Math.max(dev, timed('comparaison au milieu', () => distMid(p)));
      }
    }
    let diff = 0; // différence entre les deux profils (2 axes : doivent être identiques)
    for (let i = 0; i < A.length; i++) diff = Math.max(diff, Math.hypot(A[i].x - B[i].x, A[i].y - B[i].y));
    ruled = { A, B, dev, diff };
  }
  const isRuled = !!ruled && ruled.dev <= tol;
  // des points de synchronisation demandent le mode profils (c'est pour lui qu'ils sont placés)
  const autoMode = isRuled || (synced && ruled) ? 'profiles' : 'silhouette';
  const reason = isRuled
    ? (ruled.diff <= tol ? 'pièce à section constante' : 'pièce réglée (profils différents aux deux bouts)')
    : 'la section change le long du fil';
  const mode = ps.mode === 'auto' ? autoMode : ps.mode;

  let A, B;
  if (mode === 'profiles') {
    if (!ruled) return fail('Impossible de lire les profils aux extrémités de la pièce.', mode, autoMode, reason);
    if (!isRuled) checks.push({ level: 'warn', text: synced
      ? `Avec les points de synchronisation, la surface coupée s'écarte de ${ruled.dev.toFixed(1).replace('.', ',')} mm du modèle 3D au milieu de la pièce (normal si la pièce vient d'un modèle qui n'est pas une surface réglée, ou si ses points ne se correspondent pas).`
      : `La pièce n'est pas réglée (écart de ${ruled.dev.toFixed(1)} mm au milieu) : le mode « profils » ne la reproduira pas exactement.` });
    if (machine.type === '2axes' && ruled.diff > tol) {
      checks.push({ level: 'error', text: 'Les deux bouts de la pièce ont des profils différents : il faut une machine 4 axes (ou le mode silhouette).' });
    }
    A = ruled.A; B = ruled.B;
  } else {
    const s = timed('silhouette', () => silhouetteLoop(mesh));
    if (!s) return fail('Impossible de calculer la silhouette de la pièce.', mode, autoMode, reason);
    A = s.loop; B = s.loop;
  }

  // ---------------------------------------------------------------- saignée
  const kerf = mat.kerf || 0;
  const profiles = { A, B }; // profils de la pièce (sans saignée), pour les vues en bout
  // clés d'aile (trous coupés avant le contour) : où passe chaque tube dans cette pièce ?
  let holes = [];
  if (rib && mode === 'profiles') {
    if ((job.spars || []).length) checks.push({ level: 'warn', text: 'Aile tournée à plat : le tube de la clé d’aile n’est plus parallèle au fil, son trou n’est pas coupé. Remets la rotation à 0° pour le percer.' });
  } else {
    const resolved = resolveTubes(job);
    checks.push(...resolved.notes);
    holes = timed('clés d’aile', () => planHoles(resolved.tubes, profiles, kerf, checks));
  }
  let kerfRange = null;
  if (mode !== 'silhouette' && hasSlowKerf(mat)) {
    // Saignée de chaque côté d'après sa vitesse : le côté le plus rapide va à la vitesse de coupe
    const kr = kerfBySpeed(A, B, mat);
    A = timed('saignée', () => offsetLoop(A, kr.A.map((k) => k / 2)));
    B = timed('saignée', () => offsetLoop(B, kr.B.map((k) => k / 2)));
    kerfRange = kr.range;
    const r2 = (v) => String(Math.round(v * 100) / 100).replace('.', ',');
    if (kr.range.max - kr.range.min > 0.01) {
      checks.push({ level: 'ok', text: `Saignée selon la vitesse des chariots : de ${r2(kr.range.min)} à ${r2(kr.range.max)} mm (côté emplanture en moyenne ${r2(kr.meanA)} mm, saumon ${r2(kr.meanB)} mm).` });
    }
  } else {
    A = timed('saignée', () => offsetLoop(A, kerf / 2));
    B = mode === 'silhouette' ? A : timed('saignée', () => offsetLoop(B, kerf / 2));
  }

  // Flèche de l'aile (repère des nervures) : angle du bord d'attaque et du bord de fuite avec la normale au fil
  let sweep = null;
  if (ruled && mode === 'profiles') {
    const ext = (P, max) => P.reduce((q, p) => ((max ? p.x > q.x : p.x < q.x) ? p : q));
    const leMax = leadingEdgeMax(ruled.A);
    const ang = (a, b) => (Math.atan2(b.x - a.x, fB - fA) * 180) / Math.PI;
    sweep = { le: ang(ext(ruled.A, leMax), ext(ruled.B, leMax)), te: ang(ext(ruled.A, !leMax), ext(ruled.B, !leMax)) };
  }
  if (rib && mode === 'profiles') {
    // Nervures placées sur la machine : chaque point garde son w (les nervures sont en biais par rapport au fil)
    const lift = (P, f) => P.map((p) => { const q = applyMatrix(rib.toMachine, [p.x, f, p.y]); return { x: q[0], y: q[2], w: q[1] }; });
    A = lift(A, fA); B = lift(B, fB);
    profiles.A = lift(profiles.A, fA); profiles.B = lift(profiles.B, fB);
    const f1 = (v) => String(Math.round(v * 10) / 10).replace('.', ',');
    const le = sweep ? sweep.le - rib.yaw : null;
    checks.push({ level: 'ok', text: `Aile tournée de ${f1(rib.yaw)}° à plat sur la table${le != null ? ` : le bord d’attaque fait ${f1(Math.abs(le))}° avec la perpendiculaire au fil (${f1(Math.abs(sweep.le))}° sans rotation)` : ''}. La mousse est coupée jusqu’aux bouts du bloc : recoupe les extrémités le long des nervures.` });
  } else if (rib) {
    checks.push({ level: 'warn', text: 'La rotation de l’aile ne sert qu’en mode « Profils » : en silhouette, la pièce est simplement coupée tournée.' });
  }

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
  const sA = { x: outX, y: A[entry].y, w: A[entry].w }, sB = { x: outX, y: B[entry].y, w: B[entry].w };

  // ---------------------------------------------------------------- prolongement jusqu'aux chariots
  const span = machine.span;
  const toCarriages = (a, b) => {
    // chaque point peut avoir son propre w (aile tournée à plat) ; sinon : faces de la pièce
    const wa = a.w ?? wA, wb = b.w ?? wB;
    if (mode === 'silhouette' || Math.abs(wb - wa) < 1e-6) return { L: { x: a.x, y: a.y }, R: { x: a.x, y: a.y } };
    const fl = (0 - wa) / (wb - wa), fr = (span - wa) / (wb - wa);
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
        ? Math.max(Math.hypot(a.x - prev.a.x, a.y - prev.a.y, (a.w ?? wA) - (prev.a.w ?? wA)), Math.hypot(b.x - prev.b.x, b.y - prev.b.y, (b.w ?? wB) - (prev.b.w ?? wB)))
        : Math.max(Math.hypot(c.L.x - prev.L.x, c.L.y - prev.L.y), Math.hypot(c.R.x - prev.R.x, c.R.y - prev.R.y));
      t += (d / (cut ? feed : rapid)) * 60;
    }
    t += pause;
    frames.push({ a, b, L: c.L, R: c.R, cut, t });
  };
  const home = { x: 0, y: 0 };
  // Le fil passe au-dessus du bloc pour aller derrière (et revenir)
  const safeY = Math.min(machine.travel.y, blk.max[2] + 10);
  if (ps.entry === 'back' && blk.max[2] + 2 > machine.travel.y) {
    checks.push({ level: 'error', text: 'Entrée par l’arrière : le fil ne peut pas passer au-dessus du bloc (course Y trop courte). Choisis l’entrée par l’avant.' });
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
    return s;
  };

  // ---------------------------------------------------------------- contour, clés d'aile, fente du bloc
  // Profils dans l'ordre du parcours (le dernier point referme sur le premier)
  let As = order.map((i) => A[i]), Bs = order.map((i) => B[i]);
  // Clés d'aile : fente verticale depuis l'intrados ou l'extrados, coupée pendant le contour. L'aplomb du
  // tube n'est pas au même endroit sur les deux profils (tube droit, aile effilée ou en flèche) : un point
  // de synchronisation fait arriver les deux bouts du fil à l'aplomb du tube au même moment.
  const slots = [];
  for (const hl of holes) {
    const side = hl.dir === 'top' ? 'up' : 'down';
    const ha = verticalHit(As, hl.A.x, side), hb = verticalHit(Bs, hl.B.x, side);
    const name = `Clé d’aile ${hl.n}`;
    const okA = ha && (side === 'up' ? ha.p.y > hl.A.y : ha.p.y < hl.A.y);
    const okB = hb && (side === 'up' ? hb.p.y > hl.B.y : hb.p.y < hl.B.y);
    if (!okA || !okB) { checks.push({ level: 'error', text: `${name} : impossible de trouver ${side === 'up' ? 'l’extrados au-dessus' : 'l’intrados au-dessous'} du tube.` }); continue; }
    slots.push({ hl, side, a: ha.u, b: hb.u, pa: ha.p, pb: hb.p });
  }
  slots.sort((x, y) => x.a - y.a);
  for (let k = 1; k < slots.length; k++) {
    if (slots[k].b <= slots[k - 1].b + 1e-6) {
      checks.push({ level: 'error', text: `Clés d’aile ${slots[k - 1].hl.n} et ${slots[k].hl.n} : leurs fentes ne sont pas dans le même ordre sur les deux profils. Passe l’une par l’intrados et l’autre par l’extrados.` });
      slots.splice(k, 1); k--;
    }
  }
  let slotAt = [];
  if (slots.length) {
    const before = As.map((p, i) => ({ x: (p.x + Bs[i].x) / 2, y: (p.y + Bs[i].y) / 2 }));
    // Le point opposé à l'entrée (bord de fuite si on entre par l'avant) reste en correspondance : le
    // décalage reste sur la face (intrados ou extrados) de la fente, là où le profil est peu courbé.
    const sc = (i) => (ps.entry === 'back' ? -1 : 1) * (As[i].x + Bs[i].x);
    let te = 1;
    for (let i = 2; i < As.length - 1; i++) if (sc(i) > sc(te) + 1e-9) te = i;
    const anchors = slots.map((s) => ({ a: s.a, b: s.b, slot: s }));
    const clash = anchors.some((x) => (x.a - te) * (x.b - te) <= 0 || Math.abs(x.a - te) < 0.5 || Math.abs(x.b - te) < 0.5);
    if (!clash) anchors.push({ a: te, b: te });
    anchors.sort((x, y) => x.a - y.a);
    const r = timed('synchronisation des clés', () => syncProfiles(As, Bs, anchors.map((x) => ({ a: x.a, b: x.b }))));
    // les ancres des fentes sont placées exactement à l'aplomb des tubes
    const at = new Map();
    anchors.forEach((x, j) => { if (x.slot) at.set(x.slot, r.at[j]); });
    slotAt = slots.map((s) => at.get(s));
    slotAt.forEach((idx, j) => { r.A[idx] = slots[j].pa; r.B[idx] = slots[j].pb; });
    As = r.A; Bs = r.B;
    // Écart de la surface au milieu de l'envergure dû à la synchronisation
    if (mode !== 'silhouette') {
      const dist = loopDistance(before);
      let dev = 0;
      for (let i = 0; i < As.length; i++) dev = Math.max(dev, dist({ x: (As[i].x + Bs[i].x) / 2, y: (As[i].y + Bs[i].y) / 2 }));
      const f2 = (v) => String(Math.round(v * 100) / 100).replace('.', ',');
      checks.push(dev > 0.5
        ? { level: 'warn', text: `Clés d’aile : la synchronisation des fentes écarte la surface de ${f2(dev)} mm au milieu de l’envergure (tubes très décalés d’un bout à l’autre).` }
        : { level: 'ok', text: `Clés d’aile : fentes synchronisées sur les deux profils (écart de surface ${f2(dev)} mm au plus).` });
    }
  }

  const contour = { a: sA, b: sB, side: ps.entry === 'back' ? 'back' : 'front' };
  const loopPts = [];
  const holeOut = [];
  // Fente du bloc : au point le plus éloigné de l'entrée (bord de fuite si on entre par l'avant), le fil
  // traverse jusqu'à la face opposée du bloc, en sort de quelques mm, et revient par sa saignée.
  let opp = -1;
  if (ps.split) {
    const sc = (i) => (ps.entry === 'back' ? -1 : 1) * (As[i].x + Bs[i].x);
    opp = 0;
    for (let i = 1; i < As.length - 1; i++) if (sc(i) > sc(opp) + 1e-9) opp = i;
  }
  for (let i = 0; i < As.length; i++) {
    loopPts.push([As[i], Bs[i]]);
    const j = slotAt.indexOf(i);
    if (j >= 0) {
      const { hl } = slots[j];
      let ringA, ringB;
      if (hl.shape.kind === 'rect') {
        ringA = rectRing(hl.A, hl.shape, hl.inset, hl.dir); ringB = rectRing(hl.B, hl.shape, hl.inset, hl.dir);
      } else {
        const nr = ringSegments(hl.rho);
        ringA = holeRing(hl.A, hl.rho, hl.dir, nr); ringB = holeRing(hl.B, hl.rho, hl.dir, nr);
      }
      for (let k = 0; k < ringA.length; k++) loopPts.push([ringA[k], ringB[k]]); // fente puis tour du trou
      holeOut.push({ ...hl, side: slots[j].side, done: loopPts.length - 1 });    // trou fini (indice dans le contour)
      loopPts.push([As[i], Bs[i]]);                                              // retour par la fente
    }
    if (i === opp) {
      const out = Math.max(2, Math.min(ps.lead, 5));
      const ox = ps.entry === 'back' ? blk.min[0] - out : blk.max[0] + out;
      loopPts.push([{ x: ox, y: As[i].y, w: As[i].w }, { x: ox, y: Bs[i].y, w: Bs[i].w }], [As[i], Bs[i]]);
    }
  }
  if (ps.split) checks.push({ level: 'ok', text: `Bloc fendu au ${ps.entry === 'back' ? 'bord d’attaque' : 'bord de fuite'} : le fil traverse jusqu’à la face ${ps.entry === 'back' ? 'avant' : 'arrière'} du bloc puis revient, les dépouilles du dessus et du dessous sont séparées.` });
  const c0 = cycle(contour, [...loopPts, [sA, sB]], null); // tour complet par le dessus, sortie par la saignée
  for (const ho of holeOut) { ho.cycle = 0; ho.doneAt = c0 + 1 + ho.done; } // image où le trou est fini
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

  return { mode, autoMode, reason, frames, cuts, cutStart, cutEnd, holes: holeOut, length, duration: t, feed, kerf, kerfRange, checks, faces: { wA, wB }, material: mat, profiles, block: blk, span,
    ends: ruled ? { A: ruled.A, B: ruled.B, matrix: frameMatrix, wA: fA, wB: fB } : null, synced, sweep, yaw: rib ? rib.yaw : 0 }; // ends : profils des deux bouts en correspondance (points de synchro)
}

/**
 * Points de synchronisation de la pièce (piece.sync, coordonnées du modèle) appliqués aux profils des
 * deux bouts A (w = wA) et B (w = wB), dans le repère de la machine. Retourne { A, B, at, notes }.
 */
function applySync(sync, matrix, A, B, wA, wB, tol) {
  const notes = [], pairs = [];
  const near = Math.max(3, tol * 10);
  sync.forEach((s, k) => {
    let pa = applyMatrix(matrix, s.a), pb = applyMatrix(matrix, s.b);
    if (pa[1] > pb[1]) [pa, pb] = [pb, pa]; // le point du côté w le plus petit est sur le profil A
    const ha = nearestOnLoop(A, { x: pa[0], y: pa[2] }), hb = nearestOnLoop(B, { x: pb[0], y: pb[2] });
    const off = Math.max(ha.d, hb.d, Math.abs(pa[1] - wA), Math.abs(pb[1] - wB));
    if (off > near) notes.push({ level: 'warn', text: `Point de synchronisation ${k + 1} : il n’est plus sur les bouts de la pièce (écart ${off.toFixed(1)} mm). La pièce a-t-elle été coupée ou modifiée ? Replace-le dans Découpe.` });
    pairs.push({ a: ha.u, b: hb.u });
  });
  const r = syncLoops(A, B, pairs, { byLength: true });
  if (r.error) { notes.push({ level: 'error', text: r.error }); return { notes }; }
  notes.push({ level: 'ok', text: `${pairs.length} point${pairs.length > 1 ? 's' : ''} de synchronisation : les deux bouts du fil y passent au même moment.` });
  return { ...r, notes };
}

/**
 * Saignée en chaque point des profils A et B (mm), d'après la vitesse de chaque côté.
 * Sur chaque segment, le côté qui parcourt le plus de chemin va à la vitesse de coupe, l'autre
 * proportionnellement moins vite ; en un point, on prend la moyenne des deux segments voisins.
 */
export function kerfBySpeed(A, B, mat) {
  const n = A.length;
  const segA = [], segB = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const da = Math.hypot(A[j].x - A[i].x, A[j].y - A[i].y), db = Math.hypot(B[j].x - B[i].x, B[j].y - B[i].y);
    const dm = Math.max(da, db);
    segA.push(dm > 1e-9 ? da / dm : 1);
    segB.push(dm > 1e-9 ? db / dm : 1);
  }
  const at = (seg, i) => kerfAt(mat, mat.feed * (seg[(i - 1 + n) % n] + seg[i]) / 2);
  const kA = A.map((_, i) => at(segA, i)), kB = B.map((_, i) => at(segB, i));
  const all = kA.concat(kB);
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  return { A: kA, B: kB, range: { min: Math.min(...all), max: Math.max(...all) }, meanA: mean(kA), meanB: mean(kB) };
}

function fail(text, mode, autoMode, reason) {
  return { mode, autoMode, reason, frames: [], length: 0, duration: 0, checks: [{ level: 'error', text }], faces: null };
}

// ------------------------------------------------------------------ broche rotative (5 axes)
//
// L'axe de la broche suit X (perpendiculaire au fil), à la hauteur c.y et à la position c.w le long du fil.
// Pour un angle r (°), un point du bloc (w, y) est vu sur la machine tourné de r autour de l'axe.
// Chaque passe : la broche est mise à un angle, le fil suit la silhouette de la pièce vue dans l'axe du fil
// (comme une coupe normale), en laissant un tenon qui relie la pièce au mandrin. Avec une torsion, la broche
// tourne pendant la coupe, proportionnellement à l'avance le long de la pièce (pièces vrillées).
// Images : { a, b, L, R, cut, t, r, pass } avec r l'angle de la broche en degrés.

/** Point machine (w le long du fil, y hauteur) -> repère du bloc pour un angle r (°) de la broche autour de c. */
export function rotaryLocal(w, y, r, c) {
  const a = (r * Math.PI) / 180, co = Math.cos(a), si = Math.sin(a);
  const dw = w - c.w, dy = y - c.y;
  return { w: c.w + dw * co + dy * si, y: c.y - dw * si + dy * co };
}

/** Maillage tourné de r (°) autour de l'axe de la broche (position sur la machine quand la broche est à r). */
function rotateMesh(mesh, r, c) {
  const a = (r * Math.PI) / 180, co = Math.cos(a), si = Math.sin(a);
  const P = mesh.positions, out = new Float32Array(P.length);
  for (let i = 0; i < P.length; i += 3) {
    const dw = P[i + 1] - c.w, dy = P[i + 2] - c.y;
    out[i] = P[i]; out[i + 1] = c.w + dw * co - dy * si; out[i + 2] = c.y + dw * si + dy * co;
  }
  return { positions: out, indices: mesh.indices };
}

/** Premier croisement (x le plus petit, x > x0) de la droite horizontale y avec le contour : { x, i, u } ou null. */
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

function buildRotary(job, machine, mat) {
  const R = job.rotary, c = R.c, S = job.cut.spindle;
  const checks = [];
  const kerf = mat.kerf || 0;
  const passesIn = (S.passes && S.passes.length ? S.passes : [{ angle: 0, twist: 0 }]);
  const neckY = R.neck + kerf / 2;
  const xOut = job.block.max[0] + 10;
  const yHigh = Math.min(machine.travel.y, c.y + R.swing + 10);
  const pieceLen = Math.max(1, R.x1 - R.x0);
  // Angle de la broche quand le fil est en x (torsion répartie du début à la fin de la pièce)
  const angleAt = (p, x) => p.angle + (p.twist || 0) * Math.max(0, Math.min(1, (x - R.x0) / pieceLen));

  const passes = [];
  for (const [k, p] of passesIn.entries()) {
    const s = silhouetteLoop(rotateMesh(job.mesh, p.angle, c));
    if (!s) return fail(`Passe ${k + 1} : impossible de calculer la silhouette de la pièce.`, 'rotary', 'rotary', 'broche rotative');
    const loop = s.loop, K = offsetLoop(loop, kerf / 2);
    const top = hitRight(K, R.xJ, c.y + neckY), bot = hitRight(K, R.xJ, c.y - neckY);
    if (!top || !bot) {
      checks.push({ level: 'error', text: `Passe ${k + 1} (${p.angle}°) : le tenon (Ø ${Math.round(2 * R.neck)} mm) est plus gros que la pièce au bout du mandrin. Réduis son rayon.` });
      continue;
    }
    // Point le plus en arrière du contour : le fil ressort par là, vers l'arrière du bloc
    let f = 0;
    for (let i = 1; i < K.length; i++) if (K[i].x > K[f].x) f = i;
    const at = (h) => ({ x: K[h.i].x + (K[(h.i + 1) % K.length].x - K[h.i].x) * h.u, y: K[h.i].y + (K[(h.i + 1) % K.length].y - K[h.i].y) * h.u });
    const n = K.length;
    // Du tenon (haut) au tenon (bas) en passant par le point arrière : sens avant ou arrière du contour
    const walk = (dir) => {
      const pts = [at(top)];
      let i = dir > 0 ? (top.i + 1) % n : top.i, seen = false, guard = 0;
      const stop = dir > 0 ? bot.i : (bot.i + 1) % n;
      while (guard++ <= n) {
        pts.push(K[i]);
        if (i === f) seen = true;
        if (i === stop) break;
        i = (i + dir + n) % n;
      }
      pts.push(at(bot));
      return { pts, seen };
    };
    // Les deux croisements sur le même segment : un seul sens ne repasse pas entre eux
    let w;
    if (top.i === bot.i) w = walk(bot.u > top.u ? -1 : 1);
    else { w = walk(1); if (!w.seen) w = walk(-1); }
    const iF = w.seen ? w.pts.indexOf(K[f]) : w.pts.length - 1;
    passes.push({ ...p, loop, K, over: w.pts.slice(0, iF + 1), under: w.pts.slice(iF) });
  }

  const span = machine.span;
  const feed = Math.min(mat.feed, machine.feed.rapid);
  const rapid = machine.feed.rapid;
  const frames = [];
  let t = 0;
  const ws = [c.w - R.side / 2, c.w + R.side / 2]; // le fil traverse le bloc entre ces deux positions
  const push = (q, r, cut, pass, pause = 0) => {
    const prev = frames[frames.length - 1];
    if (prev) {
      let d;
      if (cut) {
        // Chemin du fil dans la mousse (repère du bloc) : le côté du bloc qui bouge le plus
        d = Math.max(...ws.map((w) => {
          const A = rotaryLocal(w, q.y, r, c), B = rotaryLocal(w, prev.a.y, prev.r, c);
          return Math.hypot(q.x - prev.a.x, A.w - B.w, A.y - B.y);
        }));
      } else d = Math.max(Math.hypot(q.x - prev.a.x, q.y - prev.a.y), Math.abs(r - prev.r));
      t += (d / (cut ? feed : rapid)) * 60;
    }
    t += pause;
    const a = { x: q.x, y: q.y };
    frames.push({ a, b: a, L: a, R: a, cut, t, r, pass });
  };
  const home = { x: 0, y: 0 };
  frames.push({ a: home, b: home, L: home, R: home, cut: false, t: 0, r: 0, pass: -1 });
  push({ x: 0, y: yHigh }, 0, false, -1);                          // monte à la verticale devant la broche
  const cuts = [];
  let r = 0;
  for (const [k, p] of passes.entries()) {
    const r0 = p.angle;
    if (k === 0) push({ x: 0, y: yHigh }, r0, false, k);            // broche à l'angle de la passe (fil devant)
    else {
      push({ x: xOut, y: frames[frames.length - 1].a.y }, r0, false, k); // broche tournée, fil derrière le bloc
      push({ x: xOut, y: yHigh }, r0, false, k);
    }
    push({ x: R.xJ, y: yHigh }, r0, false, k);                     // au-dessus du bloc, juste après les mors
    push({ x: R.xJ, y: yHigh }, r0, false, k, mat.preheat || 0);   // préchauffage
    const s0 = frames.length - 1;
    const cutTo = (q) => push(q, angleAt(p, q.x), true, k);
    cutTo({ x: R.xJ, y: c.y + neckY });                            // descend jusqu'au tenon
    for (const q of p.over) cutTo(q);                              // dessus de la pièce jusqu'au bout arrière
    for (const q of p.under.slice(1)) cutTo(q);                    // dessous, retour vers le tenon
    cutTo({ x: R.xJ, y: c.y - neckY });
    for (const q of [...p.under].reverse()) cutTo(q);              // revient par sa saignée jusqu'au bout arrière
    const end = p.over[p.over.length - 1];
    cutTo({ x: xOut, y: end.y });                                  // sort derrière le bloc
    cuts.push([s0, frames.length - 1, `passe ${k + 1} : broche a ${p.angle} deg${p.twist ? `, torsion ${p.twist} deg` : ''}`]);
    r = frames[frames.length - 1].r;
  }
  if (!passes.length) return { ...fail(checks[0] ? checks[0].text : 'Aucune passe.', 'rotary', 'rotary', 'broche rotative'), checks };
  // Retour : broche ramenée à 0 derrière le bloc, puis le fil passe au-dessus et revient à l'origine
  const last = frames[frames.length - 1].a;
  push({ x: xOut, y: last.y }, 0, false, -1);
  push({ x: xOut, y: yHigh }, 0, false, -1);
  push({ x: 0, y: yHigh }, 0, false, -1);
  push(home, 0, false, -1);
  const cutStart = cuts[0][0], cutEnd = cuts[cuts.length - 1][1];

  let length = 0;
  for (const [s, e] of cuts) for (let i = s + 1; i <= e; i++) length += Math.hypot(frames[i].a.x - frames[i - 1].a.x, frames[i].a.y - frames[i - 1].a.y);
  const lim = { maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const fr of frames) { lim.maxX = Math.max(lim.maxX, fr.a.x); lim.minY = Math.min(lim.minY, fr.a.y); lim.maxY = Math.max(lim.maxY, fr.a.y); }
  const r1 = (v) => String(Math.round(v * 10) / 10).replace('.', ',');
  if (lim.maxX > machine.travel.x + 0.01) checks.push({ level: 'error', text: `Le fil doit aller à X = ${r1(lim.maxX)} mm (derrière le bloc), au-delà de la course (${machine.travel.x} mm).` });
  if (lim.minY < -0.01) checks.push({ level: 'error', text: `Le fil doit descendre à Y = ${r1(lim.minY)} mm, sous l’origine : remonte l’axe de la broche.` });
  if (lim.maxY > machine.travel.y + 0.01) checks.push({ level: 'error', text: `Le fil doit monter à Y = ${r1(lim.maxY)} mm, au-delà de la course (${machine.travel.y} mm).` });
  return {
    mode: 'rotary', autoMode: 'rotary', reason: 'broche rotative',
    rotary: { c, swing: R.swing, side: R.side, xJ: R.xJ, passes: passes.map((p) => ({ angle: p.angle, twist: p.twist || 0, loop: p.loop })) },
    frames, cuts, cutStart, cutEnd, holes: [], length, duration: t, feed, kerf, checks,
    faces: { wA: job.block.min[1], wB: job.block.max[1] }, material: mat, profiles: { A: passes[0].loop, B: passes[0].loop }, block: job.block, span,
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
