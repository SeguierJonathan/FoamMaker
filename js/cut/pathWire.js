// Trajectoire du fil autour d'une pièce posée sur la table (coupe classique, sans broche rotative).
//
// Étapes :
//  1. lire les profils des deux bouts de la pièce et choisir le mode (profils ou silhouette) ;
//  2. placer les clés d'aile, décaler les profils de la saignée ;
//  3. ordonner le contour depuis le point d'entrée, y insérer les fentes (clés d'aile, bloc fendu) ;
//  4. dérouler le tout image par image (position des chariots, durée) et vérifier les courses.
//
// Repère : x = X machine, w = le long du fil, y = hauteur (Y machine).
// Les profils sont calculés sur les faces de la pièce (w = wA et w = wB) puis prolongés jusqu'aux
// points d'attache du fil (w = 0 : chariot XY, w = span : chariot UV).
import { silhouetteLoop } from '../geometry/section.js';
import { transformMesh, computeBounds } from '../geometry/mesh.js';
import { applyPoint, invertRigid } from '../geometry/matrix.js';
import { frNumber, round } from '../core/format.js';
import { kerfAt } from './materials.js';
import { planHoles, resolveTubes } from './spars.js';
import { failedPath } from './pathResult.js';
import { readEndProfiles, applyKerf, wingSweep, liftToMachine } from './pathProfiles.js';
import { deltaProfiles, deltaOrder, squareCaps } from './pathDelta.js';
import { travelOrder, findSlots, syncSlots, splitIndex, contourPoints } from './pathContour.js';
import { WireRecorder } from './wireRecorder.js';

/**
 * @param {object} job  pièce placée (layoutJob)
 * @param {object} machine
 * @param {object} material
 * @param {{mode:string, lead:number, entry:string, split:boolean}} settings  réglages de trajectoire
 * @param {Function} timed  mesure d'une étape (journal de rapidité)
 * @returns {import('./pathResult.js').WirePath}
 */
