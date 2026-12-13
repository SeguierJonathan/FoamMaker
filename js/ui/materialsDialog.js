// Fenêtre « Matériaux » : gérer la bibliothèque (vitesse, saignée, chauffe…).
// Les modifications sont enregistrées au fil de la saisie.
import { h, icon, toast, numberInput, choiceDialog } from './dom.js';
import { createDialogBackdrop } from './dialogBackdrop.js';
import { materials, newMaterial, checkMaterial, materialSummary } from '../cut/materials.js';

/**
 * Ouvre la fenêtre : la liste des matériaux à gauche, le formulaire du matériau choisi à droite.
 * currentId : matériau à afficher en premier (celui de la pièce).
 * onUse(id) : si fourni, bouton « Utiliser pour cette pièce ».
 */
export function openMaterialsDialog({ currentId = null, onUse = null } = {}) {
  let selectedId = materials.get(currentId) ? currentId : materials.default.id;
  const listEl = h('div', { class: 'material-list' });
  const formEl = h('div', { class: 'material-form' });
  // Échap : une fenêtre de confirmation ouverte par-dessus (suppression) passe avant.
  const { root, close } = createDialogBackdrop({
    canCloseOnEscape: () => !document.querySelector('.modal.small'),
  });

  root.append(dialogFrame());
  document.body.append(root);
  render();

  /** Sélectionne un matériau qui vient d'être créé et place le curseur sur son nom, prêt à être tapé. */
  function selectNew(material) {
    selectedId = material.id;
    render();
    const nameInput = formEl.querySelector('input[type=text]');
    if (nameInput) {
      nameInput.focus();
      nameInput.select();
    }
  }

  /** Structure de la fenêtre : titre, liste et formulaire, pied avec les boutons. */
  function dialogFrame() {
    const useButton = onUse
      ? h('button', {
        class: 'btn primary',
        onclick: () => {
          onUse(selectedId);
          close();
        },
      }, 'Utiliser pour cette pièce')
      : null;
    const newButton = h('button', {
      class: 'btn',
      onclick: () => selectNew(materials.add(newMaterial())),
    }, icon('filePlus'), 'Nouveau');
    const duplicateButton = h('button', {
      class: 'btn',
      onclick: () => {
        const copy = materials.duplicate(selectedId);
        if (copy) selectNew(copy);
      },
    }, 'Dupliquer');
    return h('div', { class: 'modal materials-modal' },
      h('div', { class: 'modal-head' },
        h('h2', {}, 'Matériaux'),
        h('button', { class: 'icon-btn', title: 'Fermer (Échap)', onclick: close }, icon('close'))),
      h('div', { class: 'modal-body' },
        h('div', { class: 'modal-side' }, listEl, h('div', { class: 'btn-row' }, newButton, duplicateButton)),
        h('div', { class: 'modal-main material-main' }, formEl)),
      h('div', { class: 'modal-foot' },
        h('span', { class: 'hint small grow' }, 'Valeurs enregistrées automatiquement dans ce navigateur. Les matériaux utilisés sont aussi copiés dans le projet.'),
        h('button', { class: 'btn ghost', onclick: close }, 'Fermer'),
        useButton),
    );
  }

  /** Liste de gauche : une carte par matériau, celui affiché étant marqué. */
  function renderList() {
    listEl.innerHTML = '';
    for (const material of materials.list) {
      const card = h('div', { class: 'machine-card' + (material.id === selectedId ? ' editing' : '') },
        h('div', { class: 'mc-head' },
          h('span', { class: 'swatch', style: { background: material.color } }),
          h('span', { class: 'mc-name' }, material.name),
          material.id === materials.defaultId ? h('span', { class: 'badge' }, 'Par défaut') : null),
        h('div', { class: 'mc-sub' }, materialSummary(material)));
      card.addEventListener('click', () => {
        selectedId = material.id;
        render();
      });
      listEl.append(card);
    }
  }

  /**
   * Formulaire du matériau choisi. On travaille sur une copie : chaque saisie est vérifiée puis
   * enregistrée aussitôt ; une valeur refusée affiche son message et n'est pas enregistrée.
   */
  function renderForm() {
    formEl.innerHTML = '';
    const draft = structuredClone(materials.get(selectedId));
    if (!draft) return;
    const errorEl = h('div', { class: 'error-text' });
    const commit = () => {
      const problem = checkMaterial(draft);
      errorEl.textContent = problem || '';
      if (problem) return;
      materials.save(draft);
      renderList();
    };
    /** Champ numérique lié à draft[key], avec son explication en dessous (et en infobulle). */
    const numberField = (label, key, unit, step, hint, limits = {}) => {
      const input = numberInput({
        value: draft[key],
        step,
        unit,
        ...limits,
        onInput: (value) => {
          draft[key] = value;
          commit();
        },
      });
      return h('label', { class: 'field', title: hint || '' },
        h('span', {}, label),
        input.wrap,
        hint ? h('span', { class: 'hint small' }, hint) : null);
    };
    /** Relie un champ de texte (ou de couleur) à draft[key]. */
    const bindToDraft = (input, key) => {
      input.addEventListener('input', () => {
        draft[key] = input.value;
        commit();
      });
      return input;
    };
    const nameInput = bindToDraft(h('input', { type: 'text', value: draft.name }), 'name');
    const colorInput = bindToDraft(h('input', { type: 'color', value: draft.color }), 'color');
    const notesInput = h('textarea', { rows: 3, placeholder: 'Fil utilisé, réglage d’alimentation, remarques…' });
    notesInput.value = draft.notes || '';
    bindToDraft(notesInput, 'notes');

    const isDefault = draft.id === materials.defaultId;
    formEl.append(
      h('div', { class: 'grid-name' },
        h('label', { class: 'field' }, h('span', {}, 'Nom'), nameInput),
        h('label', { class: 'field' }, h('span', {}, 'Couleur'), colorInput)),
      h('div', { class: 'grid2' },
        numberField('Vitesse de coupe', 'feed', 'mm/min', 10, 'Trop rapide : le fil traîne et se courbe. Trop lent : la saignée s’élargit.'),
        numberField('Saignée (largeur de coupe)', 'kerf', 'mm', 0.1, 'La trajectoire est décalée de la moitié pour garder les cotes de la pièce.', { min: 0 }),
        numberField('Chauffe du fil', 'heat', '%', 1, 'Puissance envoyée au fil (convertie en valeur S dans le G-code).', { min: 0, max: 100 }),
        numberField('Temps de chauffe avant départ', 'preheat', 's', 0.5, 'Pause fil chaud à l’entrée dans la mousse.', { min: 0 })),
      h('section', { class: 'sub-card' },
        h('div', { class: 'sub-title' }, 'Saignée selon la vitesse (4 axes)'),
        h('p', { class: 'hint small' }, 'Sur une aile effilée, le chariot du saumon va moins vite que celui de l’emplanture : le fil y reste plus longtemps et la saignée est plus large. Mesure la saignée à une vitesse plus lente (outil « Essai de vitesse ») : FoamMaker calcule alors la saignée de chaque côté d’après sa vitesse réelle. Laisse 0 pour une saignée constante.'),
        h('div', { class: 'grid2' },
          numberField('Vitesse lente mesurée', 'feedSlow', 'mm/min', 10, null, { min: 0 }),
          numberField('Saignée à cette vitesse', 'kerfSlow', 'mm', 0.1, null, { min: 0 }))),
      h('label', { class: 'field' }, h('span', {}, 'Notes'), notesInput),
      errorEl,
      h('div', { class: 'btn-row' },
        h('button', {
          class: 'btn',
          disabled: isDefault,
          onclick: () => {
            materials.setDefault(draft.id);
            render();
            toast(`« ${draft.name} » est le matériau par défaut.`);
          },
        }, isDefault ? 'Matériau par défaut' : 'Choisir par défaut'),
        h('button', {
          class: 'btn danger',
          disabled: materials.list.length <= 1,
          title: 'Supprimer ce matériau',
          onclick: removeSelected,
        }, icon('trash'), 'Supprimer')),
    );
  }

  /** Supprime le matériau affiché, après confirmation, et revient au matériau par défaut. */
  async function removeSelected() {
    const material = materials.get(selectedId);
    const answer = await choiceDialog({
      title: 'Supprimer le matériau',
      message: h('span', {}, 'Supprimer ', h('b', {}, material.name), ' de la bibliothèque ? Les pièces qui l’utilisent passeront au matériau par défaut.'),
      buttons: [{ label: 'Annuler', value: null, kind: 'ghost' }, { label: 'Supprimer', value: 'yes', kind: 'danger' }],
    });
    if (answer !== 'yes') return;
    materials.remove(material.id);
    selectedId = materials.default.id;
    render();
  }

  function render() {
    renderList();
    renderForm();
  }
}
