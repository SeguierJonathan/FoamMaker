// Colonne de gauche de la page « Simulation & G-code » : résumé de la découpe, fichier G-code
// (téléchargement, copie) et vérifications.
import { h, icon, fmt, toast, segmented } from './dom.js';
import { formatDuration } from '../core/format.js';

const KILOBYTE = 1024;
const SIZE_IN_KB_ABOVE = 10240;      // octets : au-delà, la taille du fichier est affichée en ko
const BLOB_URL_LIFETIME_MS = 2000;   // délai avant de libérer l'adresse du fichier téléchargé

/**
 * Remplit `infoEl` avec les cartes « Découpe », « Fichier G-code » et « Vérifications ».
 * @param {HTMLElement} infoEl
 * @param {object} cut
 * @param {object} cut.path  trajectoire non vide (WirePath, voir js/cut/pathResult.js)
 * @param {object} cut.job  travail mis en place (layoutJob)
 * @param {object} cut.gcode  programme (generateGcode)
 * @param {object} cut.machine  machine courante
 * @param {object} actions
 * @param {() => void} actions.onEdit  bouton « Modifier les réglages »
 * @param {() => void} actions.onDownload  bouton « Télécharger »
 * @param {() => void} actions.onCopy  bouton « Copier »
 * @param {(on: boolean) => void} actions.onSpindle  choix broche rotative / coupe normale (machine 5 axes)
 */
export function renderCutInfo(infoEl, { path, job, gcode, machine }, actions) {
  const jobChecks = job.checks.filter((check) => check.level !== 'ok' || !path.checks.length);
  const checks = [...jobChecks, ...path.checks];
  const hasErrors = checks.some((check) => check.level === 'error');
  infoEl.append(
    cutCard(path, machine, actions),
    gcodeCard(path, gcode, machine, hasErrors, actions),
    h('section', { class: 'card' },
      h('h2', {}, 'Vérifications'),
      ...checks.map((check) => h('div', { class: 'check-line ' + check.level },
        h('span', { class: 'status-dot ' + check.level }),
        check.text))),
  );
}

/** Ligne « libellé : valeur » d'une carte. */
function fact(label, value) {
  return h('div', { class: 'fact' }, h('span', {}, label), h('b', {}, value));
}

/** Carte « Découpe » : matériau, mode, longueur, vitesse, chauffe, durée. */
function cutCard(path, machine, { onEdit, onSpindle }) {
  const material = path.material;
  const hasHoles = path.holes && path.holes.length;
  const preheatText = material.preheat ? ` · ${material.preheat} s avant départ` : '';
  return h('section', { class: 'card' },
    h('h2', {}, 'Découpe'),
    h('div', { class: 'sim-facts' },
      fact('Matériau', material.name),
      fact('Mode', modeLabel(path)),
      hasHoles ? fact('Clé d’aile', path.holes.map((hole) => hole.text || `Ø ${fmt(hole.d)}`).join(' · ')) : null,
      fact('Coupe', `${fmt(path.length)} mm`),
      fact('Vitesse', `${path.feed} mm/min`),
      fact('Saignée', path.kerfRange
        ? `${fmt(path.kerfRange.min, 2)} à ${fmt(path.kerfRange.max, 2)} mm`
        : `${path.kerf} mm`),
      fact('Chauffe', `${material.heat} %${preheatText}`),
      fact('Durée', formatDuration(path.duration))),
    machine.type === '5axes' && onSpindle ? spindleField(path, onSpindle) : null,
    h('button', { class: 'btn ghost block', onclick: onEdit }, 'Modifier les réglages'));
}

/** Nom du mode de coupe, tel qu'affiché. */
function modeLabel(path) {
  if (path.mode === 'rotary') {
    const passCount = path.rotary.passes.length;
    return `Broche rotative (${passCount} passe${passCount > 1 ? 's' : ''})`;
  }
  if (path.mode === 'delta') return 'Delta (vitesses égales)';
  if (path.mode === 'block') return 'Bloc de plusieurs pièces';
  return path.mode === 'profiles' ? 'Profils aux extrémités' : 'Silhouette';
}

/** Choix du mode de coupe d'une machine 5 axes : broche rotative ou bloc posé sur la table. */
function spindleField(path, onSpindle) {
  return h('div',
    {
      class: 'field',
      title: 'Broche : le bloc tourne dans le mandrin. Normal : le bloc est posé sur la table (vireur démonté).',
    },
    h('span', {}, 'Mode de coupe'),
    segmented(
      [['on', 'Broche rotative'], ['off', 'Normal (table)']],
      path.mode === 'rotary' ? 'on' : 'off',
      (value) => onSpindle(value === 'on'),
    ));
}

/** Carte « Fichier G-code » : contrôleur, axes, taille, et les boutons Télécharger / Copier. */
function gcodeCard(path, gcode, machine, hasErrors, { onDownload, onCopy }) {
  const axes = machine.axes;
  const wireAxes = machine.type === '2axes' ? `${axes.x} ${axes.y}` : `${axes.x} ${axes.y} ${axes.u} ${axes.v}`;
  const spindleAxis = path.mode === 'rotary' ? ` ${machine.spindle.axis}` : '';
  const bytes = gcode.stats.bytes;
  return h('section', { class: 'card' },
    h('h2', {}, 'Fichier G-code'),
    h('div', { class: 'sim-facts' },
      fact('Contrôleur', machine.controller === 'grbl' ? 'GRBL' : 'FluidNC'),
      fact('Axes', wireAxes + spindleAxis),
      fact('Lignes', String(gcode.stats.lines)),
      fact('Taille', bytes > SIZE_IN_KB_ABOVE ? `${fmt(bytes / KILOBYTE)} ko` : `${bytes} octets`)),
    hasErrors
      ? h('div', { class: 'check-line error' },
        h('span', { class: 'status-dot error' }),
        'Le programme ne passe pas sur la machine : corrige les erreurs avant de couper.')
      : null,
    h('div', { class: 'row gc-actions' },
      h('button', { class: 'btn primary', onclick: onDownload }, icon('download'), 'Télécharger'),
      h('button', { class: 'btn', onclick: onCopy }, icon('copy'), 'Copier')));
}

/** Fait télécharger `text` par le navigateur, dans un fichier nommé `fileName`. */
export function downloadText(text, fileName) {
  const link = h('a', {
    href: URL.createObjectURL(new Blob([text], { type: 'text/plain' })),
    download: fileName,
  });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), BLOB_URL_LIFETIME_MS);
}

/** Copie le G-code dans le presse-papiers et le dit à l'utilisateur. */
export async function copyGcode(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('G-code copié.');
  } catch {
    toast('Copie impossible : utilise Télécharger.', 'warn');
  }
}
