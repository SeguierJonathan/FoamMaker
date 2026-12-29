// Génération du G-code (FluidNC / GRBL) à partir de la trajectoire calculée (path.js).
// Chaque ligne garde l'intervalle de temps de simulation qu'elle couvre : la page G-code
// fait défiler le code en même temps que la machine, et permet le pas à pas.
import { heatGcode, CONTROLLERS, wireAxes, carriagesSwapped, originFront } from '../machine/machine.js';
import { formatDuration } from '../core/format.js';

/** Nombre pour le G-code : arrondi à `decimals` chiffres, sans zéros inutiles ni « -0 ». */
function num(value, decimals = 3) {
  const factor = 10 ** decimals;
  const text = (Math.round(value * factor) / factor).toFixed(decimals).replace(/\.?0+$/, '');
  return text === '-0' ? '0' : text;
}

/** Texte en ASCII : certains contrôleurs n'aiment pas les accents, même en commentaire. */
function ascii(text) {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // accents séparés de leur lettre par la normalisation
    .replace(/[–—]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/≈/g, '~')
    .replace(/[^\x20-\x7e]/g, '');
}

/** Un commentaire G-code est entre parenthèses : il ne peut pas en contenir lui-même. */
const comment = (text) => `(${String(text).replace(/[()]/g, '')})`;

/**
 * @param {import('./pathResult.js').WirePath} path
 * @param {object} machine
 * @param {object} [options]
 * @param {string} [options.name]  nom de la pièce, en tête du fichier
 * @param {number} [options.decimals]  décimales des coordonnées
 * @param {number} [options.minStep]  les déplacements de coupe plus courts sont regroupés (mm)
 * @returns {{lines: Array, text: string, stats: object}}
 *   lines : [{ text, kind, tStart, tEnd, frame }] avec
 *   kind : 'comment' | 'setup' | 'rapid' | 'cut' | 'heat' | 'pause' | 'end' ;
 *   frame : indice de l'image de trajectoire atteinte à la fin de la ligne (lignes de mouvement).
 */
export function generateGcode(path, machine, { name = 'pièce', decimals = 3, minStep = 0.05 } = {}) {
  const material = path.material;
  const axes = machine.axes;
  const fourAxes = machine.type !== '2axes';
  // Broche rotative (tournage) : angle en degrés sur son axe, sens inversé au besoin
  const lathe = path.mode === 'rotary' && machine.type === '5axes';
  // Origine devant l'opérateur : les chariots sont échangés (voir machine.js), ce qui inverse aussi le
  // sens de rotation vu par la pièce
  const swapped = carriagesSwapped(machine);
  const spindleSign = (lathe && machine.spindle.invert ? -1 : 1) * (lathe && swapped ? -1 : 1);
  const ends = wireAxes(machine);
  const heat = heatGcode(machine, material.heat);

  const lines = [];
  let now = 0; // heure de simulation des lignes sans durée (réglages, commentaires)
  const add = (text, kind, { tStart = now, tEnd = now, frame = null } = {}) => {
    lines.push({ text: ascii(text), kind, tStart, tEnd, frame });
  };

  const coords = (frame) => {
    // Position de chaque axe moteur : bout W = 0 du fil (L) et bout W = span (R). Machine 2 axes : les
    // deux bouts ont les mêmes axes, c'est L qui compte (écrit en dernier).
    const at = {
      [ends.R.x]: frame.R.x, [ends.R.y]: frame.R.y, [ends.L.x]: frame.L.x, [ends.L.y]: frame.L.y,
    };
    let text = `${axes.x}${num(at.x, decimals)} ${axes.y}${num(at.y, decimals)}`;
    if (fourAxes) text += ` ${axes.u}${num(at.u, decimals)} ${axes.v}${num(at.v, decimals)}`;
    if (lathe) text += ` ${machine.spindle.axis}${num(spindleSign * (frame.r || 0), decimals)}`;
    return text;
  };
  // Distance vue par le contrôleur : tous les axes du mouvement (les degrés de la broche comptent comme des mm)
  const distance = (from, to) => Math.hypot(
    to.L.x - from.L.x,
    to.L.y - from.L.y,
    ...(fourAxes ? [to.R.x - from.R.x, to.R.y - from.R.y] : []),
    ...(lathe ? [(to.r || 0) - (from.r || 0)] : []),
  );

  for (const text of headerComments(path, machine, name, { fourAxes, lathe })) add(comment(text), 'comment');
  add('G21 (millimètres)', 'setup');
  add('G90 (coordonnées absolues)', 'setup');
  add('G94 (vitesse en mm/min)', 'setup');

  const frames = path.frames;
  // Une ou plusieurs coupes : [image de chauffe, dernière image chaude, titre] (outils : plusieurs coupes)
  const cuts = path.cuts || [[path.cutStart, path.cutEnd]];
  let lastFeed = null;
  let written = frames[0]; // dernière position écrite
  for (let i = 1; i < frames.length; i++) {
    const frame = frames[i];
    const t0 = written.t, t1 = frame.t;

    const starting = cuts.find(([first]) => first === i);
    if (starting) {
      // Chauffe puis attente de préchauffage (image sans déplacement, avec pause)
      if (starting[2]) add(comment(starting[2]), 'comment', { tStart: t0, tEnd: t0 });
      add(`${heat.on} (chauffe du fil ${material.heat} %)`, 'heat', { tStart: t0, tEnd: t0 });
      const pause = t1 - t0;
      if (pause > 1e-6) add(`G4 P${num(pause, 2)} (préchauffage)`, 'pause', { tStart: t0, tEnd: t1, frame: i });
      now = t1;
      written = frame;
      continue;
    }

    const cut = cuts.find(([first, last]) => i > first && i <= last);
    const moved = distance(written, frame);
    if (moved < 1e-9 && t1 - t0 < 1e-9) continue;
    // Micro-déplacements regroupés (fichier plus court, vitesse plus régulière)
    if (cut && moved < minStep && i < cut[1]) continue;

    if (cut) {
      // Vitesse recalculée segment par segment : la durée correspond à la vitesse de coupe
      // appliquée sur la pièce, même quand les chariots parcourent plus de distance.
      const feed = Math.max(1, Math.min(machine.feed.rapid, Math.round((moved / Math.max(t1 - t0, 1e-9)) * 60)));
      const feedWord = feed !== lastFeed ? ` F${feed}` : '';
      lastFeed = feed;
      add(`G1 ${coords(frame)}${feedWord}`, 'cut', { tStart: t0, tEnd: t1, frame: i });
    } else {
      add(`G0 ${coords(frame)}`, 'rapid', { tStart: t0, tEnd: t1, frame: i });
    }
    now = t1;
    written = frame;
    if (cut && i === cut[1]) add(`${heat.off} (arrêt de la chauffe)`, 'heat', { tStart: t1, tEnd: t1 });
  }
  add('M2 (fin du programme)', 'end');

  const text = lines.map((line) => line.text).join('\n') + '\n';
  return { lines, text, stats: { lines: lines.length, bytes: new Blob([text]).size, duration: path.duration } };
}

