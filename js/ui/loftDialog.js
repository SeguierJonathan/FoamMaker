// Fenêtre « Profils → 3D » : crée un volume à partir d'un ou deux profils (DXF / DWG, ou .dat / .cor).
//
// Notations : A = profil d'emplanture, B = profil de saumon (l'autre bout de la pièce). Les profils sont
// dessinés dans le plan (x, y) : x le long de la corde, y en épaisseur. Longueurs en mm.
import { h, icon, toast, busy, fmt, numberInput, segmented } from './dom.js';
import { round } from '../core/format.js';
import { readDrawing } from '../io/cad2d.js';
import { readAirfoil, AIRFOIL_EXT } from '../io/airfoil.js';
import { prepareProfiles, loftProfiles } from '../geometry/loft.js';
import { transformMesh } from '../geometry/mesh.js';
import { transformSync } from '../geometry/sync.js';
import { store, makePiece } from '../core/store.js';
import { cssVar } from './theme.js';
import { createSyncEditor } from './syncEditor.js';
import { syncLoops, nearestOnLoop, loopFraction, loopAtFraction } from '../geometry/sync.js';

const COLORS = { A: '#ff7a1a', B: '#7aa2f7' };
const STORAGE_KEY = 'fm.loft';
const MIN_POINTS = 16;           // points par profil : bornes de la saisie
const MAX_POINTS = 2000;
const THUMB_PADDING = 10;        // px : marge autour du profil dans une vignette
const DISABLED_SLOT_OPACITY = 0.45;

/** Matrice (4x4, par colonnes) qui couche le profil dans le plan XZ : (x, y, z) -> (x, z, y). */
const PROFILE_TO_WORLD = [1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1];

/** Explication affichée sous le choix du bord de référence, selon ce choix. */
const ALIGN_HINTS = {
  le: 'Flèche et dièdre mesurés au bord d\'attaque : flèche 0 = bords d\'attaque alignés (bord de fuite en flèche si les cordes diffèrent).',
  te: 'Flèche et dièdre mesurés au bord de fuite : flèche 0 = bords de fuite alignés (bord d\'attaque en flèche si les cordes diffèrent).',
  none: 'Les profils gardent la position de leur fichier ; flèche et dièdre s\'y ajoutent.',
};

/** Réglages de la fenêtre, mémorisés d'une ouverture à l'autre (et d'une session à l'autre). */
const savedOptions = loadOptions();

/** Réglages gardés sur la pièce (piece.loft.options) pour la modifier ensuite. */
const LOFT_OPTION_KEYS = ['length', 'sweep', 'dihedral', 'twist', 'points', 'align', 'extrude'];
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function loadOptions() {
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
  delete saved.scaleB; // ancienne échelle en % : remplacée par la corde de chaque profil
  // ancienne case « aligner les bords d'attaque »
  if (!saved.align && 'alignLE' in saved) saved.align = saved.alignLE ? 'le' : 'none';
  delete saved.alignLE;
  const defaults = {
    length: 500, sweep: 0, dihedral: 0, twist: 0, points: 200, align: 'le', extrude: false, chord: 200,
  };
  return Object.assign(defaults, saved);
}

export const PROFILE_EXT = ['dxf', 'dwg', ...AIRFOIL_EXT];

/** Lit un fichier de profil (DXF, DWG, .dat, .cor). Retourne un dessin { loops, openChains, ... }. */
export async function readProfileFile(file) {
  const ext = file.name.toLowerCase().split('.').pop();
  if (AIRFOIL_EXT.includes(ext)) return readAirfoil(await file.text(), file.name);
  return readDrawing(await file.arrayBuffer(), file.name);
}

/** Étendue d'un contour le long d'un axe ('x' ou 'y') : { min, max }. */
function extentAlong(pts, axis) {
  let min = Infinity;
  let max = -Infinity;
  for (const p of pts) {
    min = Math.min(min, p[axis]);
    max = Math.max(max, p[axis]);
  }
  return { min, max };
}

