// Profil de machine fil chaud.
//
// Repère machine (mm) :
//   X : horizontal, perpendiculaire au fil (avance du chariot), 0 = origine (home)
//   Y : vertical, 0 = position basse du fil (home)
//   W : le long du fil, 0 = chariot gauche (XY), W = span = chariot droit (UV)
// Dans la vue 3D (Z vers le haut) : X machine -> x, W -> y, Y machine -> z.

import { uid } from '../core/db.js';

export const MACHINE_TYPES = [
  { id: '4axes', label: '4 axes (XY + UV)', hint: 'Deux tours indépendantes : formes coniques (aile avec saumon plus petit).' },
  { id: '2axes', label: '2 axes (XY)', hint: 'Les deux extrémités du fil bougent ensemble : profils constants uniquement.' },
  { id: '4axes-rot', label: '4 axes + plateau tournant', hint: 'XY + UV avec un axe rotatif sous le bloc (simulation de la rotation à venir).' },
  { id: '5axes', label: '5 axes (XY + UV + broche rotative)', hint: 'XY + UV avec une broche rotative : un vireur à mandrin couché sur la table tient le bloc par un bout et le fait tourner autour d’un axe le long de X, perpendiculaire au fil. Le fil coupe la pièce sous plusieurs angles (vue de dessus, puis de côté…) ou en tournant pendant la coupe (pièces vrillées). La broche se désactive pièce par pièce pour couper normalement sur la table.' },
];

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

/** Pilotage de la chauffe du fil. `pwm` : la chauffe (%) est réglable depuis le G-code. */
export const HEAT_MODES = [
  { id: 'm3', label: 'Sortie broche PWM (M3 S… / M5)', pwm: true, controllers: ['fluidnc', 'grbl'] },
  { id: 'm4', label: 'Sortie laser PWM (M4 S… / M5)', pwm: true, controllers: ['fluidnc', 'grbl'] },
  { id: 'm8', label: 'Sortie arrosage, tout ou rien (M8 / M9)', pwm: false, controllers: ['fluidnc', 'grbl'] },
  { id: 'm7', label: 'Sortie brouillard, tout ou rien (M7 / M9)', pwm: false, controllers: ['fluidnc', 'grbl'] },
  { id: 'm62', label: 'Sortie numérique, tout ou rien (M62 / M63)', pwm: false, output: true, controllers: ['fluidnc'] },
  { id: 'm67', label: 'Sortie analogique (M67 E… Q…)', pwm: true, output: true, controllers: ['fluidnc'] },
];

/** Lignes G-code pour allumer / éteindre la chauffe à `percent` %. */
export function heatGcode(m, percent) {
  const h = m.heat;
  const s = Math.round((h.smax * percent) / 100);
  switch (h.mode) {
    case 'm4': return { on: `M4 S${s}`, off: 'M5' };
    case 'm8': return { on: 'M8', off: 'M9' };
    case 'm7': return { on: 'M7', off: 'M9' };
    case 'm62': return { on: `M62 P${h.output}`, off: `M63 P${h.output}` };
    case 'm67': return { on: `M67 E${h.output} Q${Math.round(percent)}`, off: `M67 E${h.output} Q0` };
    default: return { on: `M3 S${s}`, off: 'M5' };
  }
}

/** Axes motorisés selon le type de machine. */
export function motorAxes(m) {
  return m.type === '2axes' ? ['x', 'y'] : m.type === '4axes-rot' ? ['x', 'y', 'u', 'v', 'r'] : m.type === '5axes' ? ['x', 'y', 'u', 'v', 'a'] : ['x', 'y', 'u', 'v'];
}

/** Axes rotatifs (en degrés) : plateau tournant et broche. */
export const isRotaryAxis = (a) => a === 'r' || a === 'a';

/** Lettre G-code d'un axe moteur (x, y, u, v, r : plateau, a : broche). */
export function axisLetter(m, a) {
  if (a === 'r') return m.rotary.axis;
  if (a === 'a') return m.spindle.axis;
  return m.axes[a];
}