/** Commentaires en tête du fichier : pièce, machine, matériau, durée, rappel de l'origine. */
function headerComments(path, machine, name, { fourAxes, lathe }) {
  const axes = machine.axes, material = path.material;
  const controller = (CONTROLLERS.find((c) => c.id === machine.controller) || CONTROLLERS[0]).label;
  let axesText = fourAxes ? `${axes.x}${axes.y} (gauche) + ${axes.u}${axes.v} (droite)` : `${axes.x}${axes.y}`;
  if (lathe) axesText += ` + ${machine.spindle.axis} (broche, degres)`;
  const kerf = path.kerfRange
    ? `${path.kerfRange.min.toFixed(2)} à ${path.kerfRange.max.toFixed(2)}`
    : path.kerf;
  const comments = [
    `FoamMaker — ${name}`,
    `Machine : ${machine.name} (${controller}), axes ${axesText}`,
    `Matériau : ${material.name} — ${path.feed} mm/min, saignée ${kerf} mm, chauffe ${material.heat} %`,
    `Coupe ${num(path.length, 1)} mm, durée ≈ ${formatDuration(path.duration)}`,
    'Origine : fil en X0 Y0 (prise d’origine faite avant de lancer)',
  ];
  if (originFront(machine)) {
    comments.push(`Origine devant l'operateur, chariot ${axes.x}${axes.y} a gauche${fourAxes ? `, ${axes.u}${axes.v} a droite` : ''}`);
  }
  if (lathe) {
    const spindle = machine.spindle;
    comments.push(`Broche : bloc serre dans le mandrin (face a X${num(spindle.faceX, 1)}), axe le long de X a Y${num(spindle.axisY, 1)}, angle ${spindle.axis}0 au depart`);
  }
  return comments;
}

/** Nom de fichier sans accents ni espaces (cartes SD, contrôleurs). */
export function gcodeFileName(name) {
  const safe = (name || 'piece')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\w.-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (safe || 'piece') + '.nc';
}

/** Indice de la ligne en cours à l'instant t (dernière ligne commencée). */
export function lineAt(lines, t) {
  let lo = 0, hi = lines.length - 1, best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].tStart < t) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}
