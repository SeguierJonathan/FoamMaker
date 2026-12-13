// Formulaire de la machine, section « Chauffe du fil » : la sortie du contrôleur qui pilote la chauffe.
// `form` : contexte fourni par machineForm.js ({ formEl, editor, set, … }).
import { h, numberInput } from './dom.js';
import { HEAT_MODES, heatGcode } from '../machine/machine.js';

const EXAMPLE_HEAT_PERCENT = 50; // chauffe de l'exemple de G-code affiché

/** Champs de la sortie qui pilote la chauffe du fil ; ils dépendent du contrôleur et de la sortie choisie. */
export function heatFields(form) {
  const { set } = form;
  const draft = form.editor.draft;
  const modes = HEAT_MODES.filter((candidate) => candidate.controllers.includes(draft.controller));
  // Sortie qui n'existe pas sur ce contrôleur (il vient d'être changé) : on prend la première proposée
  if (!modes.some((candidate) => candidate.id === draft.heat.mode)) draft.heat.mode = modes[0].id;
  const mode = HEAT_MODES.find((candidate) => candidate.id === draft.heat.mode);

  const options = modes.map((candidate) => {
    return h('option', { value: candidate.id, selected: candidate.id === mode.id }, candidate.label);
  });
  const select = h('select', {}, ...options);
  select.addEventListener('change', () => set('heat.mode', select.value, true));
  const fields = [h('label', { class: 'field' }, h('span', {}, 'Sortie de chauffe'), select)];

  const row = [];
  if (mode.pwm && mode.id !== 'm67') {
    // M67 règle directement un pourcentage : pas de valeur S à étalonner
    const smax = numberInput({
      value: draft.heat.smax,
      step: 1,
      unit: 'S',
      onInput: (value) => set('heat.smax', value),
    });
    const title = draft.controller === 'grbl'
      ? 'Réglage $30 de GRBL'
      : 'Valeur maxi du speed_map de la broche dans config.yaml';
    row.push(h('label', { class: 'field', title }, h('span', {}, 'Valeur S pour 100 %'), smax.wrap));
  }
  if (mode.output) {
    const output = numberInput({
      value: draft.heat.output,
      step: 1,
      unit: '',
      onInput: (value) => set('heat.output', Math.max(0, Math.round(value))),
    });
    const label = mode.id === 'm67' ? 'Numéro de sortie analogique (E)' : 'Numéro de sortie (P)';
    row.push(h('label', { class: 'field' }, h('span', {}, label), output.wrap));
  }
  if (row.length) fields.push(h('div', { class: 'grid2' }, ...row));

  fields.push(h('p', { class: 'hint small', id: 'heat-info' })); // rempli par updateHeatInfo
  if (!mode.pwm) {
    fields.push(h('p', { class: 'hint small' },
      'Sortie tout ou rien : la chauffe du matériau ne peut pas être réglée par le G-code, règle-la sur l’alimentation du fil.'));
  }
  return fields;
}

/** Exemple des lignes de G-code qui allument et éteignent la chauffe. */
export function updateHeatInfo(form) {
  const info = form.formEl.querySelector('#heat-info');
  if (!info) return;
  const gcode = heatGcode(form.editor.draft, EXAMPLE_HEAT_PERCENT);
  info.textContent = `Exemple pour une chauffe de ${EXAMPLE_HEAT_PERCENT} % : « ${gcode.on} » au départ, « ${gcode.off} » à la fin.`;
}