/** Pas par mm (ou par degré pour le plateau tournant). */
export function stepsPerUnit(m, axis) {
  const mo = m.motors[axis];
  const perRev = mo.steps * mo.micro;
  return isRotaryAxis(axis) ? (perRev * mo.ratio) / 360 : perRev / mo.pitch;
}

export function defaultMachine(name = 'Ma machine') {
  return {
    id: uid(),
    name,
    type: '4axes',
    controller: 'fluidnc',
    travel: { x: 1000, y: 500 },          // courses utiles des chariots
    span: 1200,                           // distance entre les deux chariots (longueur du fil)
    // centerW / centerX : table centrée entre les chariots / sur la course X (sinon offsetW / offsetX saisis)
    table: { width: 1000, depth: 800, centerW: true, centerX: true, offsetX: 100, offsetW: 100, top: -5, thickness: 20 },
    axes: { x: 'X', y: 'Y', u: 'Z', v: 'A' }, // lettres des axes dans le G-code
    feed: { cut: 300, rapid: 1200 },      // mm/min
    // Moteurs : pas par tour, micropas, mm par tour moteur (vis / courroie) ; plateau : tours moteur par tour de plateau
    motors: {
      x: { steps: 200, micro: 16, pitch: 8 }, y: { steps: 200, micro: 16, pitch: 8 },
      u: { steps: 200, micro: 16, pitch: 8 }, v: { steps: 200, micro: 16, pitch: 8 },
      r: { steps: 200, micro: 16, ratio: 1 },
      a: { steps: 200, micro: 16, ratio: 1 },
    },
    heat: { mode: 'm3', smax: 1000, output: 0 }, // smax : valeur S pour 100 % (GRBL $30, FluidNC speed_map)
    rotary: { diameter: 400, centerX: 450, centerW: 600, axis: 'B' },
    // Broche rotative (5 axes) : axe le long de X (perpendiculaire au fil), le mandrin vers l'avant (X = 0), le bloc vers l'arrière.
    // faceX : position X de la face du mandrin ; axisW : position de l'axe le long du fil (depuis le chariot gauche) ;
    // axisY : hauteur de l'axe (repère du fil) ; jaws : longueur serrée dans les mors ; chuck : diamètre du mandrin ;
    // capacity : plus gros bloc (côté) que le mandrin peut serrer.
    spindle: { axis: 'B', faceX: 220, axisW: 600, axisY: 230, chuck: 125, jaws: 30, capacity: 160, invert: false },
    // Liaison réseau (FluidNC) : adresse, port HTTP, mémoire où envoyer les fichiers (sd | flash)
    connection: { host: '', port: 80, storage: 'sd' },
    models: {},                           // partId -> { meshId, fileName, offset:[x,y,z], rotation:[rx,ry,rz], scale, color }
    createdAt: new Date().toISOString(),
  };
}

/** Complète un profil (anciens profils, import) avec les valeurs par défaut. */
export function normalizeMachine(m) {
  const d = defaultMachine(m.name || 'Machine');
  // Profils créés avant l'option « centrée » : on garde la position saisie
  const legacy = m.table && !('centerW' in m.table);
  const table = { ...d.table, ...(legacy ? { centerW: false, centerX: false } : {}), ...(m.table || {}) };
  return placeTable({
    ...d,
    ...m,
    travel: { ...d.travel, ...(m.travel || {}) },
    table,
    axes: { ...d.axes, ...(m.axes || {}) },
    feed: { ...d.feed, ...(m.feed || {}) },
    motors: Object.fromEntries(Object.entries(d.motors).map(([k, v]) => [k, { ...v, ...((m.motors || {})[k] || {}) }])),
    heat: { ...d.heat, ...(m.heat || {}) },
    rotary: { ...d.rotary, ...(m.rotary || {}) },
    spindle: spindleOf(d.spindle, m.spindle),
    connection: { ...d.connection, ...(m.connection || {}) },
    models: { ...(m.models || {}) },
    id: m.id || d.id,
  });
}

/** Broche : valeurs par défaut ; l'ancienne broche parallèle au fil (x, y, w, tail) est oubliée. */
function spindleOf(d, s) {
  if (!s) return { ...d };
  const { x, y, w, tail, ...rest } = s;
  return { ...d, ...rest };
}

