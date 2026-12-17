// Question posée quand un fichier ouvert contient un matériau de la bibliothèque avec d'autres réglages :
// en faire une copie, au nom du fichier, ou non.
import { h, choiceDialog } from './dom.js';
import { materials, materialSummary, copyName } from '../cut/materials.js';

/**
 * @param {object[]} conflicts  matériaux du fichier (voir materials.conflicts)
 * @param {string} source       nom du fichier, sans extension
 * @param {string} otherLabel   bouton de l'autre choix (« Garder les miens », « Remplacer les miens »)
 * @returns {Promise<'copy'|'other'|null>}  null : annulé
 */
export function askMaterialCopies(conflicts, source, otherLabel) {
  const rows = conflicts.map((material) => h('div', { class: 'material-conflict' },
    h('b', {}, materials.get(material.id).name),
    h('div', { class: 'hint small' }, 'Le tien : ', materialSummary(materials.get(material.id))),
    h('div', { class: 'hint small' }, 'Fichier : ', materialSummary(material)),
    h('div', { class: 'hint small' }, 'Copie : ', h('b', {}, copyName(material, source)))));
  return choiceDialog({
    title: 'Matériaux différents des tiens',
    message: h('div', { class: 'material-conflicts' },
      h('p', {}, 'Ce fichier contient des matériaux que tu as déjà, avec d’autres réglages. Avec une copie, les tiens ne changent pas.'),
      ...rows),
    buttons: [
      { label: 'Annuler', value: null, kind: 'ghost' },
      { label: otherLabel, value: 'other' },
      { label: 'Créer une copie', value: 'copy', kind: 'primary' },
    ],
  });
}