/** Corde naturelle d'un contour (écart en x entre bord d'attaque et bord de fuite). */
function naturalChord(pts) {
  const { min, max } = extentAlong(pts, 'x');
  return max - min;
}

/** Épaisseur d'un contour (écart en y). */
function profileThickness(pts) {
  const { min, max } = extentAlong(pts, 'y');
  return max - min;
}

/** Dessine un contour fermé dans un canevas, centré et à l'échelle (y vers le haut). */
function drawThumb(canvas, pts) {
  const ctx = canvas.getContext('2d');
  const x = extentAlong(pts, 'x');
  const y = extentAlong(pts, 'y');
  const scale = Math.min(
    (canvas.width - THUMB_PADDING * 2) / (x.max - x.min || 1),
    (canvas.height - THUMB_PADDING * 2) / (y.max - y.min || 1),
  );
  const originX = (canvas.width - (x.max - x.min) * scale) / 2;
  const originY = (canvas.height + (y.max - y.min) * scale) / 2;
  ctx.strokeStyle = cssVar('--text');
  ctx.lineWidth = 2;
  ctx.beginPath();
  pts.forEach((p, i) => {
    const px = originX + (p.x - x.min) * scale;
    const py = originY - (p.y - y.min) * scale;
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  });
  ctx.closePath();
  ctx.stroke();
}

/** Vignette d'un contour : canevas de la taille donnée (px), déjà dessiné. */
function profileThumbnail(pts, width, height) {
  const canvas = h('canvas', { width, height });
  drawThumb(canvas, pts);
  return canvas;
}

/** Profil gardé sur la pièce -> dessin d'un seul contour, comme ceux que rend readProfileFile. */
function drawingOfSaved(saved) {
  return {
    name: saved.name || '',
    airfoil: !!saved.airfoil,
    normalized: !!saved.normalized,
    loops: [{ pts: saved.pts.map(([x, y]) => ({ x, y })) }],
    openChains: [],
  };
}

/**
 * Ouvre la fenêtre de création d'un volume depuis des profils.
 * @param {object} [initial]  profil A déjà lu : { drawing (résultat de readProfileFile), fileName (nom du
 *                            fichier source, facultatif) }
 * @param {object} [edit]     pièce créée par cette fenêtre (piece.loft) : la fenêtre s'ouvre avec ses
 *                            profils et ses réglages, et « Mettre à jour » remplace son volume.
 */
