// Fenêtre « Matériaux » : gérer la bibliothèque (vitesse, saignée, chauffe…).
// Les modifications sont enregistrées au fil de la saisie.
import { h, icon, toast, fmt, numberInput, choiceDialog } from './dom.js';
import { createDialogBackdrop } from './dialogBackdrop.js';
import {
  materials, newMaterial, checkMaterial, materialSummary, hasKerfCurve, kerfAt, kerfPoints,
} from '../cut/materials.js';

/** Fractions de la vitesse de coupe pour lesquelles la saignée calculée est affichée. */
const KERF_PREVIEW = [1, 0.75, 0.5, 0.25];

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
      draft.kerf = materials.save(draft).kerf; // recalculée si la saignée dépend de la vitesse
      refreshKerf();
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
    const kerfField = numberField('Saignée (largeur de coupe)', 'kerf', 'mm', 0.1, 'La trajectoire est décalée de la moitié pour garder les cotes de la pièce.', { min: 0 });
    const kerfInput = kerfField.querySelector('input');
    const kerfPreview = h('p', { class: 'hint small' });
    /** Saignée à la vitesse de coupe : saisie, ou calculée dès qu'il y a deux mesures. */
    const refreshKerf = () => {
      const curve = hasKerfCurve(draft);
      kerfInput.disabled = curve;
      kerfInput.title = curve ? 'Calculée d’après les mesures ci-dessous' : '';
      if (curve) kerfInput.value = draft.kerf;
      kerfPreview.textContent = kerfPreviewText(draft);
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
        kerfField,
        numberField('Chauffe du fil', 'heat', '%', 1, 'Puissance envoyée au fil (convertie en valeur S dans le G-code).', { min: 0, max: 100 }),
        numberField('Temps de chauffe avant départ', 'preheat', 's', 0.5, 'Pause fil chaud à l’entrée dans la mousse.', { min: 0 })),
      h('section', { class: 'sub-card' },
        h('div', { class: 'sub-title' }, 'Saignée selon la vitesse (4 axes)'),
        h('p', { class: 'hint small' }, 'Quand l’emplanture et le saumon n’ont pas la même taille, les deux côtés ne vont pas à la même vitesse : le plus lent chauffe plus longtemps et sa saignée est plus large. Indique la saignée mesurée à plusieurs vitesses, avec la même chauffe : à partir de deux mesures, FoamMaker calcule celle de chaque côté d’après sa vitesse réelle. Plus il y a de mesures, plus c’est précis. L’outil « Essai de vitesse » remplit ce tableau.'),
        kerfTable(draft, commit),
        kerfPreview),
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
    refreshKerf();
  }

  /** Tableau des saignées mesurées : une ligne par vitesse, modifiable, et un bouton pour en ajouter. */
  function kerfTable(draft, commit) {
    const measureInput = (point, key, step, unit, label) => {
      const { wrap, input } = numberInput({
        value: point[key] || '',
        step,
        min: 0,
        unit,
      });
      input.setAttribute('aria-label', label);
      input.addEventListener('input', () => {
        point[key] = parseFloat(input.value) || 0; // champ vidé : mesure incomplète, ignorée
        commit();
      });
      return wrap;
    };
    const rows = draft.kerfs.map((point) => h('div', { class: 'mt-row' },
      measureInput(point, 'feed', 10, 'mm/min', 'Vitesse mesurée'),
      measureInput(point, 'kerf', 0.05, 'mm', 'Saignée à cette vitesse'),
      h('button', {
        class: 'icon-btn',
        title: 'Supprimer cette mesure',
        onclick: () => {
          draft.kerfs = draft.kerfs.filter((p) => p !== point);
          commit();
          redrawTable();
        },
      }, icon('trash'))));
    const table = h('div', { class: 'measure-table kerf-table' },
      rows.length ? h('div', { class: 'mt-head' }, h('span', {}, 'Vitesse'), h('span', {}, 'Saignée'), h('span', {}, '')) : null,
      rows,
      h('div', {}, h('button', {
        class: 'btn',
        onclick: () => {
          // La première mesure est celle que l'on connaît déjà : la saignée à la vitesse de coupe
          if (!draft.kerfs.length) draft.kerfs.push({ feed: draft.feed, kerf: draft.kerf });
          draft.kerfs.push({ feed: 0, kerf: 0 });
          commit();
          redrawTable().querySelector('.mt-row:last-of-type input, .mt-row:nth-last-child(2) input').focus();
        },
      }, 'Ajouter une mesure')));
    const redrawTable = () => {
      const next = kerfTable(draft, commit);
      table.replaceWith(next);
      return next;
    };
    return table;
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

/** Saignée calculée à quelques vitesses, ou ce qui manque pour la calculer. */
function kerfPreviewText(material) {
  if (!hasKerfCurve(material)) {
    return material.kerfs.length ? 'Il faut au moins deux mesures complètes : la saignée reste constante pour l’instant.' : '';
  }
  const values = KERF_PREVIEW.map((part) => {
    const feed = Math.round(material.feed * part);
    return `${fmt(kerfAt(material, feed), 2)} mm à ${feed} mm/min`;
  });
  // Plus lent = plus large : l'inverse trahit presque toujours une erreur de mesure
  const points = kerfPoints(material);
  const doubtful = points.some((p, i) => i > 0 && p.kerf < points[i - 1].kerf);
  return `Saignée calculée : ${values.join(' · ')}.`
    + (doubtful ? ' Attention : une mesure plus lente donne une saignée plus fine, vérifie-la.' : '');
}
