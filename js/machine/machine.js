// Profil de machine fil chaud.
//
// Repère machine (mm) :
//   X : horizontal, perpendiculaire au fil (avance du chariot), 0 = origine (home)
//   Y : vertical, 0 = position basse du fil (home)
//   W : le long du fil, 0 = chariot gauche (XY), W = span = chariot droit (UV)
// Dans la vue 3D (Z vers le haut) : X machine -> x, W -> y, Y machine -> z.
//
// Axes moteurs : x, y (chariot gauche), u, v (chariot droit), r (plateau tournant), a (broche rotative).
//
// Origine de la machine (machine.origin) :
//   'back'  : l'opérateur est du côté X = travel.x, l'origine au fond ; le chariot XY (W = 0) est à sa gauche.
//   'front' : l'origine est devant l'opérateur (côté X = 0), le chariot XY toujours à sa gauche. Vue de là,
//             le bout W = 0 du fil est à droite : c'est le chariot UV qui le porte, et le chariot XY porte le
//             bout W = span. Le G-code et la commande échangent donc les deux chariots (voir wireAxes),
//             et les vues 3D sont prises depuis X = 0. La pièce coupée est la même que dans l'autre cas.

import { uid } from '../core/db.js';
import { round } from '../core/format.js';

const DEGREES_PER_TURN = 360;

/** Types de machine proposés. `hint` : explication affichée sous le choix du type. */
export const MACHINE_TYPES = [
  {
    id: '4axes',
    label: '4 axes (XY + UV)',
    hint: 'Deux tours indépendantes : formes coniques (aile avec saumon plus petit).',
  },
  {
    id: '2axes',
    label: '2 axes (XY)',
    hint: 'Les deux extrémités du fil bougent ensemble : profils constants uniquement.',
  },
  {
    id: '4axes-rot',
    label: '4 axes + plateau tournant',
    hint: 'XY + UV avec un axe rotatif sous le bloc (simulation de la rotation à venir).',
  },
  {
    id: '5axes',
    label: '5 axes (XY + UV + broche rotative)',
    hint: 'XY + UV avec une broche rotative : un vireur à mandrin couché sur la table tient le bloc par un bout et le fait tourner autour d’un axe le long de X, perpendiculaire au fil. Le fil coupe la pièce sous plusieurs angles (vue de dessus, puis de côté…) ou en tournant pendant la coupe (pièces vrillées). La broche se désactive pièce par pièce pour couper normalement sur la table.',
  },
];

/** Contrôleurs pris en charge (dialecte du G-code). */
export const CONTROLLERS = [
  { id: 'fluidnc', label: 'FluidNC' },
  { id: 'grbl', label: 'GRBL (4 axes / grblHAL)' },
];

/** Parties du modèle 3D. `moves` : axes qui déplacent la partie. */
export const PARTS = [
  { id: 'frame', label: 'Bâti', moves: [] },
  { id: 'table', label: 'Table', moves: [] },
  { id: 'leftTower', label: 'Tour gauche (X)', moves: ['x'] },
  { id: 'leftCarriage', label: 'Chariot gauche (X + Y)', moves: ['x', 'y'] },
  { id: 'rightTower', label: 'Tour droite (U)', moves: ['u'] },
  { id: 'rightCarriage', label: 'Chariot droit (U + V)', moves: ['u', 'v'] },
  { id: 'rotary', label: 'Plateau tournant', moves: ['r'], onlyFor: '4axes-rot' },
  { id: 'spindle', label: 'Broche rotative (vireur + mandrin)', moves: ['a'], onlyFor: '5axes' },
];

/**
 * Pilotage de la chauffe du fil. `pwm` : la chauffe (%) est réglable depuis le G-code ;
 * `output` : la sortie porte un numéro à saisir ; `controllers` : contrôleurs qui la proposent.
 */
