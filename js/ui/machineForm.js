// Formulaire de la page « Machine » : l'en-tête (nom, résumé, problèmes, boutons) puis une carte par
// groupe de réglages. Les sections les plus fournies ont leur module : moteurs (machineFormMotors.js),
// chauffe (machineFormHeat.js), connexion (machineFormConnection.js), modèle 3D (machineFormParts.js).
//
// Le formulaire modifie directement le brouillon `editor.draft` (voir machinePage.js). Un champ est
// désigné par son chemin dans le profil : 'travel.x', 'table.top', 'spindle.axisY'…
import { h, icon, numberInput, segmented } from './dom.js';
import { round } from '../core/format.js';
import {
  placeTable, checkMachine, machineSummary, wireEnds, MACHINE_TYPES, CONTROLLERS, PARTS,
} from '../machine/machine.js';
import { motorsGrid, updateMotorsInfo } from './machineFormMotors.js';
import { heatFields, updateHeatInfo } from './machineFormHeat.js';
import { connectionFields } from './machineFormConnection.js';
import { partRow } from './machineFormParts.js';

/** Libellés courts des types de machine, pour le sélecteur. */
const TYPE_SHORT_LABELS = { '4axes': '4 axes', '2axes': '2 axes', '4axes-rot': 'Plateau', '5axes': '5 axes' };

// Broche rotative : marges (mm) retenues pour annoncer le plus gros bloc qui passe
const SPINDLE_TOP_MARGIN = 10; // entre le bloc qui tourne et le haut de la course Y
const SPINDLE_REAR_MARGIN = 20; // entre le bout du bloc et la fin de la course X

/** Carte du formulaire : un titre et son contenu. */
function section(title, ...body) {
  return h('section', { class: 'card' }, h('h2', {}, title), ...body);
}

/**
 * Prépare le formulaire affiché dans `formEl`.
 * `editor` : état de l'édition { draft, isNew, isDirty() }, partagé avec la page.
 * `onChange` : appelé après chaque modification qui change l'aperçu 3D.
 * `onSave`, `onDuplicate`, `onExport`, `onRemove` : boutons de l'en-tête.
 * Rend { render, updateHeader }.
 */
