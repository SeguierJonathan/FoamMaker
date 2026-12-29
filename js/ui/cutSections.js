// Page « Découpe » : sections du panneau de réglages de la pièce choisie (sauf la trajectoire et les
// points de synchronisation, dans cutPathSections.js).
//
// Chaque fonction construit une section et la rend sous forme d'élément ; cutPage.js les ajoute au
// panneau dans l'ordre. Toutes reçoivent le même contexte `ctx` :
//   piece, machine   la pièce et la machine courantes
//   job              la pièce posée sur la machine (layoutJob) : bloc, placement, vérifications
//   cut              les réglages de coupe de la pièce (job.cut)
//   group            le groupe de la pièce, ou undefined
//   path             la trajectoire calculée (computePath) ; absente pour les premières sections
//   update(mutator, label, key)   modifie les réglages de coupe (voir cutPage.js)
//   renderTools()    reconstruit le panneau
//   onEditBlock, onSimulate       navigation vers Préparation et vers la simulation
import { h, icon, toast, fmt, numberInput, segmented } from './dom.js';
import { round } from '../core/format.js';
import { store } from '../core/store.js';
import { materials, materialSummary } from '../cut/materials.js';
import { openMaterialsDialog } from './materialsDialog.js';
import { cutSettings, defaultCut, rotaryAxisOf, blockMembers } from '../cut/job.js';
import { resolveTubes, SPAR_ACCESS, SPAR_ACCESS_HINT, sparAccessOf, sparTitle, sparText } from '../cut/spars.js';
import { wireEnds, originFront } from '../machine/machine.js';

/** Écart (mm) en dessous duquel le bloc est considéré comme « contre le bord » de la table. */
const PLACE_TOLERANCE = 0.01;
const MIN_SPINDLE_GAP = 2;   // mm de mousse au moins entre les mors et la pièce
const MIN_NECK_RADIUS = 1;   // mm, rayon minimal du tenon
const PASS_ANGLE_STEP = 15;  // degrés, pas des champs d'angle et de torsion
const NEXT_PASS_ANGLE = 90;  // degrés ajoutés à la dernière passe par « + Ajouter une passe »

// ---------------------------------------------------------------- briques communes

/** Arrondi au centième pour l'affichage dans un champ ; une valeur absente vaut 0. */
const roundOrZero = (value) => round(value ?? 0);

/**
 * Champ numérique avec son libellé. `onInput(value, key)` reçoit la valeur saisie et la clé de
 * regroupement de l'historique donnée dans les options.
 */
export function numberField(label, value, onInput, { unit = 'mm', step = 1, key, hint } = {}) {
  const field = numberInput({ value: roundOrZero(value), step, unit, onInput: (v) => onInput(v, key) });
  return h('label', { class: 'field', title: hint || '' }, h('span', {}, label), field.wrap);
}

/** Section du panneau : titre avec icône, puis contenu. */
export function toolSection(title, iconName, ...body) {
  return h('section', { class: 'tool open-static' },
    h('div', { class: 'tool-title' }, icon(iconName), title),
    h('div', { class: 'tool-body' }, ...body));
}

/** Case à cocher ; `onChange(checked)` est appelé à chaque changement. */
export function checkbox(checked, onChange) {
  const input = h('input', { type: 'checkbox', checked: !!checked });
  input.addEventListener('change', () => onChange(input.checked));
  return input;
}

/** Carte affichée à la place des réglages quand il manque la pièce ou la machine. */
export function emptyCard(message) {
  return h('div', { class: 'card' }, h('h2', {}, 'Réglages'), h('p', { class: 'hint' }, message));
}

// ---------------------------------------------------------------- en-tête

/** En-tête : nom de la pièce, dimensions une fois orientée, groupe. */
export function headerSection({ piece, job, group }) {
  const size = job.piece.size;
  return h('div', { class: 'tool-head' },
    h('div', { class: 'title' }, piece.name),
    h('div', { class: 'dims' },
      `Pièce ${fmt(size[0])} × ${fmt(size[1])} × ${fmt(size[2])} mm (X × fil × hauteur)`),
    group ? h('div', { class: 'p-sub' }, `Groupe : ${group.name}`) : null,
  );
}

// ---------------------------------------------------------------- matériau