export const HEAT_MODES = [
  { id: 'm3', label: 'Sortie broche PWM (M3 S… / M5)', pwm: true, controllers: ['fluidnc', 'grbl'] },
  { id: 'm4', label: 'Sortie laser PWM (M4 S… / M5)', pwm: true, controllers: ['fluidnc', 'grbl'] },
  { id: 'm8', label: 'Sortie arrosage, tout ou rien (M8 / M9)', pwm: false, controllers: ['fluidnc', 'grbl'] },
  { id: 'm7', label: 'Sortie brouillard, tout ou rien (M7 / M9)', pwm: false, controllers: ['fluidnc', 'grbl'] },
  {
    id: 'm62',
    label: 'Sortie numérique, tout ou rien (M62 / M63)',
    pwm: false,
    output: true,
    controllers: ['fluidnc'],
  },
  { id: 'm67', label: 'Sortie analogique (M67 E… Q…)', pwm: true, output: true, controllers: ['fluidnc'] },
];

/**
 * Lignes G-code pour allumer / éteindre la chauffe à `percent` %.
 * Rend { on, off } : la ligne d'allumage et la ligne d'extinction.
 */
export function heatGcode(machine, percent) {
  const heat = machine.heat;
  const power = Math.round((heat.smax * percent) / 100); // valeur S correspondant à `percent` %
  switch (heat.mode) {
    case 'm4':
      return { on: `M4 S${power}`, off: 'M5' };
    case 'm8':
      return { on: 'M8', off: 'M9' };
    case 'm7':
      return { on: 'M7', off: 'M9' };
    case 'm62':
      return { on: `M62 P${heat.output}`, off: `M63 P${heat.output}` };
    case 'm67':
      return { on: `M67 E${heat.output} Q${Math.round(percent)}`, off: `M67 E${heat.output} Q0` };
    default:
      return { on: `M3 S${power}`, off: 'M5' };
  }
}

/** Axes motorisés selon le type de machine. */
export function motorAxes(machine) {
  if (machine.type === '2axes') return ['x', 'y'];
  if (machine.type === '4axes-rot') return ['x', 'y', 'u', 'v', 'r'];
  if (machine.type === '5axes') return ['x', 'y', 'u', 'v', 'a'];
  return ['x', 'y', 'u', 'v'];
}

/** Axes rotatifs (en degrés) : plateau tournant et broche. */
export const isRotaryAxis = (axis) => axis === 'r' || axis === 'a';

/** Lettre G-code d'un axe moteur (x, y, u, v, r : plateau, a : broche). */
export function axisLetter(machine, axis) {
  if (axis === 'r') return machine.rotary.axis;
  if (axis === 'a') return machine.spindle.axis;
  return machine.axes[axis];
}

/** Vrai si l'origine de la machine est devant l'opérateur (voir l'en-tête du fichier). */
export const originFront = (machine) => !!machine && machine.origin === 'front';

/**
 * Vrai si les deux chariots sont échangés : le bout W = 0 du fil (L dans les trajectoires) est porté par
 * les axes U V, et le bout W = span (R) par X Y. Seulement avec deux chariots et l'origine devant.
 */
export const carriagesSwapped = (machine) => originFront(machine) && machine.type !== '2axes';

/**
 * Axes moteurs de chaque bout du fil : { L: { x, y }, R: { x, y } } où chaque valeur est un rôle d'axe
 * ('x', 'y', 'u', 'v'). L : bout W = 0 du fil (côté face A de la pièce), R : bout W = span.
 */
export function wireAxes(machine) {
  if (machine.type === '2axes') return { L: { x: 'x', y: 'y' }, R: { x: 'x', y: 'y' } };
  return carriagesSwapped(machine)
    ? { L: { x: 'u', y: 'v' }, R: { x: 'x', y: 'y' } }
    : { L: { x: 'x', y: 'y' }, R: { x: 'u', y: 'v' } };
}

/**
 * Pose du modèle 3D (chariot W = 0 en x, y ; chariot W = span en u, v) d'après la position des axes
 * moteurs { x, y, u, v, … } ; les autres axes (r, a) passent tels quels.
 */
export function modelPose(machine, axes) {
  if (!carriagesSwapped(machine)) return { ...axes };
  return { ...axes, x: axes.u, y: axes.v, u: axes.x, v: axes.y };
}

