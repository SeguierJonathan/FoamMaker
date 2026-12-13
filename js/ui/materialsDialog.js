// Fenêtre « Matériaux » : gérer la bibliothèque (vitesse, saignée, chauffe…).
// Les modifications sont enregistrées au fil de la saisie.
import { h, icon, toast, numberInput, choiceDialog } from './dom.js';
import { materials, newMaterial, checkMaterial, materialSummary } from '../cut/materials.js';

/**
 * currentId : matériau à afficher en premier (celui de la pièce).
 * onUse(id) : si fourni, bouton « Utiliser pour cette pièce ».
 */
export function openMaterialsDialog({ currentId = null, onUse = null } = {}) {
  let selId = materials.get(currentId) ? currentId : materials.default.id;
  const root = h('div', { class: 'modal-backdrop' });
  const listEl = h('div', { class: 'material-list' });
  const formEl = h('div', { class: 'material-form' });
  const close = () => { root.remove(); window.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.modal.small')) { e.stopPropagation(); close(); } };
  window.addEventListener('keydown', onKey, true);
  root.addEventListener('mousedown', (e) => { if (e.target === root) close(); });

  const useBtn = onUse ? h('button', { class: 'btn primary', onclick: () => { onUse(selId); close(); } }, 'Utiliser pour cette pièce') : null;
  root.append(h('div', { class: 'modal materials-modal' },
    h('div', { class: 'modal-head' }, h('h2', {}, 'Matériaux'), h('button', { class: 'icon-btn', title: 'Fermer (Échap)', onclick: close }, icon('close'))),
    h('div', { class: 'modal-body' },
      h('div', { class: 'modal-side' }, listEl,
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn', onclick: () => { selId = materials.add(newMaterial()).id; render(); focusName(); } }, icon('filePlus'), 'Nouveau'),
          h('button', { class: 'btn', onclick: () => { const c = materials.duplicate(selId); if (c) { selId = c.id; render(); focusName(); } } }, 'Dupliquer'))),
      h('div', { class: 'modal-main material-main' }, formEl)),
    h('div', { class: 'modal-foot' },
      h('span', { class: 'hint small grow' }, 'Valeurs enregistrées automatiquement dans ce navigateur. Les matériaux utilisés sont aussi copiés dans le projet.'),
      h('button', { class: 'btn ghost', onclick: close }, 'Fermer'), useBtn),
  ));
  document.body.append(root);

  const focusName = () => { const n = formEl.querySelector('input[type=text]'); if (n) { n.focus(); n.select(); } };

  function renderList() {
    listEl.innerHTML = '';
    for (const m of materials.list) {
      const card = h('div', { class: 'machine-card' + (m.id === selId ? ' editing' : '') },
        h('div', { class: 'mc-head' },
          h('span', { class: 'swatch', style: { background: m.color } }),
          h('span', { class: 'mc-name' }, m.name),
          m.id === materials.defaultId ? h('span', { class: 'badge' }, 'Par défaut') : null),
        h('div', { class: 'mc-sub' }, materialSummary(m)));
      card.addEventListener('click', () => { selId = m.id; render(); });
      listEl.append(card);
    }
  }

  function renderForm() {
    formEl.innerHTML = '';
    const m = structuredClone(materials.get(selId));
    if (!m) return;
    const err = h('div', { class: 'error-text' });
    const commit = () => {
      const problem = checkMaterial(m);
      err.textContent = problem || '';
      if (problem) return;
      materials.save(m);
      renderList();
    };
    const num = (label, key, unit, step, hint, extra = {}) => {
      const n = numberInput({ value: m[key], step, unit, ...extra, onInput: (v) => { m[key] = v; commit(); } });
      return h('label', { class: 'field', title: hint || '' }, h('span', {}, label), n.wrap,
        hint ? h('span', { class: 'hint small' }, hint) : null);
    };
    const name = h('input', { type: 'text', value: m.name });
    name.addEventListener('input', () => { m.name = name.value; commit(); });
    const color = h('input', { type: 'color', value: m.color });
    color.addEventListener('input', () => { m.color = color.value; commit(); });
    const notes = h('textarea', { rows: 3, placeholder: 'Fil utilisé, réglage d’alimentation, remarques…' });
    notes.value = m.notes || '';
    notes.addEventListener('input', () => { m.notes = notes.value; commit(); });

    const isDefault = m.id === materials.defaultId;
    formEl.append(
      h('div', { class: 'grid-name' },
        h('label', { class: 'field' }, h('span', {}, 'Nom'), name),
        h('label', { class: 'field' }, h('span', {}, 'Couleur'), color)),
      h('div', { class: 'grid2' },
        num('Vitesse de coupe', 'feed', 'mm/min', 10, 'Trop rapide : le fil traîne et se courbe. Trop lent : la saignée s’élargit.'),
        num('Saignée (largeur de coupe)', 'kerf', 'mm', 0.1, 'La trajectoire est décalée de la moitié pour garder les cotes de la pièce.', { min: 0 }),
        num('Chauffe du fil', 'heat', '%', 1, 'Puissance envoyée au fil (convertie en valeur S dans le G-code).', { min: 0, max: 100 }),
        num('Temps de chauffe avant départ', 'preheat', 's', 0.5, 'Pause fil chaud à l’entrée dans la mousse.', { min: 0 })),
      h('section', { class: 'sub-card' },
        h('div', { class: 'sub-title' }, 'Saignée selon la vitesse (4 axes)'),
        h('p', { class: 'hint small' }, 'Sur une aile effilée, le chariot du saumon va moins vite que celui de l’emplanture : le fil y reste plus longtemps et la saignée est plus large. Mesure la saignée à une vitesse plus lente (outil « Essai de vitesse ») : FoamMaker calcule alors la saignée de chaque côté d’après sa vitesse réelle. Laisse 0 pour une saignée constante.'),
        h('div', { class: 'grid2' },
          num('Vitesse lente mesurée', 'feedSlow', 'mm/min', 10, null, { min: 0 }),
          num('Saignée à cette vitesse', 'kerfSlow', 'mm', 0.1, null, { min: 0 }))),
      h('label', { class: 'field' }, h('span', {}, 'Notes'), notes),
      err,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', disabled: isDefault, onclick: () => { materials.setDefault(m.id); render(); toast(`« ${m.name} » est le matériau par défaut.`); } }, isDefault ? 'Matériau par défaut' : 'Choisir par défaut'),
        h('button', { class: 'btn danger', disabled: materials.list.length <= 1, title: 'Supprimer ce matériau', onclick: removeCurrent }, icon('trash'), 'Supprimer')),
    );
  }

  async function removeCurrent() {
    const m = materials.get(selId);
    const r = await choiceDialog({
      title: 'Supprimer le matériau',
      message: h('span', {}, 'Supprimer ', h('b', {}, m.name), ' de la bibliothèque ? Les pièces qui l’utilisent passeront au matériau par défaut.'),
      buttons: [{ label: 'Annuler', value: null, kind: 'ghost' }, { label: 'Supprimer', value: 'yes', kind: 'danger' }],
    });
    if (r !== 'yes') return;
    materials.remove(m.id);
    selId = materials.default.id;
    render();
  }

  function render() { renderList(); renderForm(); }
  render();
}
