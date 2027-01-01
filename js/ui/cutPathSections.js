// Page « Découpe » : sections « Trajectoire du fil » (sur la table ou en broche rotative), rotation de
// l'aile à plat et « Points de synchronisation ». Le contexte `ctx` est décrit dans cutSections.js.
import { h, fmt, numberInput, segmented } from './dom.js';
import { round, frNumber, formatDuration } from '../core/format.js';
import { store } from '../core/store.js';
import { pathSettings } from '../cut/path.js';
import { applyPoint, invertRigid } from '../geometry/matrix.js';
import { createSyncEditor } from './syncEditor.js';
import { wireEnds } from '../machine/machine.js';
import { numberField, toolSection, checkbox } from './cutSections.js';
import { entryPicker } from './entryPicker.js';

/** Pièces dont l'éditeur de points de synchronisation est ouvert (retenu tant que l'appli est ouverte). */
const syncOpen = new Set();

/** Couleurs des deux profils dans l'éditeur de synchronisation (A : gauche, B : droit). */
const SYNC_COLORS = { A: '#4a6fc4', B: '#e0782f' };

const MAX_YAW = 89;            // degrés, rotation maximale acceptée dans un sens ou dans l'autre
const YAW_STEP = 0.5;          // degrés, pas du champ de rotation
const MIN_SWEEP_FOR_YAW = 1;   // degrés : en dessous, la rotation n'est pas proposée
const YAW_MATCH = 0.05;        // degrés : écart sous lequel un raccourci est affiché comme actif

/** Nom du mode retenu par le mode automatique. */
const AUTO_MODE_NAME = { profiles: 'profils aux extrémités', silhouette: 'silhouette' };

// ---------------------------------------------------------------- trajectoire

/**
 * Longueur, vitesse, durée et saignée de la coupe ; null s'il n'y a pas de trajectoire.
 * `showOffset` : précise le décalage appliqué (demi-saignée).
 */
function pathStats(path, showOffset) {
  if (!path.frames.length) return null;
  let kerfText = 'Pas de compensation de saignée.';
  if (path.kerfRange) {
    kerfText = `Saignée de ${fmt(path.kerfRange.min, 2)} à ${fmt(path.kerfRange.max, 2)} mm compensée selon la vitesse de chaque côté.`;
  } else if (path.kerf) {
    kerfText = showOffset
      ? `Saignée de ${path.kerf} mm compensée (décalage de ${fmt(path.kerf / 2)} mm).`
      : `Saignée de ${path.kerf} mm compensée.`;
  }
  return h('div', { class: 'path-stats' },
    h('div', {}, 'Coupe ', h('b', {}, `${fmt(path.length)} mm`), ' à ', h('b', {}, `${path.feed} mm/min`)),
    h('div', {}, 'Durée totale ≈ ', h('b', {}, formatDuration(path.duration))),
    h('div', {}, kerfText));
}

/** Trajectoire en mode broche rotative : explication et chiffres de la coupe (rien à régler). */
export function rotaryPathSection({ path }) {
  return toolSection('Trajectoire du fil', 'slice',
    h('p', { class: 'hint small' },
      'Pour chaque passe : la broche se met à l’angle, le fil descend juste après les mors jusqu’au tenon, fait le tour de la silhouette par le dessus puis par le dessous, revient par sa saignée et ressort derrière le bout du bloc. La broche tourne pendant que le fil est derrière le bloc.'),
    pathStats(path, false),
  );
}

/** Explication du mode de trajectoire affiché sous le choix Auto / Profils / Delta / Silhouette. */
function pathModeHint(settings, path) {
  if (settings.mode === 'auto') return `Automatique : ${AUTO_MODE_NAME[path.autoMode]} (${path.reason}).`;
  if (path.mode === 'delta') {
    return 'Pour une aile très effilée ou à forte flèche : le fil reste parallèle au bord d’attaque et les deux chariots vont presque à la même vitesse, la saignée est donc la même des deux côtés. Entre les deux bouts, la surface s’écarte un peu du modèle (voir les vérifications et « Pièce réelle » dans la simulation). Méthode de Christophe Lauverjat.';
  }
  if (path.mode === 'profiles') {
    return 'Chaque bout du fil suit le profil de son côté de la pièce (ailes, empennages).';
  }
  return 'Le fil suit le contour de la pièce vue dans l’axe du fil, identique sur toute la longueur (fuselages…).';
}