/** Choix du matériau (mousse) de la pièce et résumé de ses réglages de chauffe. */
export function materialSection({ cut, update }) {
  const material = materials.resolve(cut.materialId);
  const setMaterial = (id) => update((draft) => {
    draft.materialId = id;
  }, 'Matériau');
  const select = h('select', {}, ...materials.list.map((item) => h('option', {
    value: item.id,
    selected: item.id === material.id,
  }, item.name + (item.id === materials.defaultId ? ' (par défaut)' : ''))));
  select.addEventListener('change', () => setMaterial(select.value));
  const manageButton = h('button', {
    class: 'btn',
    title: 'Créer ou modifier les matériaux',
    onclick: () => openMaterialsDialog({ currentId: material.id, onUse: (id) => setMaterial(id) }),
  }, 'Gérer');
  return toolSection('Matériau', 'flame',
    h('div', { class: 'row gap' }, h('div', { class: 'grow' }, select), manageButton),
    h('div', { class: 'mat-summary' },
      h('span', { class: 'swatch', style: { background: material.color } }),
      materialSummary(material),
      material.preheat ? ` · chauffe avant départ ${material.preheat} s` : ''),
  );
}

// ---------------------------------------------------------------- broche rotative

/**
 * Broche rotative (machine 5 axes) : mode broche ou coupe normale, puis, en mode broche, orientation
 * de la pièce, tenon et liste des passes (angle et torsion de chacune).
 */
export function spindleSection(ctx) {
  const { cut, update } = ctx;
  const spindle = cut.spindle;
  const setSpindle = (patch, label = 'Broche rotative', key) => update((draft) => {
    draft.spindle = { ...draft.spindle, ...patch };
  }, label, key);
  const body = [
    segmented([['on', 'Broche rotative'], ['off', 'Normal (table)']], spindle.on ? 'on' : 'off',
      (v) => setSpindle({ on: v === 'on' }, v === 'on' ? 'Broche rotative' : 'Coupe normale')),
  ];
  if (spindle.on) {
    body.push(...spindleSettings(ctx, setSpindle));
  } else {
    body.push(h('p', { class: 'hint small' },
      'Coupe normale : le vireur est démonté, le bloc est posé sur la table.'));
  }
  return toolSection('Broche rotative', 'rotate', ...body);
}

/** Réglages du mode broche (tableau d'éléments à mettre dans la section). */
function spindleSettings({ piece, cut, job }, setSpindle) {
  const spindle = cut.spindle;
  const rotary = job.rotary;
  const passes = spindle.passes || [];
  const setPasses = (list, key) => setSpindle({ passes: list }, 'Passes de la broche', key);
  const setPass = (index, patch, key) => setPasses(
    passes.map((pass, k) => (k === index ? { ...pass, ...patch } : pass)), key);
  const preset = (angles) => setPasses(angles.map((angle) => ({ angle, twist: 0 })));
  const presetButton = (label, title, angles) => h('button', {
    class: 'btn small',
    onclick: () => preset(angles),
    title,
  }, label);
  const nextAngle = passes.length ? (passes[passes.length - 1].angle + NEXT_PASS_ANGLE) % 360 : 0;

  const passRow = (pass, i) => h('div', { class: 'grid2 pass-row' },
    numberField(`Passe ${i + 1} : angle`, pass.angle, (v) => setPass(i, { angle: v }, 'pa' + i),
      { unit: '°', step: PASS_ANGLE_STEP }),
    h('div', { class: 'row gap' },
      h('div', { class: 'grow' },
        numberField('Torsion', pass.twist || 0, (v) => setPass(i, { twist: v }, 'pt' + i), {
          unit: '°',
          step: PASS_ANGLE_STEP,
          hint: 'Rotation de la broche pendant la coupe, du début à la fin de la pièce (0 : coupe droite)',
        })),
      h('button', {
        class: 'icon-btn',
        title: 'Supprimer cette passe',
        disabled: passes.length < 2,
        onclick: () => setPasses(passes.filter((_, k) => k !== i)),
      }, icon('trash'))));

  return [
    h('p', { class: 'hint small' },
      'Le bloc est tenu par un bout dans le mandrin et tourne autour d’un axe le long de X. À chaque passe, la broche se met à un angle et le fil découpe la silhouette de la pièce vue sous cet angle (ex. vue de dessus à 0°, puis de côté à 90°). Une torsion fait tourner la broche pendant la coupe : la pièce sort vrillée.'),
    h('div', { class: 'field' },
      h('span', {}, 'Axe de la pièce le long de la broche'),
      segmented([['x', 'X'], ['y', 'Y'], ['z', 'Z']], rotaryAxisOf(piece, cut),
        (v) => setSpindle({ pieceAxis: v }, 'Orientation'))),
    h('label', { class: 'check' },
      checkbox(spindle.flip, (checked) => setSpindle({ flip: checked }, 'Orientation')),
      'Retourner (l’autre bout dans le mandrin)'),
    h('div', { class: 'grid2' },
      numberField('Espace après les mors', spindle.gap,
        (v) => setSpindle({ gap: Math.max(MIN_SPINDLE_GAP, v) }, 'Broche rotative', 'gap'),
        { hint: 'Mousse entre les mors du mandrin et la pièce' }),
      numberField('Rayon du tenon', spindle.neck,
        (v) => setSpindle({ neck: Math.max(MIN_NECK_RADIUS, v) }, 'Broche rotative', 'neck'),
        { hint: 'Le tenon relie la pièce au mandrin pendant la découpe ; il se coupe à la main à la fin' })),
    h('div', { class: 'field' },
      h('span', {}, 'Passes (angle de la broche)'),
      h('div', { class: 'row gap wrap' },
        presetButton('Dessus + côté', 'Vue de dessus puis vue de côté', [0, 90]),
        presetButton('8 pans', 'Quatre passes : section octogonale', [0, 45, 90, 135]),
        presetButton('12 pans', 'Six passes : section à 12 pans, presque ronde', [0, 30, 60, 90, 120, 150]))),
    ...passes.map(passRow),
    h('button', {
      class: 'btn block',
      onclick: () => setPasses([...passes, { angle: nextAngle, twist: 0 }]),
    }, '+ Ajouter une passe'),
    rotary
      ? h('div', { class: 'block-size' },
        'Bloc : ', h('b', {}, `${fmt(job.block.size[0])} mm`),
        ' de long, section ', h('b', {}, `${fmt(rotary.side)} × ${fmt(rotary.side)} mm`))
      : null,
  ];
}