/**
 * Noms, tels que l'opérateur les voit, des deux bouts du fil : { L, R } avec pour chacun
 * side ('gauche' | 'droit'), sideF ('gauche' | 'droite'), letters (ex. 'X/Y').
 */
export function wireEnds(machine) {
  const front = originFront(machine);
  const ends = wireAxes(machine);
  const lettersOf = (end) => `${machine.axes[end.x]}/${machine.axes[end.y]}`;
  const named = (isLeft, end) => ({
    side: isLeft ? 'gauche' : 'droit',
    sideF: isLeft ? 'gauche' : 'droite',
    letters: lettersOf(end),
  });
  return { L: named(!front, ends.L), R: named(front, ends.R) };
}

/** Libellé d'une partie du modèle 3D (tours et chariots : selon le côté où l'opérateur les voit). */
export function partLabel(machine, part) {
  if (!originFront(machine)) return part.label;
  const ends = wireEnds(machine);
  const letter = (end) => end.letters.split('/')[0];
  const labels = {
    leftTower: `Tour ${ends.L.sideF} (${letter(ends.L)})`,
    leftCarriage: `Chariot ${ends.L.side} (${ends.L.letters.replace('/', ' + ')})`,
    rightTower: `Tour ${ends.R.sideF} (${letter(ends.R)})`,
    rightCarriage: `Chariot ${ends.R.side} (${ends.R.letters.replace('/', ' + ')})`,
  };
  return labels[part.id] || part.label;
}

/** Pas par mm (ou par degré pour le plateau tournant et la broche). */
export function stepsPerUnit(machine, axis) {
  const motor = machine.motors[axis];
  const stepsPerTurn = motor.steps * motor.micro;
  return isRotaryAxis(axis) ? (stepsPerTurn * motor.ratio) / DEGREES_PER_TURN : stepsPerTurn / motor.pitch;
}

/** Profil d'une machine neuve, avec des dimensions courantes (mm) à ajuster. */
export function defaultMachine(name = 'Ma machine') {
  return {
    id: uid(),
    name,
    type: '4axes',
    controller: 'fluidnc',
    travel: { x: 1000, y: 500 }, // courses utiles des chariots
    origin: 'back', // origine au fond ('back') ou devant l'opérateur ('front'), voir l'en-tête du fichier
    span: 1200, // distance entre les deux chariots (longueur du fil)
    // centerW / centerX : table centrée entre les chariots / sur la course X (sinon offsetW / offsetX saisis)
    table: {
      width: 1000,
      depth: 800,
      centerW: true,
      centerX: true,
      offsetX: 100,
      offsetW: 100,
      top: -5,
      thickness: 20,
    },
    axes: { x: 'X', y: 'Y', u: 'Z', v: 'A' }, // lettres des axes dans le G-code
    feed: { cut: 300, rapid: 1200 }, // mm/min
    // Moteurs : pas par tour, micropas, mm par tour moteur (vis / courroie) ;
    // plateau et broche : tours moteur par tour de l'axe
    motors: {
      x: { steps: 200, micro: 16, pitch: 8 },
      y: { steps: 200, micro: 16, pitch: 8 },
      u: { steps: 200, micro: 16, pitch: 8 },
      v: { steps: 200, micro: 16, pitch: 8 },
      r: { steps: 200, micro: 16, ratio: 1 },
      a: { steps: 200, micro: 16, ratio: 1 },
    },
    heat: { mode: 'm3', smax: 1000, output: 0 }, // smax : valeur S pour 100 % (GRBL $30, FluidNC speed_map)
    rotary: { diameter: 400, centerX: 450, centerW: 600, axis: 'B' },
    // Broche rotative (5 axes) : axe le long de X (perpendiculaire au fil), le mandrin vers l'avant
    // (X = 0), le bloc vers l'arrière.
    // faceX : position X de la face du mandrin ; axisW : position de l'axe le long du fil (depuis le
    // chariot gauche) ; axisY : hauteur de l'axe (repère du fil) ; jaws : longueur serrée dans les
    // mors ; chuck : diamètre du mandrin ; capacity : plus gros bloc (côté) que le mandrin peut serrer.
    spindle: {
      axis: 'B',
      faceX: 220,
      axisW: 600,
      axisY: 230,
      chuck: 125,
      jaws: 30,
      capacity: 160,
      invert: false,
    },
    // Liaison réseau (FluidNC) : adresse, port HTTP, mémoire où envoyer les fichiers (sd | flash)
    connection: { host: '', port: 80, storage: 'sd' },
    // partId -> { meshId, fileName, offset:[x,y,z], rotation:[rx,ry,rz], scale, color } ou { hidden: true }
    models: {},
    createdAt: new Date().toISOString(),
  };
}