export function openLoftDialog(initial, edit = null) {
  const loft = edit && edit.loft;
  // En modification, les réglages sont ceux de la pièce (ils ne changent pas ceux proposés par défaut)
  const options = loft ? { ...savedOptions, ...loft.options } : savedOptions;
  // Un emplacement par profil. B utilise par défaut le fichier de A (sameFile) : un DXF avec deux contours.
  const slots = {
    A: { file: null, drawing: null, loop: 0, chord: null },
    B: { file: null, drawing: null, loop: 0, chord: null, sameFile: true },
  };
  if (initial) {
    slots.A.file = initial.fileName;
    slots.A.drawing = initial.drawing;
    const loopCount = initial.drawing.loops.length;
    slots.B.loop = loopCount > 1 ? 1 : 0;
    options.extrude = loopCount < 2;
  }
  if (loft) {
    for (const side of ['A', 'B']) {
      const saved = loft[side];
      Object.assign(slots[side], { file: saved.file || null, drawing: drawingOfSaved(saved), loop: 0, chord: saved.chord });
    }
    slots.B.sameFile = false;
  }

  const root = document.getElementById('modal-root');
  // Points de synchronisation : { ta, tb } = position relative (longueur parcourue) sur chaque profil
  let syncPairs = loft ? structuredClone(loft.sync || []) : [];
  let syncError = null;
  // Profils prêts pour le loft (voir prepare), ou null tant qu'il manque un profil
  let prepared = null;

  const editor = createSyncEditor({
    className: 'preview-canvas',
    axes: true,
    colors: COLORS,
    names: { A: 'profil A', B: 'profil B' },
    onAdd: addSyncPair,
    onRemove: (index) => {
      syncPairs.splice(index, 1);
      update();
    },
    onClear: () => {
      syncPairs = [];
      update();
    },
  });
  const canvas = editor.canvas;
  const info = h('div', { class: 'preview-info' });
  const slotEls = { A: h('div'), B: h('div') };

  const close = () => {
    root.innerHTML = '';
    window.removeEventListener('keydown', onKey);
    resizeObserver.disconnect();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  window.addEventListener('keydown', onKey);

  /** Clic sur un point de chaque profil dans l'aperçu (B y est décalé de la flèche et du dièdre). */
  function addSyncPair(pointA, pointB) {
    if (!prepared) return;
    const ua = nearestOnLoop(prepared.base.A, pointA).u;
    const ub = nearestOnLoop(prepared.base.B, { x: pointB.x - options.sweep, y: pointB.y - options.dihedral }).u;
    syncPairs.push({ ta: loopFraction(prepared.base.A, ua), tb: loopFraction(prepared.base.B, ub) });
    update();
  }

  // ------------------------------------------------------------ profils
  /** Dessin (fichier lu) d'un profil ; pour B, celui de A tant qu'aucun fichier propre n'est choisi. */
  function drawingOf(side) {
    return side === 'B' && slots.B.sameFile ? slots.A.drawing : slots[side].drawing;
  }

  /** Contour retenu pour un profil, ou null. En extrusion simple, B est le contour de A. */
  function loopOf(side) {
    const likeA = side === 'B' && options.extrude;
    const drawing = drawingOf(likeA ? 'A' : side);
    if (!drawing) return null;
    const index = likeA ? slots.A.loop : slots[side].loop;
    return drawing.loops[index] || null;
  }

  // Corde de chaque profil (mm) : saisie, sinon celle du dessin (DXF en mm) ou la dernière utilisée
  // (.dat en fraction de corde)
  function defaultChord(side) {
    const loop = loopOf(side);
    const drawing = drawingOf(side);
    if (!loop) return null;
    if (drawing && drawing.normalized) return side === 'B' ? chordOf('A') : options.chord;
    return round(naturalChord(loop.pts), 1);
  }

  function chordOf(side) {
    if (side === 'B' && options.extrude) return chordOf('A');
    return slots[side].chord ?? defaultChord(side);
  }

  /** Lit le fichier `file` et l'affecte au profil `side`. */
  async function loadInto(side, file) {
    const ext = file.name.toLowerCase().split('.').pop();
    if (!PROFILE_EXT.includes(ext)) {
      toast(`Format non pris en charge pour un profil : .${ext} (DXF, DWG, DAT ou COR).`, 'error', 6000);
      return;
    }
    try {
      const drawing = await busy('Lecture de ' + file.name + '…', async () => readProfileFile(file));
      if (!drawing.loops.length) {
        toast('Aucun contour fermé trouvé dans ' + file.name + '.', 'error', 6000);
        return;
      }
      const slot = slots[side];
      slot.file = file.name;
      slot.drawing = drawing;
      slot.loop = 0;
      slot.chord = null;
      if (side === 'B') {
        slots.B.sameFile = false;
        options.extrude = false;
        extrudeCheck.checked = false;
      }
      // B prend le deuxième contour du nouveau fichier de A, s'il y en a un
      if (side === 'A' && slots.B.sameFile) {
        slots.B.loop = drawing.loops.length > 1 ? 1 : 0;
        slots.B.chord = null;
      }
      renderSlots();
      update();
    } catch (e) {
      toast(e.message, 'error', 7000);
    }
  }

  function pickFile(side) {
    const input = h('input', { type: 'file', accept: PROFILE_EXT.map((ext) => '.' + ext).join(',') });
    input.addEventListener('change', () => {
      if (input.files[0]) loadInto(side, input.files[0]);
    });
    input.click();
  }

  /** Liste cliquable des contours d'un dessin (une vignette par contour). */
  function loopList(side, drawing) {
    const list = h('div', { class: 'loop-list' });
    drawing.loops.forEach((loop, i) => {
      const title = loop.autoClosed ? 'Contour refermé automatiquement (écart ' + fmt(loop.gap, 2) + ' mm)' : '';
      const item = h('div', { class: 'loop-item' + (slots[side].loop === i ? ' on' : ''), title },
        profileThumbnail(loop.pts, 140, 88), `#${i + 1}${loop.autoClosed ? ' ⚠' : ''}`);
      item.addEventListener('click', () => {
        slots[side].loop = i;
        slots[side].chord = null;
        renderSlot(side);
        update();
      });
      list.append(item);
    });
    return list;
  }

  /** Champ « corde » d'un profil. */
  function chordField(side) {
    const onInput = (value) => {
      if (!(value > 0)) return;
      slots[side].chord = value;
      // corde proposée pour le prochain .dat
      if (side === 'A' && (drawingOf('A') || {}).normalized) options.chord = value;
      // B suit A tant qu'elle n'est pas saisie
      if (side === 'A' && slots.B.chord == null) renderSlot('B');
      update();
    };
    const chordInput = numberInput({ value: chordOf(side), step: 1, unit: 'mm', min: 1, onInput });
    const label = side === 'B' ? 'Corde au saumon' : 'Corde à l’emplanture';
    return h('label', { class: 'field' }, h('span', {}, label), chordInput.wrap);
  }

  /** Boutons d'un profil : choisir un fichier, et pour B revenir au fichier de A. */
  function slotButtons(side, drawing) {
    const row = h('div', { class: 'btn-row' },
      h('button', { class: 'btn', onclick: () => pickFile(side) },
        icon('upload'), drawing ? 'Autre fichier…' : 'Choisir un fichier'));
    if (side === 'B' && !slots.B.sameFile && slots.A.drawing) {
      const useFileOfA = () => {
        slots.B.sameFile = true;
        slots.B.loop = 0;
        slots.B.chord = null;
        renderSlot('B');
        update();
      };
      row.append(h('button', { class: 'btn ghost', onclick: useFileOfA }, 'Fichier de A'));
    }
    return row;
  }

  /** Glisser-déposer un fichier sur un profil (sans ouvrir une nouvelle fenêtre). */
  function bindSlotDrop(box, side) {
    box.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      box.classList.add('drop-over');
    });
    box.addEventListener('dragleave', () => box.classList.remove('drop-over'));
    box.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      box.classList.remove('drop-over');
      const file = e.dataTransfer.files[0];
      if (file) loadInto(side, file);
    });
  }

  /** Redessine le cadre d'un profil : fichier, choix du contour, corde, boutons. */
  function renderSlot(side) {
    const el = slotEls[side];
    el.innerHTML = '';
    const isB = side === 'B';
    const drawing = drawingOf(side);
    const disabled = isB && options.extrude;
    const fileName = isB && slots.B.sameFile ? (slots.A.file ? 'même fichier' : '') : slots[side].file;
    const box = h('div', { class: 'profile-slot', style: { opacity: disabled ? DISABLED_SLOT_OPACITY : 1 } },
      h('div', { class: 'slot-head' },
        h('span', { class: 'slot-tag', style: { background: COLORS[side] } }, side),
        isB ? 'Profil B (saumon)' : 'Profil A (emplanture)',
        h('span', { class: 'slot-file', title: fileName || '' }, fileName || ''),
      ),
    );
    if (!disabled) {
      if (drawing) {
        // Un fichier de profil d'aile (.dat) n'a qu'un contour : son nom suffit, pas de liste de choix
        if (drawing.loops.length > 1 || !drawing.airfoil) {
          box.append(loopList(side, drawing));
        } else {
          const thumbnail = profileThumbnail(drawing.loops[0].pts, 140, 60);
          box.append(h('div', { class: 'airfoil-name' }, thumbnail, drawing.name));
        }
      }
      if (loopOf(side)) box.append(chordField(side));
      box.append(slotButtons(side, drawing));
      if (!drawing) box.append(h('p', { class: 'hint small' }, 'DXF, DWG, DAT ou COR — ou glisse le fichier ici.'));
      if (drawing && drawing.openChains && drawing.openChains.length) {
        box.append(h('div', { class: 'warn' }, `${drawing.openChains.length} tracé(s) ouvert(s) ignoré(s).`));
      }
      bindSlotDrop(box, side);
    }
    el.append(box);
  }

  function renderSlots() {
    renderSlot('A');
    renderSlot('B');
  }

  // ------------------------------------------------------------ paramètres
  /** Champ numérique lié à un réglage (`key` dans `options`). */
  const optionField = (label, key, unit, step = 1) => {
    const onInput = (value) => {
      options[key] = value;
      update();
    };
    const optionInput = numberInput({ value: options[key], step, unit, onInput });
    return h('label', { class: 'field' }, h('span', {}, label), optionInput.wrap);
  };

  const extrudeCheck = h('input', { type: 'checkbox', checked: options.extrude });
  extrudeCheck.addEventListener('change', () => {
    options.extrude = extrudeCheck.checked;
    renderSlot('B');
    update();
  });

  // Fichier glissé ailleurs dans la fenêtre : profil A s'il est vide, sinon profil B (saumon)
  const onModalDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const file = e.dataTransfer.files[0];
    if (file) loadInto(slots.A.drawing ? 'B' : 'A', file);
  };

  // Bord de référence : la flèche et le dièdre de B se mesurent à partir de ce bord
  const alignHint = h('p', { class: 'hint', style: { margin: 0 } });
  const setAlignHint = () => {
    alignHint.textContent = ALIGN_HINTS[options.align];
  };
  const alignChoices = [['le', 'Bord d\'attaque'], ['te', 'Bord de fuite'], ['none', 'Comme le fichier']];
  const alignSeg = segmented(alignChoices, options.align, (value) => {
    options.align = value;
    setAlignHint();
    update();
  });
  setAlignHint();

  // Points de synchronisation (tronçons de fuselage) : liste et explication sous les réglages
  const syncBox = h('div', { class: 'field' },
    h('span', {}, 'Points de synchronisation'),
    h('p', { class: 'hint', style: { margin: 0 } }, 'Pour deux couples de formes différentes (fuselage) : clique un point d’un profil dans l’aperçu, puis le point de l’autre profil qui doit lui correspondre. Les lignes grises montrent ce qui est coupé ensemble.'),
    editor.el);
  const settings = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
    h('label', { class: 'check' }, extrudeCheck, 'Extrusion simple (profil B = profil A)'),
    h('div', { class: 'field' }, h('span', {}, 'Profils alignés sur le'), alignSeg, alignHint),
    syncBox,
    h('div', { class: 'grid2' },
      optionField('Longueur (envergure)', 'length', 'mm', 10),
      optionField('Points par profil', 'points', 'pts', 10),
      optionField('Flèche (décalage X de B)', 'sweep', 'mm'),
      optionField('Dièdre (décalage Z de B)', 'dihedral', 'mm'),
      optionField('Vrillage de B', 'twist', '°', 0.5),
    ),
  );

  // ------------------------------------------------------------ aperçu et création
  /** Facteur d'échelle qui amène un contour à la corde demandée pour son profil. */
  function chordScale(side, loop) {
    const natural = naturalChord(loop.pts);
    const chord = chordOf(side);
    return natural > 0 && chord > 0 ? chord / natural : 1;
  }

  /**
   * Met les deux profils à l'échelle, les aligne et les échantillonne en correspondance (prepareProfiles),
   * puis applique les points de synchronisation. Rend null s'il manque un profil. `base` garde les profils
   * avant synchronisation : c'est sur eux que les points de synchronisation sont repérés.
   */
  function prepare() {
    const loopA = loopOf('A');
    const loopB = loopOf('B');
    if (!loopA || !loopB) return null;
    const count = Math.max(MIN_POINTS, Math.min(MAX_POINTS, Math.round(options.points)));
    const result = prepareProfiles(loopA.pts, loopB.pts, {
      count,
      align: options.align,
      scaleA: chordScale('A', loopA),
      scaleB: chordScale('B', loopB),
      twistB: options.twist,
    });
    result.base = { A: result.A.pts, B: result.B.pts };
    syncError = null;
    if (syncPairs.length && !options.extrude) {
      const anchors = syncPairs.map((pair) => ({
        a: loopAtFraction(result.base.A, pair.ta).u,
        b: loopAtFraction(result.base.B, pair.tb).u,
      }));
      const synced = syncLoops(result.A.pts, result.B.pts, anchors);
      if (synced.error) {
        syncError = synced.error;
      } else {
        result.A = { ...result.A, pts: synced.A };
        result.B = { ...result.B, pts: synced.B };
      }
    }
    return result;
  }

  /** À appeler après tout changement : mémorise les réglages, recalcule les profils, redessine l'aperçu. */
  function update() {
    if (!loft) localStorage.setItem(STORAGE_KEY, JSON.stringify(options));
    prepared = prepare();
    createBtn.disabled = !prepared || !(options.length > 0) || !!syncError;
    syncBox.style.display = options.extrude ? 'none' : '';
    drawPreview();
  }

  /** B tel qu'il est placé par rapport à A : décalé de la flèche (x) et du dièdre (y). */
  function shiftB(pts) {
    return pts.map((p) => ({ x: p.x + options.sweep, y: p.y + options.dihedral }));
  }

  function drawPreview() {
    if (!prepared) {
      editor.set({ A: null, B: null, links: null, pairs: [] });
      info.textContent = 'Choisis ou glisse un profil : DXF, DWG (contour fermé), DAT ou COR.';
      return;
    }
    // Profils tels qu'ils sont placés (B avec flèche et dièdre) ; lignes du fil d'après la correspondance
    const ptsA = prepared.A.pts;
    const baseA = prepared.base.A;
    const baseB = shiftB(prepared.base.B);
    const pairs = options.extrude ? [] : syncPairs.map((pair) => ({
      a: loopAtFraction(prepared.base.A, pair.ta).p,
      b: shiftB([loopAtFraction(prepared.base.B, pair.tb).p])[0],
    }));
    editor.set({ A: baseA, B: baseB, links: { A: ptsA, B: shiftB(prepared.B.pts) }, pairs });
    info.innerHTML = '';
    info.append(
      h('span', {}, `A : corde ${fmt(prepared.A.chord)} mm, ép. ${fmt(profileThickness(ptsA))} mm`),
      h('span', {}, `B : corde ${fmt(prepared.B.chord)} mm, ép. ${fmt(profileThickness(prepared.B.pts))} mm`),
      h('span', {}, `Longueur ${fmt(options.length)} mm`),
    );
    if (syncError) info.append(h('span', { style: { color: 'var(--danger)' } }, syncError));
  }

  /** Profil retenu, tel qu'il est gardé sur la pièce : contour du fichier (avant mise à l'échelle) et corde. */
  function savedProfile(side) {
    const likeA = side === 'B' && options.extrude;
    const drawing = drawingOf(likeA ? 'A' : side);
    const file = likeA || (side === 'B' && slots.B.sameFile) ? slots.A.file : slots[side].file;
    return {
      file: file || null,
      name: drawing.name || '',
      airfoil: !!drawing.airfoil,
      normalized: !!drawing.normalized,
      pts: loopOf(side).pts.map((p) => [p.x, p.y]),
      chord: chordOf(side),
    };
  }

  /** Ce qu'il faut garder sur la pièce pour rouvrir cette fenêtre avec les mêmes profils et réglages. */
  function loftRecord(matrix) {
    const kept = Object.fromEntries(LOFT_OPTION_KEYS.map((key) => [key, options[key]]));
    return { A: savedProfile('A'), B: savedProfile('B'), options: kept, sync: structuredClone(syncPairs), matrix };
  }

  /**
   * Construit le volume entre les deux profils. En création, l'ajoute au projet comme nouvelle pièce ;
   * en modification, remplace le volume de la pièce (rotations et miroirs faits depuis compris).
   */
  function addLoftPiece() {
    const mesh = loftProfiles(
      prepared.A.pts, prepared.B.pts, options.length, { x: options.sweep, y: options.dihedral },
    );
    // Profil dans le plan XZ (épaisseur vers le haut), envergure le long de +Y
    const matrix = loft && Array.isArray(loft.matrix) ? loft.matrix : IDENTITY;
    const world = transformMesh(transformMesh(mesh, PROFILE_TO_WORLD), matrix);
    const drawingA = slots.A.drawing;
    const baseName = (drawingA && drawingA.airfoil && drawingA.name)
      || (slots.A.file || 'Profil').replace(/\.[^.]+$/, '');
    // points de synchronisation gardés sur la pièce (coordonnées du modèle) : la découpe suit la même
    // correspondance
    const sync = options.extrude ? [] : syncPairs.map((pair) => {
      const a = loopAtFraction(prepared.base.A, pair.ta).p;
      const b = loopAtFraction(prepared.base.B, pair.tb).p;
      return { a: [a.x, 0, a.y], b: [b.x + options.sweep, options.length, b.y + options.dihedral] };
    });
    if (loft) {
      store.updatePiece(edit.id, {
        mesh: world,
        sync: transformSync(sync, matrix),
        loft: loftRecord(matrix),
      }, 'Modifier les profils');
      return;
    }
    const name = options.extrude ? `${baseName} (extrusion)` : `${baseName} (A→B)`;
    store.addPieces([makePiece({ name, mesh: world, source: 'Profils 2D', sync, loft: loftRecord(IDENTITY) })],
      'Volume depuis profils');
  }

  const createBtn = h('button', { class: 'btn primary' }, loft ? 'Mettre à jour le volume' : 'Créer le volume');
  createBtn.addEventListener('click', async () => {
    if (!prepared) return;
    try {
      await busy(loft ? 'Mise à jour du volume…' : 'Création du volume…', async () => addLoftPiece());
      close();
      toast(loft
        ? 'Volume mis à jour avec les nouveaux profils.'
        : 'Volume créé. Tu peux maintenant le couper ou le diviser (outils à droite).');
      document.dispatchEvent(new CustomEvent('fm:fit'));
    } catch (e) {
      console.error(e);
      toast('Création impossible : ' + e.message, 'error', 7000);
    }
  });

  // ------------------------------------------------------------ fenêtre
  const modal = h('div', { class: 'modal-backdrop' },
    h('div', { class: 'modal' },
      h('div', { class: 'modal-head' },
        h('h2', {}, loft ? `Modifier les profils · ${edit.name}` : 'Créer un volume depuis des profils'),
        h('button', { class: 'icon-btn', title: 'Fermer', onclick: close }, icon('close')),
      ),
      h('div', { class: 'modal-body' },
        h('div', { class: 'modal-side' }, slotEls.A, slotEls.B, settings),
        h('div', { class: 'modal-main' },
          h('div', { class: 'preview-legend' },
            h('span', {}, h('i', { style: { background: COLORS.A } }), 'Profil A'),
            h('span', {}, h('i', { style: { background: COLORS.B } }), 'Profil B (avec flèche, dièdre, vrillage)'),
          ),
          canvas, info,
        ),
      ),
      h('div', { class: 'modal-foot' }, h('button', { class: 'btn ghost', onclick: close }, 'Annuler'), createBtn),
    ),
  );
  modal.addEventListener('mousedown', (e) => {
    if (e.target === modal) close();
  });
  modal.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  modal.addEventListener('drop', onModalDrop);
  root.innerHTML = '';
  root.append(modal);
  const resizeObserver = new ResizeObserver(drawPreview);
  resizeObserver.observe(canvas);
  renderSlots();
  update();
}