// ---------------------------------------------------------------- bloc de mousse

/**
 * Bloc de mousse. Sur la table : rappel des dimensions (sens du fil, bloc commun ou par pièce et
 * marges se règlent dans Préparation). En mode broche : marges du barreau.
 */
export function blockSection({ piece, cut, job, update, onEditBlock }) {
  const size = job.block.size;
  const blockSize = h('div', { class: 'block-size' },
    'Bloc : ', h('b', {}, `${fmt(size[1])} × ${fmt(size[0])} × ${fmt(size[2])} mm`),
    h('div', { class: 'hint small' }, 'longueur le long du fil × profondeur × hauteur'));
  if (job.rotary) {
    return toolSection('Bloc de mousse', 'layers',
      h('p', { class: 'hint small' },
        'En mode broche, le bloc est un barreau de section carrée centré sur l’axe, qui part de la face du mandrin : sa longueur comprend la partie serrée dans les mors.'),
      numberField('Marge autour de la pièce', cut.block.margin, (v) => update((draft) => {
        draft.block.margin = v;
      }, 'Bloc', 'm')),
      numberField('Marge en bout', cut.block.marginEnds, (v) => update((draft) => {
        draft.block.marginEnds = v;
      }, 'Bloc', 'me')),
      blockSize,
    );
  }
  const members = blockMembers(piece);
  const axisName = { x: 'X', y: 'Y', z: 'Z' }[cut.wireAxis];
  const others = members.length - 1;
  const plural = others > 1 ? 's' : '';
  let description = 'bloc minimal autour de la pièce';
  if (cut.block.mode === 'manual') description = 'bloc saisi à la main';
  else if (members.length > 1) description = `bloc commun avec ${others} autre${plural} pièce${plural}`;
  return toolSection('Bloc de mousse', 'layers',
    blockSize,
    h('p', { class: 'hint small', style: { margin: 0 } }, `Axe ${axisName} le long du fil · ${description}.`),
    h('button', { class: 'btn block', onclick: () => onEditBlock && onEditBlock(piece.id) },
      'Régler dans Préparation'),
  );
}

// ---------------------------------------------------------------- placement sur la table