/**
 * Complète un profil (anciens profils, import) avec les valeurs par défaut.
 * Rend un nouvel objet ; les champs du profil reçu qui ne sont pas connus sont conservés.
 */
export function normalizeMachine(machine) {
  const defaults = defaultMachine(machine.name || 'Machine');
  // Profils créés avant l'option « centrée » : on garde la position saisie
  const isLegacyTable = machine.table && !('centerW' in machine.table);
  const table = {
    ...defaults.table,
    ...(isLegacyTable ? { centerW: false, centerX: false } : {}),
    ...(machine.table || {}),
  };
  const savedMotors = machine.motors || {};
  const motors = Object.fromEntries(
    Object.entries(defaults.motors).map(([axis, motor]) => [axis, { ...motor, ...(savedMotors[axis] || {}) }]),
  );
  return placeTable({
    ...defaults,
    ...machine,
    travel: { ...defaults.travel, ...(machine.travel || {}) },
    table,
    axes: { ...defaults.axes, ...(machine.axes || {}) },
    feed: { ...defaults.feed, ...(machine.feed || {}) },
    motors,
    heat: { ...defaults.heat, ...(machine.heat || {}) },
    rotary: { ...defaults.rotary, ...(machine.rotary || {}) },
    spindle: spindleOf(defaults.spindle, machine.spindle),
    connection: { ...defaults.connection, ...(machine.connection || {}) },
    models: { ...(machine.models || {}) },
    id: machine.id || defaults.id,
  });
}

/** Broche : valeurs par défaut ; l'ancienne broche parallèle au fil (x, y, w, tail) est oubliée. */
function spindleOf(defaults, saved) {
  if (!saved) return { ...defaults };
  // Les quatre champs de l'ancienne broche ne sont nommés ici que pour être écartés du résultat.
  const { x, y, w, tail, ...current } = saved;
  return { ...defaults, ...current };
}

/** Calcule la position de la table quand elle est centrée (modifie et retourne la machine). */
export function placeTable(machine) {
  const table = machine.table;
  if (table.centerW) table.offsetW = round((machine.span - table.width) / 2, 2);
  if (table.centerX) table.offsetX = round((machine.travel.x - table.depth) / 2, 2);
  return machine;
}

const isPositive = (value) => typeof value === 'number' && value > 0;
const error = (text) => ({ level: 'error', text });
const warning = (text) => ({ level: 'warn', text });

/**
 * Problèmes bloquants ou avertissements sur un profil.
 * Rend une liste de { level: 'error' | 'warn', text }, vide si tout va bien.
 */
export function checkMachine(machine) {
  const issues = [];
  checkDimensions(machine, issues);
  checkMotors(machine, issues);
  if (!isPositive(machine.feed.rapid)) issues.push(error('La vitesse à vide maxi doit être positive.'));
  checkHeat(machine, issues);
  if (machine.type === '5axes') checkSpindle(machine, issues);
  checkAxisLetters(machine, issues);
  return issues;
}