/** Calcule la position de la table quand elle est centrée (modifie et retourne la machine). */
export function placeTable(m) {
  const t = m.table;
  if (t.centerW) t.offsetW = round2((m.span - t.width) / 2);
  if (t.centerX) t.offsetX = round2((m.travel.x - t.depth) / 2);
  return m;
}
const round2 = (v) => Math.round(v * 100) / 100;

/** Problèmes bloquants ou avertissements sur un profil. */
export function checkMachine(m) {
  const issues = [];
  const pos = (v) => typeof v === 'number' && v > 0;
  if (!m.name || !m.name.trim()) issues.push({ level: 'error', text: 'Donne un nom à la machine.' });
  if (!pos(m.travel.x) || !pos(m.travel.y)) issues.push({ level: 'error', text: 'Les courses X et Y doivent être positives.' });
  if (!pos(m.span)) issues.push({ level: 'error', text: 'La distance entre les chariots doit être positive.' });
  if (!pos(m.table.width) || !pos(m.table.depth)) issues.push({ level: 'error', text: 'Les dimensions de la table doivent être positives.' });
  if (m.table.offsetW < 0 || m.table.offsetW + m.table.width > m.span) {
    issues.push({ level: 'warn', text: 'La table dépasse entre les tours : vérifie sa largeur et sa position le long du fil.' });
  }
  for (const a of motorAxes(m)) {
    const mo = m.motors[a];
    if (!pos(mo.steps) || !pos(mo.micro) || !(isRotaryAxis(a) ? pos(mo.ratio) : pos(mo.pitch))) {
      issues.push({ level: 'error', text: `Moteur ${a === 'a' ? 'de la broche' : a.toUpperCase()} : pas par tour, micropas et ${isRotaryAxis(a) ? 'rapport' : 'mm par tour'} doivent être positifs.` });
      break;
    }
  }
  if (!pos(m.feed.rapid)) issues.push({ level: 'error', text: 'La vitesse à vide maxi doit être positive.' });
  const hm = HEAT_MODES.find((x) => x.id === m.heat.mode);
  if (hm && !hm.controllers.includes(m.controller)) issues.push({ level: 'error', text: `Chauffe : « ${hm.label} » n'existe pas avec ce contrôleur.` });
  if (hm && hm.pwm && hm.id !== 'm67' && !pos(m.heat.smax)) issues.push({ level: 'error', text: 'Chauffe : la valeur S maxi doit être positive.' });
  if (m.type === '5axes') {
    const s = m.spindle;
    if (!pos(s.chuck) || !pos(s.capacity) || !(s.jaws >= 0)) issues.push({ level: 'error', text: 'Broche : diamètre du mandrin, capacité et longueur des mors doivent être positifs.' });
    if (s.faceX <= 0 || s.faceX + s.jaws >= m.travel.x) issues.push({ level: 'error', text: 'Broche : la face du mandrin doit être dans la course X du fil.' });
    if (s.axisY <= 0 || s.axisY >= m.travel.y) issues.push({ level: 'error', text: 'Broche : la hauteur de l’axe doit être dans la course Y du fil.' });
    if (s.axisW <= 0 || s.axisW >= m.span) issues.push({ level: 'error', text: 'Broche : l’axe doit être entre les deux chariots.' });
    if (s.axisY - s.chuck / 2 < m.table.top) issues.push({ level: 'warn', text: 'Broche : le mandrin descend sous le dessus de la table. Vérifie la hauteur de l’axe.' });
  }
  const letters = motorAxes(m).map((a) => (axisLetter(m, a) || '').trim().toUpperCase());
  if (letters.some((s) => !/^[A-Z]$/.test(s))) issues.push({ level: 'error', text: 'Chaque axe doit avoir une lettre (A à Z).' });
  else if (new Set(letters).size !== letters.length) issues.push({ level: 'error', text: 'Deux axes ont la même lettre.' });
  return issues;
}

/** Résumé court d'une machine. */
export function machineSummary(m) {
  const t = MACHINE_TYPES.find((x) => x.id === m.type);
  return `${t ? t.label : m.type} · course ${m.travel.x} × ${m.travel.y} mm · fil ${m.span} mm`;
}