/** Placement du bloc sur la table : distances saisies et croix de placement contre les bords. */
export function placementSection({ machine, cut, job, update }) {
  const end = wireEnds(machine).L; // bout W = 0 du fil, d'où se mesure la position du bloc
  return toolSection('Placement sur la table', 'cursor',
    h('div', { class: 'grid2' },
      numberField(`Depuis le chariot ${end.side} (${end.letters})`, job.block.min[1], (v) => update((draft) => {
        draft.place.w = v;
      }, 'Placement', 'pw'), {
        step: 5,
        hint: `Distance entre l'attache ${end.side} du fil et la face ${end.sideF} du bloc`,
      }),
      numberField('Depuis l\'origine X', job.block.min[0], (v) => update((draft) => {
        draft.place.x = v;
      }, 'Placement', 'px'), {
        step: 5,
        hint: 'Distance entre X = 0 et la face avant du bloc',
      })),
    placePad(machine, job, cut.place, update),
  );
}

/**
 * Croix de placement : avant (en haut) / gauche / centre / droite / arrière (en bas)
 * (bloc contre le bord de la table). `place` : { x, w }, null = centré sur cet axe.
 */
function placePad(machine, job, place, update) {
  const table = machine.table;
  const size = job.block.size;
  const edge = {
    front: table.offsetX,
    back: table.offsetX + table.depth - size[0],
    left: table.offsetW,
    right: table.offsetW + table.width - size[1],
  };
  const near = (a, b) => a !== null && Math.abs(a - b) < PLACE_TOLERANCE;
  const button = (label, title, isOn, apply) => h('button', {
    class: 'btn pad-btn' + (isOn ? ' on' : ''),
    title,
    onclick: () => update((draft) => apply(draft.place), 'Placement'),
  }, label);
  return h('div', { class: 'place-pad' },
    h('span'),
    button('Avant', 'Bloc contre le bord avant de la table (côté X = 0)', near(place.x, edge.front), (target) => {
      target.x = roundOrZero(edge.front);
    }),
    h('span'),
    // Origine devant l'opérateur : le bord W = 0 de la table est à sa droite
    ...sideButtons(machine, edge, place, near, button),
    h('span'),
    button('Arrière', 'Bloc contre le bord arrière de la table', near(place.x, edge.back), (target) => {
      target.x = roundOrZero(edge.back);
    }),
    h('span'),
  );
}

/** Boutons Gauche, Centre, Droite de la croix de placement, d'après le côté où l'opérateur voit chaque bord. */
function sideButtons(machine, edge, place, near, button) {
  const ends = wireEnds(machine);
  const sideButton = (w, end) => button(
    end.sideF === 'gauche' ? 'Gauche' : 'Droite',
    `Bloc contre le bord ${end.side} de la table (côté chariot ${end.letters})`,
    near(place.w, w),
    (target) => {
      target.w = roundOrZero(w);
    },
  );
  const center = button('Centre', 'Bloc centré sur la table', place.x === null && place.w === null, (target) => {
    target.x = null;
    target.w = null;
  });
  const low = sideButton(edge.left, ends.L);   // bord W = 0
  const high = sideButton(edge.right, ends.R); // bord W = span
  return originFront(machine) ? [high, center, low] : [low, center, high];
}

// ---------------------------------------------------------------- clés d'aile

/** Ce que fait un tube dans cette pièce, selon sa couverture (resolveTubes). */
const SPAR_COVERAGE_TEXT = {
  full: 'traverse cette pièce',
  partial: 'couvre seulement une partie : trou sur toute la pièce',
  none: 'ne passe pas par cette pièce',
};

/**
 * Clé d'aile : les tubes se définissent dans Préparation ; ici, on choisit la fente d'accès de
 * chaque tube.
 */
