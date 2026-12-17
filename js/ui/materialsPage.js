// Page « Matériaux » : la bibliothèque de matériaux en pleine page, avec l'export et l'import.
import { h, icon } from './dom.js';
import { createMaterialsManager } from './materialsManager.js';
import { openExportDialog, pickBackupFile } from './backupDialog.js';

/**
 * @param {object} elements
 * @param {HTMLElement} elements.listEl  liste des matériaux (colonne de gauche)
 * @param {HTMLElement} elements.formEl  formulaire du matériau choisi
 * @returns {{open: () => void}}  open : à appeler quand la page s'affiche
 */
export function createMaterialsPage({ listEl, formEl }) {
  const manager = createMaterialsManager();
  listEl.append(
    manager.listEl,
    manager.actionsEl,
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn', onclick: () => openExportDialog(['materials']) }, icon('download'), 'Exporter'),
      h('button', { class: 'btn', onclick: pickBackupFile }, icon('folder'), 'Importer')),
    h('p', { class: 'hint small' }, 'Enregistrés automatiquement dans ce navigateur. Les matériaux utilisés sont aussi copiés dans le projet.'));
  formEl.append(manager.formEl);
  return { open: () => manager.render() };
}
