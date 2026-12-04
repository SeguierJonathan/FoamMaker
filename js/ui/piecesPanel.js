// Liste des pièces (panneau de gauche), rangées par groupes.
// - clic sur un groupe : sélectionne toutes ses pièces ; double-clic : renommer
// - glisser des pièces sur un groupe (ou sur « Sans groupe ») pour les ranger
// - glisser un groupe sur un autre pour changer l'ordre
import { h, icon, dimsText, promptDialog, choiceDialog, toast, GROUP_SUGGESTIONS } from './dom.js';
import { store } from '../core/store.js';
import { boundsOf } from '../core/operations.js';

const DRAG_PIECES = 'application/x-foammaker-pieces';
const DRAG_GROUP = 'application/x-foammaker-group';

export function createPiecesPanel({ list, count, filter, selectAll, selectNone, newGroupBtn }) {
  let anchor = null;              // sélection par plage (Maj)
  const collapsed = new Set();    // groupes repliés (état d'affichage, hors historique)
  let order = [];                 // ordre affiché des pièces, pour la plage Maj

  function render() {
    const q = filter.value.trim().toLowerCase();
    const match = (p) => !q || p.name.toLowerCase().includes(q) || (p.source || '').toLowerCase().includes(q)
      || ((store.group(p.groupId) || {}).name || '').toLowerCase().includes(q);
    count.textContent = store.pieces.length;
    list.innerHTML = '';
    order = [];
    if (!store.pieces.length && !store.groups.length) {
      list.append(h('li', { class: 'list-empty' }, 'Aucune pièce pour l\'instant.'));
      return;
    }

    for (const g of store.groups) {
      const pieces = store.piecesOfGroup(g.id).filter(match);
      if (q && !pieces.length && !g.name.toLowerCase().includes(q)) continue;
      list.append(groupRow(g, store.piecesOfGroup(g.id)));
      if (!collapsed.has(g.id)) for (const p of pieces) list.append(pieceRow(p, true));
    }

    const loose = store.pieces.filter((p) => p.groupId === null && match(p));
    if (store.groups.length && (loose.length || !q)) list.append(looseHeader(loose.length));
    for (const p of loose) list.append(pieceRow(p, store.groups.length > 0));
    if (q && !list.childElementCount) list.append(h('li', { class: 'list-empty' }, 'Aucun résultat.'));
  }

  // ---------------------------------------------------------------- en-tête de groupe
  function groupRow(g, pieces) {
    const ids = pieces.map((p) => p.id);
    const allSel = ids.length > 0 && ids.every((id) => store.selection.has(id));
    const someSel = ids.some((id) => store.selection.has(id));
    const visible = pieces.some((p) => p.visible);

    const chevron = h('button', { class: 'icon-btn tiny chevron' + (collapsed.has(g.id) ? '' : ' open'), title: collapsed.has(g.id) ? 'Déplier' : 'Replier' }, icon('chevron'));
    chevron.addEventListener('click', (e) => { e.stopPropagation(); collapsed.has(g.id) ? collapsed.delete(g.id) : collapsed.add(g.id); render(); });

    const eye = h('button', { class: 'icon-btn', title: visible ? 'Masquer le groupe' : 'Afficher le groupe', disabled: !ids.length }, icon(visible ? 'eye' : 'eyeOff'));
    eye.addEventListener('click', (e) => { e.stopPropagation(); store.setVisible(ids, !visible); });

    const del = h('button', { class: 'icon-btn', title: 'Dissoudre le groupe' }, icon('ungroup'));
    del.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!ids.length) return store.deleteGroup(g.id);
      const r = await choiceDialog({
        title: `Dissoudre « ${g.name} »`,
        message: h('span', {}, 'Le groupe contient ', h('b', {}, `${ids.length} pièce(s)`), '. Que faire de ces pièces ?'),
        buttons: [
          { label: 'Annuler', value: null, kind: 'ghost' },
          { label: 'Supprimer aussi les pièces', value: 'all', kind: 'danger' },
          { label: 'Garder les pièces', value: 'keep', kind: 'primary' },
        ],
      });
      if (r) store.deleteGroup(g.id, r === 'all');
    });

    const name = h('span', { class: 'g-name', title: g.name }, g.name);
    const li = h('li', { class: 'group-row' + (allSel ? ' sel' : someSel ? ' partial' : '') + (visible || !ids.length ? '' : ' hidden-piece'), draggable: 'true' },
      chevron,
      h('span', { class: 'g-swatch', style: { background: g.color } }),
      name,
      h('span', { class: 'g-count' }, ids.length),
      eye, del,
    );
    li.addEventListener('click', (e) => store.select(ids, e.ctrlKey || e.metaKey ? 'add' : 'replace'));
    li.addEventListener('dblclick', (e) => { e.stopPropagation(); renameGroup(g); });

    // Glisser-déposer : recevoir des pièces, ou réordonner les groupes
    li.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData(DRAG_GROUP, String(g.id));
      e.dataTransfer.effectAllowed = 'move';
    });
    dropTarget(li, (data) => {
      if (data.pieces) store.assignGroup(data.pieces, g.id);
      else if (data.group && data.group !== g.id) store.moveGroup(data.group, store.groups.findIndex((x) => x.id === g.id));
    });
    return li;
  }

  function looseHeader(n) {
    const li = h('li', { class: 'group-row loose' },
      h('span', { class: 'g-swatch empty' }),
      h('span', { class: 'g-name' }, 'Sans groupe'),
      h('span', { class: 'g-count' }, n));
    li.addEventListener('click', (e) => store.select(store.pieces.filter((p) => p.groupId === null).map((p) => p.id), e.ctrlKey || e.metaKey ? 'add' : 'replace'));
    dropTarget(li, (data) => { if (data.pieces) store.assignGroup(data.pieces, null); });
    return li;
  }

  // ---------------------------------------------------------------- ligne de pièce
  function pieceRow(p, indent) {
    order.push(p.id);
    const eye = h('button', { class: 'icon-btn', title: p.visible ? 'Masquer' : 'Afficher' }, icon(p.visible ? 'eye' : 'eyeOff'));
    eye.addEventListener('click', (e) => { e.stopPropagation(); store.setVisible([p.id], !p.visible); });
    const name = h('div', { class: 'p-name', title: p.source ? `${p.name}\nOrigine : ${p.source}` : p.name }, p.name);
    const li = h('li', {
      class: 'piece' + (indent ? ' indent' : '') + (store.selection.has(p.id) ? ' sel' : '') + (p.visible ? '' : ' hidden-piece'),
      draggable: 'true',
    },
      h('span', { class: 'swatch', style: { background: p.color } }),
      h('div', { class: 'p-text' }, name, h('div', { class: 'p-sub' }, dimsText(boundsOf(p.mesh)))),
      eye,
    );
    li.addEventListener('click', (e) => {
      if (e.shiftKey && anchor !== null) {
        const a = order.indexOf(anchor), b = order.indexOf(p.id);
        if (a >= 0 && b >= 0) { store.select(order.slice(Math.min(a, b), Math.max(a, b) + 1), e.ctrlKey ? 'add' : 'replace'); return; }
      }
      anchor = p.id;
      store.select([p.id], e.ctrlKey || e.metaKey ? 'toggle' : 'replace');
    });
    li.addEventListener('dblclick', () => renamePiece(p, name));
    li.addEventListener('dragstart', (e) => {
      // On déplace toute la sélection si la pièce en fait partie
      const ids = store.selection.has(p.id) ? [...store.selection] : [p.id];
      e.dataTransfer.setData(DRAG_PIECES, JSON.stringify(ids));
      e.dataTransfer.effectAllowed = 'move';
      const ghost = h('div', { class: 'drag-ghost' }, ids.length > 1 ? `${ids.length} pièces` : p.name);
      document.body.append(ghost);
      e.dataTransfer.setDragImage(ghost, 10, 10);
      setTimeout(() => ghost.remove(), 0);
    });
    // Déposer sur une pièce = ranger dans le même groupe qu'elle
    dropTarget(li, (data) => {
      if (data.pieces && !data.pieces.includes(p.id)) store.assignGroup(data.pieces, p.groupId);
    });
    return li;
  }

  function dropTarget(el, onDrop) {
    const accepts = (e) => e.dataTransfer.types.includes(DRAG_PIECES) || e.dataTransfer.types.includes(DRAG_GROUP);
    el.addEventListener('dragover', (e) => {
      if (!accepts(e)) return;
      e.preventDefault();
      e.stopPropagation();
      el.classList.add('drop');
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop'));
    el.addEventListener('drop', (e) => {
      if (!accepts(e)) return;
      e.preventDefault();
      e.stopPropagation();
      el.classList.remove('drop');
      const pieces = e.dataTransfer.getData(DRAG_PIECES);
      const group = e.dataTransfer.getData(DRAG_GROUP);
      onDrop({ pieces: pieces ? JSON.parse(pieces) : null, group: group ? Number(group) : null });
    });
  }

  // ---------------------------------------------------------------- renommer
  function renamePiece(p, nameEl) {
    inlineEdit(nameEl, p.name, (v) => store.updatePiece(p.id, { name: v }, 'Renommer'));
  }
  async function renameGroup(g) {
    const v = await promptDialog({ title: 'Renommer le groupe', label: 'Nom', value: g.name, confirmLabel: 'Renommer', suggestions: GROUP_SUGGESTIONS });
    if (v && v !== g.name) store.updateGroup(g.id, { name: v }, 'Renommer le groupe');
  }
  function inlineEdit(el, value, save) {
    const input = h('input', { type: 'text', value });
    el.innerHTML = '';
    el.append(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      const v = input.value.trim();
      if (ok && v && v !== value) save(v);
      else render();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
      e.stopPropagation();
    });
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('mousedown', (e) => e.stopPropagation());
  }

  filter.addEventListener('input', render);
  selectAll.addEventListener('click', () => store.select(store.pieces.filter((p) => p.visible).map((p) => p.id)));
  selectNone.addEventListener('click', () => store.select([]));
  newGroupBtn.prepend(icon('folderPlus'));
  newGroupBtn.addEventListener('click', () => newGroupFromSelection());
  store.addEventListener('change', render);
  store.addEventListener('selection', render);
  render();
}

/** Crée un groupe avec la sélection courante (ou vide). Exporté pour Ctrl+G et le panneau d'outils. */
export async function newGroupFromSelection() {
  const ids = [...store.selection];
  const name = await promptDialog({
    title: 'Nouveau groupe',
    label: ids.length ? `Nom du groupe (${ids.length} pièce${ids.length > 1 ? 's' : ''} sélectionnée${ids.length > 1 ? 's' : ''})` : 'Nom du groupe (vide pour l\'instant)',
    value: '',
    confirmLabel: 'Créer',
    suggestions: GROUP_SUGGESTIONS.filter((s) => !store.groups.some((g) => g.name === s)),
  });
  if (!name) return null;
  const g = store.createGroup(name, ids);
  toast(ids.length ? `Groupe « ${name} » créé avec ${ids.length} pièce(s).` : `Groupe « ${name} » créé. Glisse des pièces dessus pour les y ranger.`);
  return g;
}