export function buildWirePath(job, machine, material, settings, timed) {
  const checks = [];
  const bounds = job.piece;
  const tol = Math.max(0.3, 0.002 * Math.max(...bounds.size));
  const wA = bounds.min[1], wB = bounds.max[1]; // faces de la pièce sur la machine (le long du fil)

  // ---------------------------------------------------------------- 1. profils et mode
  // Aile tournée à plat (méthode Lauverjat) : les profils se lisent sur les nervures de l'aile non
  // tournée (repère des nervures), puis sont placés sur la machine point par point (chaque point a son w).
  const rib = job.rib;
  const ribMesh = rib ? transformMesh(job.mesh, invertRigid(rib.toMachine)) : job.mesh;
  const ribBounds = rib ? computeBounds(ribMesh) : bounds;
  const faceA = ribBounds.min[1], faceB = ribBounds.max[1]; // faces dans le repère des nervures
  const frameMatrix = rib ? rib.matrix : job.matrix; // modèle -> repère des nervures

  const ruled = readEndProfiles(ribMesh, faceA, faceB, { sync: job.sync || [], frameMatrix, tol, timed, checks });
  const synced = ruled ? ruled.synced : 0;
  const isRuled = !!ruled && ruled.dev <= tol;
  // Des points de synchronisation demandent le mode profils (c'est pour lui qu'ils sont placés)
  const autoMode = isRuled || (synced && ruled) ? 'profiles' : 'silhouette';
  const reason = !isRuled
    ? 'la section change le long du fil'
    : ruled.diff <= tol
      ? 'pièce à section constante'
      : 'pièce réglée (profils différents aux deux bouts)';
  const mode = settings.mode === 'auto' ? autoMode : settings.mode;

  let A, B; // profils suivis par le fil sur chaque face
  let delta = null; // mode Delta : profils projetés (pathDelta.js)
  if (mode === 'profiles' || mode === 'delta') {
    if (!ruled) return failedPath('Impossible de lire les profils aux extrémités de la pièce.', mode, autoMode, reason);
    if (!isRuled) checks.push(notRuledWarning(ruled.dev, synced));
    if (machine.type === '2axes' && ruled.diff > tol) {
      checks.push({
        level: 'error',
        text: 'Les deux bouts de la pièce ont des profils différents : il faut une machine 4 axes (ou le mode silhouette).',
      });
    }
    A = ruled.A;
    B = ruled.B;
    if (mode === 'delta') {
      // Point (x, hauteur) d'une nervure -> machine
      const toPlace = (p, face) => {
        const q = [p.x, face === 'A' ? faceA : faceB, p.y];
        const [x, w, y] = rib ? applyPoint(rib.toMachine, q) : q;
        return { x, w, y };
      };
      delta = deltaProfiles(ruled, { toPlace, wA, wB });
      if (!delta) return failedPath('Mode Delta impossible : le fil ne peut pas rester parallèle au bord d’attaque de cette pièce.', mode, autoMode, reason);
      checks.push(...deltaNotes(delta, synced));
      A = delta.A;
      B = delta.B;
    }
  } else {
    const silhouette = timed('silhouette', () => silhouetteLoop(job.mesh));
    if (!silhouette) return failedPath('Impossible de calculer la silhouette de la pièce.', mode, autoMode, reason);
    A = silhouette.loop;
    B = silhouette.loop;
  }
  const turned = !!rib && mode === 'profiles'; // aile tournée à plat, nervures en biais par rapport au fil

  // ---------------------------------------------------------------- 2. clés d'aile et saignée
  const feed = Math.min(material.feed, machine.feed.rapid);
  const kerf = round(kerfAt(material, feed), 3);
  const profiles = { A, B }; // profils de la pièce (sans saignée), pour les vues en bout
  const holes = delta ? noSparHoles(job, checks) : planSparHoles(job, profiles, kerf, turned, timed, checks);
  const offset = applyKerf(A, B, { material, kerf, feed, mode, timed, checks });
  if (delta) squareCaps(delta, offset);
  A = offset.A;
  B = offset.B;

  // Flèche de l'aile (repère des nervures)
  const sweep = ruled && mode !== 'silhouette' ? wingSweep(ruled, faceB - faceA) : null;
  if (turned) {
    A = liftToMachine(A, faceA, rib.toMachine);
    B = liftToMachine(B, faceB, rib.toMachine);
    profiles.A = liftToMachine(profiles.A, faceA, rib.toMachine);
    profiles.B = liftToMachine(profiles.B, faceB, rib.toMachine);
    checks.push(turnedWingNote(rib.yaw, sweep));
  } else if (rib && !delta) {
    checks.push({
      level: 'warn',
      text: 'La rotation de l’aile ne sert qu’en mode « Profils » : en silhouette, la pièce est simplement coupée tournée.',
    });
  }

  // ---------------------------------------------------------------- 3. contour
  const fromBack = settings.entry === 'back';
  const entrySign = fromBack ? -1 : 1;
  const order = delta ? deltaOrder(delta, entrySign) : travelOrder(A, B, entrySign);
  // Profils dans l'ordre du parcours (le dernier point referme sur le premier)
  let contourA = order.map((i) => A[i]), contourB = order.map((i) => B[i]);

  // Départ hors du bloc, à la hauteur du point d'entrée
  const block = job.block;
  const startX = fromBack ? block.max[0] + settings.lead : block.min[0] - settings.lead;
  const start = {
    a: { x: startX, y: contourA[0].y, w: contourA[0].w },
    b: { x: startX, y: contourB[0].y, w: contourB[0].w },
    side: fromBack ? 'back' : 'front',
  };

  // Le fil passe au-dessus du bloc pour aller derrière (et revenir)
  if (fromBack && block.max[2] + 2 > machine.travel.y) {
    checks.push({
      level: 'error',
      text: 'Entrée par l’arrière : le fil ne peut pas passer au-dessus du bloc (course Y trop courte). Choisis l’entrée par l’avant.',
    });
  }

  // Clés d'aile : fente verticale depuis l'intrados ou l'extrados, coupée pendant le contour
  const slots = findSlots(holes, contourA, contourB, checks);
  let slotAt = [];
  if (slots.length) {
    const r = syncSlots(contourA, contourB, slots, { entrySign, measureDeviation: mode !== 'silhouette', timed, checks });
    contourA = r.A;
    contourB = r.B;
    slotAt = r.slotAt;
  }

  // Fente du bloc : au point le plus éloigné de l'entrée, le fil traverse jusqu'à la face opposée du
  // bloc, en sort de quelques mm, et revient par sa saignée.
  const exit = Math.max(2, Math.min(settings.lead, 5));
  const contour = contourPoints(contourA, contourB, {
    slots,
    slotAt,
    splitAt: settings.split ? splitIndex(contourA, contourB, entrySign) : -1,
    exitX: fromBack ? block.min[0] - exit : block.max[0] + exit,
  });
  if (settings.split) {
    checks.push({
      level: 'ok',
      text: `Bloc fendu au ${fromBack ? 'bord d’attaque' : 'bord de fuite'} : le fil traverse jusqu’à la face ${fromBack ? 'avant' : 'arrière'} du bloc puis revient, les dépouilles du dessus et du dessous sont séparées.`,
    });
  }

  // ---------------------------------------------------------------- 4. déroulement
  const span = machine.span;
  const recorder = new WireRecorder({
    toCarriages: carriageProjector({ parallel: mode === 'silhouette', wA, wB, span }),
    wA,
    wB,
    feed,
    rapid: machine.feed.rapid,
    safeY: Math.min(machine.travel.y, block.max[2] + 10),
    preheat: material.preheat || 0,
  });
  // Tour complet par le dessus, sortie par la saignée
  const firstFrame = recorder.cycle(start, [...contour.points, [start.a, start.b]], null);
  for (const hole of contour.holes) {
    hole.cycle = 0;
    hole.doneAt = firstFrame + 1 + hole.done; // image où le trou est fini
  }
  recorder.goHome();

  const { frames, cuts } = recorder;
  checks.push(...travelChecks(frames, machine, fromBack));
  if (delta) checks.push(...deltaHeightNote(frames));

  return {
    mode, autoMode, reason,
    frames, cuts, cutStart: cuts[0][0], cutEnd: cuts[cuts.length - 1][1],
    holes: contour.holes,
    contour: {
      first: firstFrame + 1,
      kinds: contour.kinds,
      ...(delta && { keep: contour.points.findIndex(([a]) => a === A[delta.leading]) }),
    },
    length: cutLength(frames, cuts), duration: recorder.time, feed: recorder.feed,
    kerf, kerfRange: offset.kerfRange,
    checks, faces: { wA, wB }, material, profiles, block, span,
    // Profils des deux bouts en correspondance, dans le repère des nervures (points de synchronisation)
    ends: ruled ? { A: ruled.A, B: ruled.B, matrix: frameMatrix, wA: faceA, wB: faceB } : null,
    synced, sweep, yaw: rib ? rib.yaw : 0,
  };
}

