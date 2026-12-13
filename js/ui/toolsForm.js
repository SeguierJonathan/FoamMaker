// Petites briques communes aux formulaires et aux résultats de la page « Outils ».
//
// Les formulaires reçoivent un « contexte » `ctx`, créé par toolsPage.js :
//   ctx.state        état de la page (voir toolsState.js)
//   ctx.save()       enregistre l'état dans le navigateur
//   ctx.changed(rebuild)  une valeur a changé : enregistre puis recalcule (après un court délai) ;
//                    rebuild = true reconstruit aussi le formulaire de gauche
//   ctx.machine()    machine courante (ou null)
//   ctx.material()   matériau choisi dans la page
//   ctx.renderLeft() reconstruit tout de suite le formulaire de gauche
import { h, numberInput, segmented } from './dom.js';
import { materials } from '../cut/materials.js';

/** Champ de formulaire : un libellé au-dessus d'un contrôle, avec une infobulle facultative. */
export function field(label, control, title) {
  return h('label', { class: 'field', title: title || '' }, h('span', {}, label), control);
}

/**
 * Champ numérique lié à `target[key]` : chaque saisie valide met la valeur à jour et relance le calcul.
 * options : { step, min, unit ('mm' par défaut), rebuild (reconstruire le formulaire après la saisie) }.
 */
export function numberField(ctx, target, key, options = {}) {
  const input = numberInput({
    value: target[key] ?? '',
    step: options.step ?? 1,
    min: options.min,
    unit: options.unit ?? 'mm',
    onInput: (value) => {
      target[key] = value;
      ctx.changed(options.rebuild);
    },
  });
  return input.wrap;
}

/** Choix entre quelques options (boutons accolés) sous un libellé. options : [[valeur, libellé], …]. */
export function segmentedField(label, options, value, onChange) {
  return h('div', { class: 'field' }, h('span', {}, label), segmented(options, value, onChange));
}

/** Liste déroulante du matériau de la page. Changer de matériau oublie la chauffe saisie pour l'essai. */
export function materialSelect(ctx) {
  const currentId = ctx.material().id;
  const select = h('select', {}, ...materials.list.map((material) => (
    h('option', { value: material.id, selected: material.id === currentId }, material.name)
  )));
  select.addEventListener('change', () => {
    ctx.state.materialId = select.value;
    ctx.state.test.heat = null;
    ctx.changed(true);
  });
  return field('Matériau', select);
}

/** Petit paragraphe d'explication. */
export function smallHint(text) {
  return h('p', { class: 'hint small' }, text);
}

/** Un chiffre clé d'un résultat : libellé et valeur. */
export function fact(label, value) {
  return h('div', { class: 'fact' }, h('span', {}, label), h('b', {}, value));
}

/** Ligne de vérification avec sa pastille de couleur. level : 'ok', 'warn', 'error'… */
export function checkLine(level, text) {
  return h('div', { class: 'check-line ' + level }, h('span', { class: 'status-dot ' + level }), text);
}
