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
];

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
    rotary: { diameter: 400, centerX: 450, centerW: 600, axis: 'B' },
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
    rotary: { ...d.rotary, ...(m.rotary || {}) },
    models: { ...(m.models || {}) },
    id: m.id || d.id,
  });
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
  const letters = Object.values(m.axes).map((s) => (s || '').trim().toUpperCase());
  if (letters.some((s) => !/^[A-Z]$/.test(s))) issues.push({ level: 'error', text: 'Chaque axe doit avoir une lettre (A à Z).' });
  else if (new Set(letters).size !== letters.length) issues.push({ level: 'error', text: 'Deux axes ont la même lettre.' });
  return issues;
}

/** Résumé court d'une machine. */
export function machineSummary(m) {
  const t = MACHINE_TYPES.find((x) => x.id === m.type);
  return `${t ? t.label : m.type} · course ${m.travel.x} × ${m.travel.y} mm · fil ${m.span} mm`;
}