function notRuledWarning(dev, synced) {
  const text = synced
    ? `Avec les points de synchronisation, la surface coupée s'écarte de ${dev.toFixed(1).replace('.', ',')} mm du modèle 3D au milieu de la pièce (normal si la pièce vient d'un modèle qui n'est pas une surface réglée, ou si ses points ne se correspondent pas).`
    : `La pièce n'est pas réglée (écart de ${dev.toFixed(1)} mm au milieu) : le mode « profils » ne la reproduira pas exactement.`;
  return { level: 'warn', text };
}

function deltaNotes(delta, synced) {
  const notes = [{
    level: delta.deviation > 3 ? 'warn' : 'ok',
    text: `Mode Delta : le fil reste parallèle au bord d’attaque, les deux côtés font le même chemin. La surface s’écarte de ${frNumber(delta.deviation, 1)} mm au plus du modèle entre les deux bouts. Recoupe les extrémités le long des nervures et sépare la chute derrière le bord de fuite.`,
  }];
  if (synced) notes.push({ level: 'warn', text: 'Les points de synchronisation ne servent pas en mode Delta.' });
  return notes;
}

/** Derrière le bord de fuite, le fil en pente descend plus bas que la pièce : de combien la monter ? */
function deltaHeightNote(frames) {
  const lowest = Math.min(...frames.map((frame) => Math.min(frame.L.y, frame.R.y)));
  if (lowest >= -0.01) return [];
  return [{
    level: 'warn',
    text: `Mode Delta : derrière le bord de fuite, le fil penche et descend plus bas que la pièce, c’est normal. Ajoute ${Math.ceil(-lowest)} mm à la marge sous la pièce, ou rapproche le bloc du chariot côté saumon.`,
  }];
}

/** Mode Delta : le fil ne suit pas les nervures, il ne peut pas percer un trou de clé d'aile. */
function noSparHoles(job, checks) {
  if ((job.spars || []).length) {
    checks.push({ level: 'warn', text: 'Mode Delta : le trou de la clé d’aile n’est pas coupé. Choisis le mode Profils, sans rotation, pour le percer.' });
  }
  return [];
}