export function sparSection({ piece, machine, cut, job, path, update }) {
  const ends = wireEnds(machine);
  const tubes = resolveTubes(job).tubes;
  const sparRow = (spar, i) => {
    const tube = tubes.find((item) => item.id === spar.id) || { coverage: 'none' };
    const access = sparAccessOf((cut.sparAccess || {})[spar.id]);
    const hole = path.holes && path.holes.find((item) => item.index === i);
    const setAccess = (v) => update((draft) => {
      draft.sparAccess = { ...(draft.sparAccess || {}), [spar.id]: v };
    }, 'Fente de la clé d’aile');
    return h('div', { class: 'op-row' },
      h('b', {}, `${sparTitle(spar, i)} · ${sparText(spar)}`),
      h('p', { class: 'hint small' },
        `${spar.through ? 'Tube traversant' : 'Longueur définie'} : ${SPAR_COVERAGE_TEXT[tube.coverage]}.`),
      tube.coverage === 'none' ? null : h('div', { class: 'field' },
        h('span', {}, 'Fente d’accès'),
        segmented(SPAR_ACCESS, access, setAccess)),
      tube.coverage === 'none' ? null : h('p', { class: 'hint small' }, SPAR_ACCESS_HINT[access]),
      hole
        ? h('p', { class: 'hint small' },
          `Axe à ${fmt(hole.A.x)} mm (X) sur la face ${ends.L.sideF} (${ends.L.letters}), ${fmt(hole.B.x)} mm sur la face ${ends.R.sideF} (${ends.R.letters}).`)
        : null);
  };
  const spars = piece.spars || [];
  return toolSection('Clé d’aile (tube de carbone)', 'cursor',
    spars.length
      ? h('p', { class: 'hint small' },
        'Le trou est coupé pendant le tour du profil : à l’aplomb du tube, le fil entre par une fente verticale depuis l’intrados ou l’extrados, fait le tour du trou et ressort par la même fente (on la rebouche à la colle, clé en place). Le fil ne passe jamais au-dessus du bloc : les poids posés dessus ne gênent pas. Position, forme, taille et étendue se règlent dans Préparation.')
      : h('p', { class: 'hint small' },
        'Aucune clé d’aile sur cette pièce. Pour percer un trou pour un tube de carbone, sélectionne la pièce (ou tous les morceaux de l’aile) dans Préparation et utilise l’outil « Clé d’aile ».'),
    ...spars.map(sparRow));
}

// ---------------------------------------------------------------- simulation, vérifications

/** Bouton « Simuler la découpe » (inactif tant qu'il n'y a pas de trajectoire). */
export function simulateCard({ path, onSimulate }) {
  return h('div', { class: 'card' }, h('button', {
    class: 'btn primary block',
    disabled: !path.frames.length,
    onclick: onSimulate,
  }, icon('play'), 'Simuler la découpe'));
}

/**
 * Vérifications : celles du placement puis celles de la trajectoire. Les « ok » du placement sont
 * masqués dès que la trajectoire a ses propres lignes.
 */
export function checksSection({ job, path }) {
  const checks = [
    ...job.checks.filter((check) => check.level !== 'ok' || !path.checks.length),
    ...path.checks,
  ];
  return toolSection('Vérifications', 'cursor', ...checks.map((check) => h('div',
    { class: 'check-line ' + check.level },
    h('span', { class: 'status-dot ' + check.level }),
    check.text)));
}

// ---------------------------------------------------------------- groupe, réglages par défaut

/** Bouton qui recopie les réglages de la pièce sur toutes les pièces de son groupe. */
export function groupApplyCard({ piece, group }) {
  const button = h('button', { class: 'btn block' },
    `Appliquer matériau, orientation, bloc, fentes et trajectoire à tout « ${group.name} »`);
  button.addEventListener('click', () => {
    const source = cutSettings(piece);
    const ids = store.piecesOfGroup(group.id).map((item) => item.id);
    store.setCut(ids, (item) => ({
      ...cutSettings(item),
      materialId: source.materialId,
      wireAxis: source.wireAxis,
      rotation: source.rotation,
      flip: source.flip,
      block: structuredClone(source.block),
      sparAccess: structuredClone(source.sparAccess || {}),
      path: structuredClone(source.path || null),
      // Le placement est propre à chaque pièce : les autres reviennent au centre de la table
      place: item.id === piece.id ? source.place : { x: null, w: null },
    }), 'Réglages du groupe');
    toast(`Réglages appliqués aux ${ids.length} pièces du groupe.`);
  });
  return h('div', { class: 'card' }, button,
    h('p', { class: 'hint small' }, 'Le placement reste centré pour les autres pièces.'));
}

/** Bouton « Revenir aux réglages par défaut » (affiché quand la pièce a des réglages propres). */
export function resetCard({ piece }) {
  return h('div', { class: 'card' }, h('button', {
    class: 'btn ghost block',
    onclick: () => store.updatePiece(piece.id, { cut: defaultCut(piece) }, 'Réglages par défaut'),
  }, 'Revenir aux réglages par défaut'));
}
