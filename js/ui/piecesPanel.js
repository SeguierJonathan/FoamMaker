// Liste des pièces (panneau de gauche).
import { h, icon, dimsText } from './dom.js';
import { store } from '../core/store.js';
import { boundsOf } from '../core/operations.js';

export function createPiecesPanel({ list, count, filter, selectAll, selectNone }) {
  let anchor = null; // pour la sélection par plage (Maj)

  function render() {
    const q = filter.value.trim().toLowerCase();
    const pieces = store.pieces.filter((p) => !q || p.name.toLowerCase().includes(q) || (p.group || '').toLowerCase().includes(q));
    count.textContent = store.pieces.length;
    list.innerHTML = '';
    if (!store.pieces.length) { list.append(h('li', { class: 'list-empty' }, 'Aucune pièce pour l\'instant.')); return; }
    if (!pieces.length) { list.append(h('li', { class: 'list-empty' }, 'Aucun résultat.')); return; }

    let group = null;
    for (const p of pieces) {
      if ((p.group || '') !== group) {
        group = p.group || '';
        if (group) list.append(h('li', { class: 'group-label', title: group }, group));
      }
      list.append(row(p, pieces));
    }
  }

  function row(p, visible) {
    const eye = h('button', { class: 'icon-btn', title: p.visible ? 'Masquer' : 'Afficher' }, icon(p.visible ? 'eye' : 'eyeOff'));
    eye.addEventListener('click', (e) => { e.stopPropagation(); store.setVisible([p.id], !p.visible); });
    const name = h('div', { class: 'p-name', title: p.name }, p.name);
    const li = h('li', { class: 'piece' + (store.selection.has(p.id) ? ' sel' : '') + (p.visible ? '' : ' hidden-piece') },
      h('span', { class: 'swatch', style: { background: p.color } }),
      h('div', { class: 'p-text' }, name, h('div', { class: 'p-sub' }, dimsText(boundsOf(p.mesh)))),
      eye,
    );
    li.addEventListener('click', (e) => {
      if (e.shiftKey && anchor !== null) {
        const ids = visible.map((x) => x.id);
        const a = ids.indexOf(anchor), b = ids.indexOf(p.id);
        if (a >= 0 && b >= 0) { store.select(ids.slice(Math.min(a, b), Math.max(a, b) + 1), e.ctrlKey ? 'add' : 'replace'); return; }
      }
      anchor = p.id;
      store.select([p.id], e.ctrlKey || e.metaKey ? 'toggle' : 'replace');
    });
    li.addEventListener('dblclick', () => rename(p, name));
    return li;
  }

  function rename(p, nameEl) {
    const input = h('input', { type: 'text', value: p.name });
    nameEl.innerHTML = '';
    nameEl.append(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      const v = input.value.trim();
      if (save && v && v !== p.name) store.updatePiece(p.id, { name: v }, 'Renommer');
      else render();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
      e.stopPropagation();
    });
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('click', (e) => e.stopPropagation());
  }

  filter.addEventListener('input', render);
  selectAll.addEventListener('click', () => store.select(store.pieces.filter((p) => p.visible).map((p) => p.id)));
  selectNone.addEventListener('click', () => store.select([]));
  store.addEventListener('change', render);
  store.addEventListener('selection', render);
  render();
}