/**
 * Trajectoire du fil sur la table : mode (auto, profils, delta, silhouette), côté d'entrée dans le bloc,
 * fente du bloc, rotation de l'aile à plat, distance de départ et chiffres de la coupe.
 */
export function pathSection(ctx) {
  const { cut, path, update, machine } = ctx;
  const settings = pathSettings(cut);
  const setPath = (patch, label = 'Trajectoire', key) => update((draft) => {
    draft.path = { ...pathSettings(draft), ...patch };
  }, label, key);
  // Le mode Delta demande une machine 4 axes ; l'aile est tournée pour mettre le bord d'attaque parallèle au fil
  const modes = [['auto', 'Auto'], ['profiles', 'Profils']];
  if (machine.type !== '2axes' || settings.mode === 'delta') modes.push(['delta', 'Delta']);
  modes.push(['silhouette', 'Silhouette']);
  const setMode = (mode) => update((draft) => {
    draft.path = { ...pathSettings(draft), mode };
    if (mode === 'delta' && !draft.yaw && path.sweep) draft.yaw = fullYaw(path.sweep);
  }, 'Trajectoire');
  // En entrant par l'arrière, le fil finit au bord d'attaque : c'est là que le bloc est fendu
  const fromBack = settings.entry === 'back';
  const splitEdge = fromBack ? 'bord d’attaque' : 'bord de fuite';
  return toolSection('Trajectoire du fil', 'slice',
    segmented(modes, settings.mode, setMode),
    h('p', { class: 'hint small' }, pathModeHint(settings, path)),
    h('div', { class: 'field' },
      h('span', {}, 'Entrée dans le bloc'),
      segmented([['front', 'Par l’avant'], ['back', 'Par l’arrière']], settings.entry,
        (v) => setPath({ entry: v }))),
    h('label', {
      class: 'check',
      title: 'Pour garder les dépouilles (collage) : le bloc est coupé en deux, dessus et dessous',
    },
    checkbox(settings.split,
      (checked) => setPath({ split: checked }, checked ? 'Fendre le bloc' : 'Ne pas fendre le bloc')),
    `Fendre le bloc au ${splitEdge}`),
    settings.split
      ? h('p', { class: 'hint small' },
        `Arrivé au ${splitEdge}, le fil traverse jusqu’à la face ${fromBack ? 'avant' : 'arrière'} du bloc puis revient par sa saignée pour finir le profil : les dépouilles du dessus et du dessous sortent séparées.`)
      : null,
    yawField(ctx),
    numberField('Distance de départ hors du bloc', settings.lead,
      (v) => setPath({ lead: Math.max(0, v) }, 'Trajectoire', 'lead'),
      { hint: 'Le fil chauffe à cette distance du bloc avant d’entrer' }),
    arcField(settings.arc, (v) => setPath({ arc: v }, 'Trajectoire', 'arc')),
    pathStats(path, true),
  );
}

/**
 * Rayon des arcs d'entrée et de sortie tangents au contour (cut/pathLead.js). Pièce seule et bloc.
 */
export function arcField(value, onChange) {
  return numberField('Arc d’entrée tangent (rayon)', value, (v) => onChange(Math.max(0, Math.min(20, v))),
    { hint: 'Le fil rejoint le contour en arc de cercle, sans s’arrêter dessus : pas de creux au point d’entrée. 0 : il arrive droit.' });
}

/** Enregistre le point d'entrée d'une pièce (annulable). */
function setEntry(pieceId, entry, label) {
  store.updatePiece(pieceId, { entry }, label);
}