function turnedWingNote(yaw, sweep) {
  const n = (v) => frNumber(v, 1);
  const leadingEdge = sweep
    ? ` : le bord d’attaque fait ${n(Math.abs(sweep.le - yaw))}° avec la perpendiculaire au fil (${n(Math.abs(sweep.le))}° sans rotation)`
    : '';
  return {
    level: 'ok',
    text: `Aile tournée de ${n(yaw)}° à plat sur la table${leadingEdge}. La mousse est coupée jusqu’aux bouts du bloc : recoupe les extrémités le long des nervures.`,
  };
}

/**
 * Trous des clés d'aile dans cette pièce : où passe chaque tube sur les deux faces ?
 * Aile tournée à plat : le tube n'est plus parallèle au fil, son trou ne peut pas être coupé.
 */
function planSparHoles(job, profiles, kerf, turned, timed, checks) {
  if (turned) {
    if ((job.spars || []).length) {
      checks.push({
        level: 'warn',
        text: 'Aile tournée à plat : le tube de la clé d’aile n’est plus parallèle au fil, son trou n’est pas coupé. Remets la rotation à 0° pour le percer.',
      });
    }
    return [];
  }
  const resolved = resolveTubes(job);
  checks.push(...resolved.notes);
  return timed('clés d’aile', () => planHoles(resolved.tubes, profiles, kerf, checks));
}

/**
 * Prolonge le fil, qui passe par un point de chaque face de la pièce, jusqu'aux deux chariots
 * (w = 0 et w = span).
 * @param {object} o
 * @param {boolean} o.parallel  les deux chariots font le même mouvement (silhouette)
 * @returns {(a, b) => {L, R}}
 */
function carriageProjector({ parallel, wA, wB, span }) {
  return (a, b) => {
    // Chaque point peut avoir son propre w (aile tournée à plat) ; sinon : faces de la pièce
    const wa = a.w ?? wA, wb = b.w ?? wB;
    if (parallel || Math.abs(wb - wa) < 1e-6) return { L: { x: a.x, y: a.y }, R: { x: a.x, y: a.y } };
    const toLeft = (0 - wa) / (wb - wa), toRight = (span - wa) / (wb - wa);
    return {
      L: { x: a.x + (b.x - a.x) * toLeft, y: a.y + (b.y - a.y) * toLeft },
      R: { x: a.x + (b.x - a.x) * toRight, y: a.y + (b.y - a.y) * toRight },
    };
  };
}

/** Longueur coupée (mm) : sur chaque segment, le côté de la pièce qui parcourt le plus de chemin. */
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

/** Vérifie que les chariots restent dans les courses de la machine. */
function travelChecks(frames, machine, fromBack) {
  const lim = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const frame of frames) {
    for (const p of [frame.L, frame.R]) {
      lim.minX = Math.min(lim.minX, p.x);
      lim.maxX = Math.max(lim.maxX, p.x);
      lim.minY = Math.min(lim.minY, p.y);
      lim.maxY = Math.max(lim.maxY, p.y);
    }
  }
  const n = (v) => frNumber(v, 1);
  const errors = [];
  if (lim.minX < -0.01) {
    const why = fromBack
      ? 'les chariots sortent de la course'
      : 'pas assez de place devant le bloc, recule-le ou réduis la distance d’entrée';
    errors.push(`Le fil doit aller à X = ${n(lim.minX)} mm : ${why}.`);
  }
  if (lim.maxX > machine.travel.x + 0.01) {
    errors.push(`Le fil doit aller à X = ${n(lim.maxX)} mm, au-delà de la course (${machine.travel.x} mm).`);
  }
  if (lim.minY < -0.01) {
    errors.push(`Un chariot doit descendre à Y = ${n(lim.minY)} mm, sous l’origine : augmente la marge sous la pièce (bloc de mousse) ou vérifie la hauteur de la table.`);
  }
  if (lim.maxY > machine.travel.y + 0.01) {
    errors.push(`Un chariot doit monter à Y = ${n(lim.maxY)} mm, au-delà de la course (${machine.travel.y} mm).`);
  }
  return errors.map((text) => ({ level: 'error', text }));
}