export function createMachineForm({ formEl, editor, onChange, onSave, onDuplicate, onExport, onRemove }) {
  /** Écrit une valeur dans le brouillon ; `rerender` : le changement modifie la composition du formulaire. */
  function set(path, value, rerender = false) {
    const keys = path.split('.');
    let target = editor.draft;
    for (const key of keys.slice(0, -1)) target = target[key];
    target[keys[keys.length - 1]] = value;
    placeTable(editor.draft);
    updateHeader();
    onChange();
    if (rerender) render();
  }

  const get = (path) => path.split('.').reduce((target, key) => target[key], editor.draft);

  /** Champ numérique lié à un chemin du brouillon. */
  function numberField(label, path, unit = 'mm', step = 1, hint) {
    const field = numberInput({ value: get(path), step, unit, onInput: (value) => set(path, value) });
    return h('label', { class: 'field', title: hint || '' }, h('span', {}, label), field.wrap);
  }

  /** Case à cocher liée à un chemin du brouillon. */
  function checkboxField(label, path, hint) {
    const checkbox = h('input', { type: 'checkbox', checked: !!get(path) });
    checkbox.addEventListener('change', () => set(path, checkbox.checked));
    return h('label', { class: 'check', title: hint || '' }, checkbox, label);
  }

  // Ce que reçoivent les sections écrites dans les autres modules
  const form = { formEl, editor, set, render, updateHeader, scheduleRebuild: onChange };

  /** Reconstruit tout le formulaire depuis le brouillon (vide s'il n'y en a pas). */
  function render() {
    formEl.innerHTML = '';
    const draft = editor.draft;
    if (!draft) return;
    const sections = [
      headerBar(),
      generalSection(draft),
      travelSection(),
      tableSection(draft),
      draft.type === '4axes-rot' ? rotarySection() : null,
      draft.type === '5axes' ? spindleSection(draft) : null,
      axesSection(draft),
      section('Moteurs', motorsGrid(form), h('div', { class: 'hint small', id: 'motors-info' })),
      section('Chauffe du fil', ...heatFields(form)),
      feedSection(draft),
      section('Connexion', ...connectionFields(form)),
      modelSection(draft),
    ];
    formEl.append(...sections.filter(Boolean)); // une section masquée (null) ne doit pas s'afficher
    updateHeader();
  }

  // ---------------------------------------------------------------- en-tête

  /** En-tête : titre, résumé et problèmes (remplis par updateHeader), boutons d'action. */
  function headerBar() {
    const isSaved = !editor.isNew; // copier, exporter et supprimer n'ont de sens que pour une machine enregistrée
    return h('div', { class: 'tool-head machine-head' },
      h('div', { class: 'title', id: 'mh-title' }),
      h('div', { class: 'dims', id: 'mh-sub' }),
      h('div', { class: 'issues', id: 'mh-issues' }),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn primary', id: 'mh-save', onclick: onSave }, icon('save'), 'Enregistrer'),
        isSaved ? h('button', { class: 'btn', title: 'Dupliquer', onclick: onDuplicate }, 'Dupliquer') : null,
        isSaved
          ? h('button', { class: 'btn', title: 'Exporter vers un fichier', onclick: onExport }, icon('download'))
          : null,
        isSaved ? h('button', { class: 'btn danger', title: 'Supprimer', onclick: onRemove }, icon('trash')) : null,
      ),
    );
  }

  /**
   * Met à jour ce qui dépend des valeurs saisies sans reconstruire le formulaire : titre, résumé,
   * textes calculés des sections, problèmes du profil et bouton Enregistrer.
   */
  function updateHeader() {
    const title = formEl.querySelector('#mh-title');
    if (!title) return;
    const draft = editor.draft;
    const mark = editor.isNew ? ' (nouvelle)' : editor.isDirty() ? ' •' : '';
    title.textContent = (draft.name || 'Sans nom') + mark;
    formEl.querySelector('#mh-sub').textContent = machineSummary(draft);
    updateTableInfo(draft);
    updateMotorsInfo(form);
    updateHeatInfo(form);
    const issues = checkMachine(draft);
    const issuesBox = formEl.querySelector('#mh-issues');
    issuesBox.innerHTML = '';
    for (const issue of issues) {
      issuesBox.append(h('div', { class: issue.level === 'error' ? 'error-text' : 'warn' }, issue.text));
    }
    const hasError = issues.some((issue) => issue.level === 'error');
    formEl.querySelector('#mh-save').disabled = hasError || (!editor.isNew && !editor.isDirty());
  }

  // ---------------------------------------------------------------- sections

  function generalSection(draft) {
    const name = h('input', { type: 'text', value: draft.name });
    name.addEventListener('input', () => set('name', name.value));
    const controllerOptions = CONTROLLERS.map((controller) => {
      return h('option', { value: controller.id, selected: controller.id === draft.controller }, controller.label);
    });
    const controller = h('select', {}, ...controllerOptions);
    controller.addEventListener('change', () => set('controller', controller.value, true));
    const typeOptions = MACHINE_TYPES.map((type) => [type.id, TYPE_SHORT_LABELS[type.id] || type.id]);
    const typeHint = MACHINE_TYPES.find((type) => type.id === draft.type).hint;
    return section('Général',
      h('label', { class: 'field' }, h('span', {}, 'Nom'), name),
      h('div', { class: 'field' },
        h('span', {}, 'Type'),
        segmented(typeOptions, draft.type, (type) => {
          set('type', type, true);
        })),
      h('p', { class: 'hint small' }, typeHint),
      h('label', { class: 'field' }, h('span', {}, 'Contrôleur'), controller),
    );
  }

  /** Où est l'origine (la prise d'origine) par rapport à l'opérateur, chariot X / Y à sa gauche. */
  function originField(draft) {
    const choices = [['back', 'Au fond'], ['front', 'Devant moi']];
    const hint = draft.origin === 'front'
      ? `Tu es du côté de l’origine (X = 0), chariot ${draft.axes.x}/${draft.axes.y} à ta gauche${draft.type === '2axes' ? '' : `, ${draft.axes.u}/${draft.axes.v} à ta droite`} : X augmente en s’éloignant de toi. Les vues 3D (Face, Droite…) sont prises de ce côté.`
      : `L’origine (X = 0) est au fond de la machine, à l’opposé de toi, chariot ${draft.axes.x}/${draft.axes.y} à ta gauche : X augmente en venant vers toi.`;
    return h('div', { class: 'field' },
      h('span', {}, 'Origine des chariots (prise d’origine)'),
      segmented(choices, draft.origin === 'front' ? 'front' : 'back', (origin) => set('origin', origin, true)),
      h('p', { class: 'hint small', style: { margin: 0 } }, hint));
  }

  function travelSection() {
    return section('Courses et fil',
      originField(editor.draft),
      h('div', { class: 'grid2' },
        numberField('Course X (horizontale)', 'travel.x', 'mm', 10,
          'Déplacement utile des chariots perpendiculairement au fil'),
        numberField('Course Y (verticale)', 'travel.y', 'mm', 10, 'Déplacement utile en hauteur'),
      ),
      numberField('Distance entre les chariots (longueur du fil)', 'span', 'mm', 10,
        'Distance entre les deux points d\'attache du fil'),
      h('p', { class: 'hint small' },
        'Les bras peuvent être plus écartés que la table : seule la distance entre les points d\'attache du fil compte ici.'),
    );
  }

  function tableSection(draft) {
    return section('Table',
      h('div', { class: 'grid2' },
        numberField('Largeur (le long du fil)', 'table.width', 'mm', 10),
        numberField('Profondeur (le long de X)', 'table.depth', 'mm', 10),
        numberField('Hauteur du dessus', 'table.top', 'mm', 1,
          'Hauteur du dessus de la table par rapport au fil en position Y = 0 (négatif = sous le fil)'),
        numberField('Épaisseur', 'table.thickness', 'mm', 1),
      ),
      tablePlacement(draft, {
        axis: 'W',
        title: 'Position le long du fil',
        offsetPath: 'table.offsetW',
        offsetLabel: `Depuis le chariot ${wireEnds(draft).L.side} (${wireEnds(draft).L.letters})`,
        hint: `Distance entre le point d’attache ${wireEnds(draft).L.side} du fil et le bord ${wireEnds(draft).L.side} de la table`,
      }),
      tablePlacement(draft, {
        axis: 'X',
        title: 'Position le long du rail (X)',
        offsetPath: 'table.offsetX',
        offsetLabel: 'Depuis l’origine X (début du rail)',
        hint: 'Distance entre X = 0 et le bord avant de la table',
      }),
    );
  }

  /**
   * Table centrée (calcul automatique) ou décalée (cote saisie), le long de l'axe `axis` ('W' ou 'X').
   * Centrée : un texte rappelle la position calculée (rempli par updateTableInfo).
   */
  function tablePlacement(draft, { axis, title, offsetPath, offsetLabel, hint }) {
    const centerKey = 'center' + axis;
    const isCentered = draft.table[centerKey];
    return h('div', { class: 'field table-place' },
      h('span', {}, title),
      segmented(
        [['center', 'Centrée'], ['offset', 'Décalée']],
        isCentered ? 'center' : 'offset',
        (choice) => set('table.' + centerKey, choice === 'center', true),
      ),
      isCentered
        ? h('p', { class: 'hint small', id: 'tbl-info-' + axis }, '')
        : numberField(offsetLabel, offsetPath, 'mm', 5, hint),
    );
  }

  /** Position calculée de la table, affichée quand elle est centrée. */
  function updateTableInfo(draft) {
    const table = draft.table;
    const alongWire = formEl.querySelector('#tbl-info-W');
    if (alongWire) {
      const end = wireEnds(draft).L;
      alongWire.textContent = `Centrée entre les chariots : bord ${end.side} à ${round(table.offsetW, 1)} mm du chariot ${end.side} (${end.letters}).`;
    }
    const alongX = formEl.querySelector('#tbl-info-X');
    if (alongX) alongX.textContent = `Centrée sur la course X : bord avant à X = ${round(table.offsetX, 1)} mm.`;
  }

  function rotarySection() {
    return section('Plateau tournant',
      h('div', { class: 'grid2' },
        numberField('Diamètre', 'rotary.diameter', 'mm', 10),
        numberField('Centre X', 'rotary.centerX', 'mm', 5),
        numberField('Centre le long du fil', 'rotary.centerW', 'mm', 5),
      ),
    );
  }

  /** Broche rotative : vireur à mandrin dont l'axe est le long de X, perpendiculaire au fil. */
  function spindleSection(draft) {
    const spindle = draft.spindle;
    // Plus gros bloc qui tourne sans toucher la table (en dessous) ni sortir de la course Y (au-dessus)
    const roomBelow = spindle.axisY - draft.table.top;
    const roomAbove = draft.travel.y - spindle.axisY - SPINDLE_TOP_MARGIN;
    const maxRadius = Math.max(0, Math.min(roomBelow, roomAbove));
    const maxLength = Math.max(0, draft.travel.x - spindle.faceX - spindle.jaws - SPINDLE_REAR_MARGIN);
    return section('Broche rotative (5e axe)',
      h('p', { class: 'hint small' },
        'Le vireur est couché sur la table, mandrin vers l’arrière : il tient le bloc par un bout et le fait tourner autour d’un axe le long de X, perpendiculaire au fil. Le bloc s’étend du mandrin vers l’arrière de la machine.'),
      h('div', { class: 'grid2' },
        numberField('Face du mandrin (X)', 'spindle.faceX', 'mm', 5,
          'Position X de la face avant du mandrin (là où commencent les mors), dans le repère du fil'),
        numberField('Axe : le long du fil', 'spindle.axisW', 'mm', 5,
          `Position de l’axe de rotation depuis l’attache ${wireEnds(draft).L.side} du fil (${wireEnds(draft).L.letters})`),
        numberField('Axe : hauteur Y', 'spindle.axisY', 'mm', 5,
          'Hauteur de l’axe de rotation, dans le repère du fil (Y = 0 : fil en bas)'),
        numberField('Longueur des mors', 'spindle.jaws', 'mm', 1,
          'Longueur du bloc serrée dans les mors : cette partie n’est pas découpée'),
        numberField('Diamètre du mandrin', 'spindle.chuck', 'mm', 5),
        numberField('Capacité de serrage', 'spindle.capacity', 'mm', 5,
          'Plus gros bloc (côté de la section carrée) que le mandrin peut serrer')),
      checkboxField('Sens de rotation inversé', 'spindle.invert',
        'Si la broche tourne dans l’autre sens que la simulation'),
      h('p', { class: 'hint small' },
        `Rayon maxi d’un bloc qui tourne : ${round(maxRadius, 1)} mm (table en dessous, course Y au-dessus). Longueur maxi derrière les mors : ${round(maxLength, 1)} mm.`),
    );
  }

  function axesSection(draft) {
    return section('Axes dans le G-code',
      h('div', { class: 'grid2' }, ...axisLetterFields(draft)),
      h('p', { class: 'hint small' }, draft.controller === 'fluidnc'
        ? 'FluidNC : ce sont les noms d\'axes de ton fichier config.yaml (souvent X Y Z A).'
        : 'GRBL 4 axes / grblHAL : en général X Y Z A.'),
    );
  }

  /** Un champ d'une lettre par axe de la machine. */
  function axisLetterFields(draft) {
    // [chemin dans le profil, libellé]
    const fields = [
      ['axes.x', 'Gauche horizontal (X)'],
      ['axes.y', 'Gauche vertical (Y)'],
      ['axes.u', 'Droit horizontal (U)'],
      ['axes.v', 'Droit vertical (V)'],
    ];
    if (draft.type === '4axes-rot') fields.push(['rotary.axis', 'Plateau tournant']);
    if (draft.type === '5axes') fields.push(['spindle.axis', 'Broche rotative']);
    return fields.map(([path, label]) => {
      const input = h('input', { type: 'text', value: get(path), maxlength: 1, class: 'axis-letter' });
      input.addEventListener('input', () => {
        input.value = input.value.toUpperCase();
        set(path, input.value);
      });
      return h('label', { class: 'field' }, h('span', {}, label), input);
    });
  }

  function feedSection(draft) {
    return section('Déplacements',
      numberField('Vitesse à vide maxi', 'feed.rapid', 'mm/min', 50,
        'Vitesse des déplacements hors de la mousse, et vitesse la plus haute envoyée à la machine'),
      h('p', { class: 'hint small' }, draft.controller === 'grbl'
        ? 'Utilisée pour les déplacements hors de la mousse. Ne dépasse pas les vitesses maxi de ton contrôleur ($110 à $113).'
        : 'Utilisée pour les déplacements hors de la mousse. Ne dépasse pas les max_rate_mm_per_min de ton config.yaml.'),
      h('p', { class: 'hint small' },
        'La vitesse de coupe dépend de la mousse : elle se règle dans les matériaux (page Découpe). Si elle est plus haute que la vitesse maxi, elle sera limitée.'),
    );
  }

  /** Modèle 3D : une ligne par partie présente sur ce type de machine. */
  function modelSection(draft) {
    const parts = PARTS.filter((part) => !part.onlyFor || part.onlyFor === draft.type);
    return section('Modèle 3D',
      ...parts.map((part) => partRow(form, part)),
      h('p', { class: 'hint small' },
        'Chaque partie peut être remplacée par ton propre fichier STL ou OBJ, en mm, dessiné en position d\'origine (X = 0, Y = 0). Les parties mobiles suivent les axes en simulation.'),
    );
  }

  return { render, updateHeader };
}