/** Nom, courses, longueur du fil et table. */
function checkDimensions(machine, issues) {
  const { travel, table } = machine;
  if (!machine.name || !machine.name.trim()) issues.push(error('Donne un nom à la machine.'));
  if (!isPositive(travel.x) || !isPositive(travel.y)) {
    issues.push(error('Les courses X et Y doivent être positives.'));
  }
  if (!isPositive(machine.span)) issues.push(error('La distance entre les chariots doit être positive.'));
  if (!isPositive(table.width) || !isPositive(table.depth)) {
    issues.push(error('Les dimensions de la table doivent être positives.'));
  }
  if (table.offsetW < 0 || table.offsetW + table.width > machine.span) {
    issues.push(warning('La table dépasse entre les tours : vérifie sa largeur et sa position le long du fil.'));
  }
}

/** Réglages des moteurs : seul le premier moteur fautif est signalé. */
function checkMotors(machine, issues) {
  for (const axis of motorAxes(machine)) {
    const motor = machine.motors[axis];
    const rotary = isRotaryAxis(axis);
    const advanceOk = rotary ? isPositive(motor.ratio) : isPositive(motor.pitch);
    if (!isPositive(motor.steps) || !isPositive(motor.micro) || !advanceOk) {
      const motorName = axis === 'a' ? 'de la broche' : axis.toUpperCase();
      const advanceName = rotary ? 'rapport' : 'mm par tour';
      issues.push(error(`Moteur ${motorName} : pas par tour, micropas et ${advanceName} doivent être positifs.`));
      break;
    }
  }
}

/** Sortie de chauffe : elle doit exister sur le contrôleur choisi. */
function checkHeat(machine, issues) {
  const heatMode = HEAT_MODES.find((mode) => mode.id === machine.heat.mode);
  if (!heatMode) return;
  if (!heatMode.controllers.includes(machine.controller)) {
    issues.push(error(`Chauffe : « ${heatMode.label} » n'existe pas avec ce contrôleur.`));
  }
  if (heatMode.pwm && heatMode.id !== 'm67' && !isPositive(machine.heat.smax)) {
    issues.push(error('Chauffe : la valeur S maxi doit être positive.'));
  }
}

/** Broche rotative (5 axes) : le mandrin doit tenir dans le volume balayé par le fil. */
function checkSpindle(machine, issues) {
  const spindle = machine.spindle;
  if (!isPositive(spindle.chuck) || !isPositive(spindle.capacity) || !(spindle.jaws >= 0)) {
    issues.push(error('Broche : diamètre du mandrin, capacité et longueur des mors doivent être positifs.'));
  }
  if (spindle.faceX <= 0 || spindle.faceX + spindle.jaws >= machine.travel.x) {
    issues.push(error('Broche : la face du mandrin doit être dans la course X du fil.'));
  }
  if (spindle.axisY <= 0 || spindle.axisY >= machine.travel.y) {
    issues.push(error('Broche : la hauteur de l’axe doit être dans la course Y du fil.'));
  }
  if (spindle.axisW <= 0 || spindle.axisW >= machine.span) {
    issues.push(error('Broche : l’axe doit être entre les deux chariots.'));
  }
  if (spindle.axisY - spindle.chuck / 2 < machine.table.top) {
    issues.push(warning('Broche : le mandrin descend sous le dessus de la table. Vérifie la hauteur de l’axe.'));
  }
}

/** Lettres des axes dans le G-code : une lettre par axe, toutes différentes. */
function checkAxisLetters(machine, issues) {
  const letters = motorAxes(machine).map((axis) => (axisLetter(machine, axis) || '').trim().toUpperCase());
  if (letters.some((letter) => !/^[A-Z]$/.test(letter))) {
    issues.push(error('Chaque axe doit avoir une lettre (A à Z).'));
  } else if (new Set(letters).size !== letters.length) {
    issues.push(error('Deux axes ont la même lettre.'));
  }
}

/** Résumé court d'une machine (type, courses, longueur du fil). */
export function machineSummary(machine) {
  const type = MACHINE_TYPES.find((candidate) => candidate.id === machine.type);
  const typeLabel = type ? type.label : machine.type;
  return `${typeLabel} · course ${machine.travel.x} × ${machine.travel.y} mm · fil ${machine.span} mm`;
}