/** Point d'entrée du fil d'une pièce seule : choix sur son profil, avec les points d'accroche. */
export function entrySection({ piece, path }) {
  if (!path.entry) {
    if (path.mode !== 'delta') return null;
    return toolSection('Point d’entrée du fil', 'target',
      h('p', { class: 'hint small' }, 'Mode Delta : le fil entre toujours par le bord d’attaque.'));
  }
  return toolSection('Point d’entrée du fil', 'target',
    entryPicker({
      info: path.entry,
      entry: piece.entry,
      auto: 'Le point le plus proche du côté d’entrée',
      onSet: (entry, label) => setEntry(piece.id, entry, label),
    }));
}

/** Pièce du bloc dont on règle le point d'entrée (retenue tant que l'appli est ouverte). */
const blockEntryPiece = new Map();

/** Point d'entrée de chaque pièce d'un bloc : choix de la pièce, puis du point sur son profil. */
export function blockEntrySection({ block, path, renderTools }) {
  const entries = path.entries || [];
  if (!entries.length) return null;
  let info = entries.find((e) => e.id === blockEntryPiece.get(block.id)) || entries[0];
  const select = h('select', {}, ...entries.map((e, i) => h('option', { value: e.id, selected: e.id === info.id }, `${i + 1}. ${e.name}`)));
  select.addEventListener('change', () => {
    blockEntryPiece.set(block.id, Number(select.value));
    renderTools();
  });
  const piece = store.get(info.id);
  const applyAll = h('button', {
    class: 'btn ghost small',
    title: 'Le même choix pour toutes les pièces du bloc',
    onclick: () => store.commit('Point d’entrée', () => {
      const ids = new Set(entries.map((e) => e.id));
      const value = piece.entry;
      store.pieces = store.pieces.map((p) => (ids.has(p.id) ? { ...p, entry: Array.isArray(value) ? [...value] : value ?? null } : p));
    }),
  }, 'Appliquer à toutes les pièces du bloc');
  return toolSection('Point d’entrée du fil', 'target',
    h('label', { class: 'field' }, h('span', {}, 'Pièce (dans l’ordre de coupe)'), select),
    entryPicker({
      info,
      entry: piece && piece.entry,
      auto: 'Le point le plus haut de la pièce',
      onSet: (entry, label) => setEntry(info.id, entry, label),
    }),
    entries.length > 1 ? applyAll : null,
    h('p', { class: 'hint small' }, 'Dans un bloc, le fil arrive par le dessus : un point qu’il ne peut pas rejoindre sans traverser la pièce est remplacé par le point le plus haut (voir les vérifications).'));
}

// ---------------------------------------------------------------- rotation de l'aile à plat

/** Rotation (degrés) qui met le bord d'attaque parallèle au fil. */
const fullYaw = (sweep) => Math.max(-MAX_YAW, Math.min(MAX_YAW, round(sweep.le, 1)));

/**
 * Rotation de l'aile à plat (méthode Lauverjat) : utile pour les ailes à forte flèche, machine
 * 4 axes. Rend null quand elle n'a pas lieu d'être (machine 2 axes, aile sans flèche et non tournée).
 */
function yawField({ machine, cut, path, update }) {
  const sweep = path.sweep; // flèches (degrés) : le = bord d'attaque, te = bord de fuite
  if (machine.type === '2axes' || !sweep || (Math.abs(sweep.le) < MIN_SWEEP_FOR_YAW && !cut.yaw)) return null;
  const full = fullYaw(sweep);
  const halfYaw = Math.round(full * 5) / 10;
  const setYaw = (v, key) => update((draft) => {
    draft.yaw = v;
  }, 'Rotation de l’aile', key);
  const field = numberInput({
    value: round(cut.yaw || 0),
    step: YAW_STEP,
    unit: '°',
    onInput: (v) => setYaw(Math.max(-MAX_YAW, Math.min(MAX_YAW, v || 0)), 'yaw'),
  });
  const quickButton = (label, yaw) => h('button', {
    class: 'btn ghost small' + (Math.abs((cut.yaw || 0) - yaw) < YAW_MATCH ? ' on' : ''),
    onclick: () => setYaw(yaw),
  }, label);
  const degrees = (v) => frNumber(Math.abs(v), 1);
  return h('div', { class: 'field yaw-field' },
    h('span', {}, 'Rotation de l’aile à plat (forte flèche)'),
    h('div', { class: 'yaw-row' },
      field.wrap,
      quickButton('Aucune', 0),
      quickButton('Moitié', halfYaw),
      quickButton('BA parallèle au fil', full)),
    h('p', { class: 'hint small' },
      `Flèche du bord d’attaque : ${degrees(sweep.le)}°, du bord de fuite : ${degrees(sweep.te)}°. On tourne l’aile sur la table pour rapprocher le bord d’attaque de la direction du fil : les deux chariots avancent plus ensemble et la coupe est plus régulière. De 0° (aile comme dessinée) à ${degrees(full)}° (bord d’attaque parallèle au fil) : cherche le meilleur compromis.`));
}

