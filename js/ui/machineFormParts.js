// Formulaire de la machine, section « Modèle 3D » : chaque partie de la machine (bâti, table, tours…)
// garde sa forme par défaut, est masquée, ou est remplacée par un fichier STL / OBJ importé que l'on
// peut déplacer, tourner, agrandir et colorer.
// `form` : contexte fourni par machineForm.js ({ editor, render, updateHeader, scheduleRebuild, … }).
import { h, icon, toast, busy, numberInput } from './dom.js';
import { machines } from '../machine/machineStore.js';
import { readMeshFile } from '../io/meshImport.js';
import { partLabel } from '../machine/machine.js';

const DEFAULT_PART_COLOR = '#8a929e'; // couleur proposée pour une partie importée sans couleur choisie
const NO_VECTOR = [0, 0, 0];

/**
 * Ligne d'une partie du modèle 3D. `part` : une entrée de PARTS ({ id, label }).
 * L'état de la partie est lu dans `draft.models[part.id]` : absent (forme par défaut),
 * { hidden: true } (masquée) ou { meshId, fileName, offset, rotation, scale, color } (fichier importé).
 */
export function partRow(form, part) {
  const draft = form.editor.draft;
  const ref = draft.models[part.id] || {};
  const row = h('div', { class: 'part-row' });
  const status = ref.meshId ? (ref.fileName || 'fichier importé') : ref.hidden ? 'masquée' : 'par défaut';

  const fileButton = h('button', { class: 'btn small', title: 'Importer un STL ou OBJ' },
    icon('upload'),
    ref.meshId ? 'Remplacer' : 'Importer');
  fileButton.addEventListener('click', () => importPart(form, part.id));

  const resetToDefault = () => {
    delete draft.models[part.id];
    form.render();
    form.scheduleRebuild();
  };
  const resetButton = ref.meshId || ref.hidden
    ? h('button', { class: 'icon-btn', title: 'Revenir à la forme par défaut', onclick: resetToDefault },
      icon('undo'))
    : null;

  const hide = () => {
    draft.models[part.id] = { hidden: true };
    form.render();
    form.scheduleRebuild();
  };
  const hideButton = !ref.meshId && !ref.hidden
    ? h('button', { class: 'icon-btn', title: 'Masquer cette partie', onclick: hide }, icon('eyeOff'))
    : null;

  row.append(h('div', { class: 'part-head' },
    h('div', { class: 'p-text' }, h('div', { class: 'p-name' }, partLabel(form.editor.draft, part)), h('div', { class: 'p-sub' }, status)),
    resetButton,
    hideButton,
    fileButton));

  if (ref.meshId) row.append(partAdjustments(form, ref));
  return row;
}

/** Réglages d'une partie importée : décalage (mm), rotation (degrés), échelle et couleur. */
function partAdjustments(form, ref) {
  const changed = () => {
    form.updateHeader();
    form.scheduleRebuild();
  };
  /** Champ d'une composante (`index` : 0, 1 ou 2) du vecteur `ref[key]`. */
  const vectorField = (label, key, index, step, unit) => {
    const onInput = (value) => {
      ref[key] = (ref[key] || NO_VECTOR).slice(); // copie : le vecteur d'origine n'est pas modifié
      ref[key][index] = value;
      changed();
    };
    const field = numberInput({ value: (ref[key] || NO_VECTOR)[index], step, unit, onInput });
    return h('label', { class: 'field' }, h('span', {}, label), field.wrap);
  };
  const scaleInput = (value) => {
    ref.scale = value;
    changed();
  };
  const scale = numberInput({ value: ref.scale ?? 1, step: 0.1, unit: '×', onInput: scaleInput });
  const color = h('input', { type: 'color', value: ref.color || DEFAULT_PART_COLOR });
  color.addEventListener('input', () => {
    ref.color = color.value;
    form.scheduleRebuild();
  });
  return h('div', { class: 'part-adjust' },
    h('div', { class: 'grid3' },
      vectorField('Décalage X', 'offset', 0, 1, 'mm'),
      vectorField('Le long du fil', 'offset', 1, 1, 'mm'),
      vectorField('Hauteur', 'offset', 2, 1, 'mm')),
    h('div', { class: 'grid3' },
      vectorField('Rotation X', 'rotation', 0, 90, '°'),
      vectorField('Rotation Y', 'rotation', 1, 90, '°'),
      vectorField('Rotation Z', 'rotation', 2, 90, '°')),
    h('div', { class: 'grid3' },
      h('label', { class: 'field' }, h('span', {}, 'Échelle'), scale.wrap),
      h('label', { class: 'field' }, h('span', {}, 'Couleur'), color)),
  );
}

/**
 * Demande un fichier STL ou OBJ et en fait la forme de la partie `partId`.
 * Le brouillon est relu dans `form.editor` après la lecture : il a pu être remplacé entre-temps.
 */
async function importPart(form, partId) {
  const input = h('input', { type: 'file', accept: '.stl,.obj' });
  input.addEventListener('change', async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      const mesh = await busy(`Lecture de ${file.name}…`, async () => {
        return readMeshFile(await file.arrayBuffer(), file.name);
      });
      const meshId = await machines.putMesh(mesh);
      form.editor.draft.models[partId] = {
        meshId,
        fileName: file.name,
        offset: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: 1,
      };
      form.render();
      form.scheduleRebuild();
      toast(`${file.name} importé. Ajuste sa position si besoin, puis enregistre la machine.`);
    } catch (e) {
      toast(e.message, 'error', 7000);
    }
  });
  input.click();
}
