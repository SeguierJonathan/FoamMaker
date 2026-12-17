// Fenêtre « Matériaux », ouverte depuis Découpe : même contenu que la page Matériaux, avec un bouton
// pour donner le matériau choisi à la pièce.
import { h, icon } from './dom.js';
import { createDialogBackdrop } from './dialogBackdrop.js';
import { createMaterialsManager } from './materialsManager.js';

/**
 * currentId : matériau à afficher en premier (celui de la pièce).
 * onUse(id) : si fourni, bouton « Utiliser pour cette pièce ».
 */
export function openMaterialsDialog({ currentId = null, onUse = null } = {}) {
  // Échap : une fenêtre de confirmation ouverte par-dessus (suppression) passe avant.
  const { root, close } = createDialogBackdrop({
    canCloseOnEscape: () => !document.querySelector('.modal.small'),
  });
  const manager = createMaterialsManager({ currentId });
  const useSelected = () => {
    onUse(manager.selectedId);
    close();
  };
  root.append(h('div', { class: 'modal materials-modal' },
    h('div', { class: 'modal-head' },
      h('h2', {}, 'Matériaux'),
      h('button', { class: 'icon-btn', title: 'Fermer (Échap)', onclick: close }, icon('close'))),
    h('div', { class: 'modal-body' },
      h('div', { class: 'modal-side' }, manager.listEl, manager.actionsEl),
      h('div', { class: 'modal-main material-main' }, manager.formEl)),
    h('div', { class: 'modal-foot' },
      h('span', { class: 'hint small grow' }, 'Valeurs enregistrées automatiquement dans ce navigateur. Les matériaux utilisés sont aussi copiés dans le projet.'),
      h('button', { class: 'btn ghost', onclick: close }, 'Fermer'),
      onUse ? h('button', { class: 'btn primary', onclick: useSelected }, 'Utiliser pour cette pièce') : null)));
  document.body.append(root);
  manager.render();
}