// ---------------------------------------------------------------- points de synchronisation

/**
 * Points de synchronisation (4 axes) : tronçons de fuselage, couples de formes différentes.
 * Les points sont enregistrés dans le repère de la pièce ; l'éditeur les montre dans le repère des
 * nervures (profils vus dans l'axe du fil), d'où les changements de repère ci-dessous.
 */
export function syncSection({ piece, machine, path, renderTools }) {
  const sides = wireEnds(machine); // côté où l'opérateur voit chaque profil
  const sync = piece.sync || [];
  const toRibs = path.ends.matrix;          // repère de la pièce -> repère des nervures
  const fromRibs = invertRigid(toRibs);
  const { wA, wB } = path.ends;             // position des deux profils le long du fil
  const save = (list, label) => store.updatePiece(piece.id, { sync: list }, label);
  const isOpen = sync.length > 0 || syncOpen.has(piece.id);
  const body = [h('p', { class: 'hint small' },
    'Pour un tronçon de fuselage ou deux couples de formes différentes (rond d’un côté, carré de l’autre…) : un point de synchronisation fait passer les deux bouts du fil au même moment par deux points choisis, un sur chaque profil. Entre deux points, chaque bout avance en proportion du chemin à parcourir.')];
  if (!isOpen) {
    body.push(h('button', {
      class: 'btn ghost block',
      onclick: () => {
        syncOpen.add(piece.id);
        renderTools();
      },
    }, 'Placer des points de synchronisation'));
    return toolSection('Points de synchronisation', 'cursor', ...body);
  }

  // Chaque point enregistré donne une paire (a sur le profil gauche, b sur le profil droit)
  const pairs = sync.map((point) => {
    let a = applyPoint(toRibs, point.a);
    let b = applyPoint(toRibs, point.b);
    if (a[1] > b[1]) [a, b] = [b, a];
    return { a: { x: a[0], y: a[2] }, b: { x: b[0], y: b[2] } };
  });
  const editor = createSyncEditor({
    colors: SYNC_COLORS,
    names: { A: `profil ${sides.L.side}`, B: `profil ${sides.R.side}` },
    onAdd: (pa, pb) => save([...sync, {
      a: applyPoint(fromRibs, [pa.x, wA, pa.y]),
      b: applyPoint(fromRibs, [pb.x, wB, pb.y]),
    }], 'Point de synchronisation'),
    onRemove: (k) => save(sync.filter((_, i) => i !== k), 'Retirer un point de synchronisation'),
    onClear: () => save([], 'Effacer les points de synchronisation'),
  });
  body.push(
    h('div', { class: 'sync-legend' },
      h('span', {}, h('i', { style: { background: SYNC_COLORS.A } }), `${sides.L.side} (${sides.L.letters})`),
      h('span', {}, h('i', { style: { background: SYNC_COLORS.B } }), `${sides.R.side} (${sides.R.letters})`),
      h('span', {}, h('i', { class: 'thin' }), 'coupés ensemble')),
    editor.el);
  if (sync.length && path.mode === 'silhouette') {
    body.push(h('p', { class: 'hint small warn' },
      'Trajectoire en mode silhouette : les points de synchronisation ne servent qu’en mode « Profils » ou « Auto ».'));
  }
  // Le canevas n'a de taille qu'une fois dans la page : les profils sont donnés à l'image suivante
  requestAnimationFrame(() => editor.set({ A: path.ends.A, B: path.ends.B, links: path.ends, pairs }));
  return toolSection('Points de synchronisation', 'cursor', ...body);
}
