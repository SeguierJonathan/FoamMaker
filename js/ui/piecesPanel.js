// Liste des pièces (panneau de gauche), rangées par groupes.
// - clic sur un groupe : sélectionne toutes ses pièces ; double-clic : renommer
// - glisser des pièces sur un groupe (ou sur « Sans groupe ») pour les ranger
// - glisser un groupe sur un autre pour changer l'ordre
import { h, icon, dimsText, promptDialog, choiceDialog, toast, GROUP_SUGGESTIONS } from './dom.js';
import { store } from '../core/store.js';
import { boundsOf } from '../core/operations.js';

// Types des données transportées par le glisser-déposer
const DRAG_PIECES = 'application/x-foammaker-pieces'; // liste JSON d'identifiants de pièces
const DRAG_GROUP = 'application/x-foammaker-group';   // identifiant d'un groupe

/** Décalage de l'étiquette qui suit le pointeur pendant le glissement (px). */
const DRAG_GHOST_OFFSET = 10;

/** Mode de sélection d'un clic : Ctrl (ou Cmd) modifie la sélection au lieu de la remplacer. */
const clickMode = (event, modeWithCtrl) => (event.ctrlKey || event.metaKey ? modeWithCtrl : 'replace');

/**
 * Branche la liste des pièces sur le projet.
 * @param list        <ul> qui reçoit les lignes (groupes et pièces)
 * @param count       élément qui affiche le nombre de pièces
 * @param filter      champ de recherche (nom de pièce, origine ou nom de groupe)
 * @param selectAll   bouton « tout sélectionner » (pièces visibles)
 * @param selectNone  bouton « ne rien sélectionner »
 * @param newGroupBtn bouton « nouveau groupe »
 */
export function createPiecesPanel({ list, count, filter, selectAll, selectNone, newGroupBtn }) {
  let anchor = null;              // sélection par plage (Maj)
  const collapsed = new Set();    // groupes repliés (état d'affichage, hors historique)
  let order = [];                 // ordre affiché des pièces, pour la plage Maj

  function render() {
    const query = filter.value.trim().toLowerCase();
    const matches = (piece) => !query
      || piece.name.toLowerCase().includes(query)
      || (piece.source || '').toLowerCase().includes(query)
      || ((store.group(piece.groupId) || {}).name || '').toLowerCase().includes(query);
    count.textContent = store.pieces.length;
    list.innerHTML = '';
    order = [];
    if (!store.pieces.length && !store.groups.length) {
      list.append(h('li', { class: 'list-empty' }, 'Aucune pièce pour l\'instant.'));
      return;
    }

    for (const group of store.groups) {
      const shownPieces = store.piecesOfGroup(group.id).filter(matches);
      // Recherche : un groupe reste affiché si son nom ou l'une de ses pièces correspond
      if (query && !shownPieces.length && !group.name.toLowerCase().includes(query)) continue;
      list.append(groupRow(group, store.piecesOfGroup(group.id)));
      if (!collapsed.has(group.id)) {
        for (const piece of shownPieces) list.append(pieceRow(piece, true));
      }
    }

    const loosePieces = store.pieces.filter((piece) => piece.groupId === null && matches(piece));
    if (store.groups.length && (loosePieces.length || !query)) list.append(looseHeader(loosePieces.length));
    for (const piece of loosePieces) list.append(pieceRow(piece, store.groups.length > 0));
    if (query && !list.childElementCount) list.append(h('li', { class: 'list-empty' }, 'Aucun résultat.'));
  }

  // ---------------------------------------------------------------- en-tête de groupe
  /** Ligne d'un groupe : repli, couleur, nom, nombre de pièces, visibilité, dissolution. */
  function groupRow(group, pieces) {
    const ids = pieces.map((piece) => piece.id);
    const allSelected = ids.length > 0 && ids.every((id) => store.selection.has(id));
    const someSelected = ids.some((id) => store.selection.has(id));
    const visible = pieces.some((piece) => piece.visible);
    const isCollapsed = collapsed.has(group.id);

    const chevron = h('button', {
      class: 'icon-btn tiny chevron' + (isCollapsed ? '' : ' open'),
      title: isCollapsed ? 'Déplier' : 'Replier',
    }, icon('chevron'));
    chevron.addEventListener('click', (event) => {
      event.stopPropagation();
      if (collapsed.has(group.id)) collapsed.delete(group.id);
      else collapsed.add(group.id);
      render();
    });

    const eye = h('button', {
      class: 'icon-btn',
      title: visible ? 'Masquer le groupe' : 'Afficher le groupe',
      disabled: !ids.length,
    }, icon(visible ? 'eye' : 'eyeOff'));
    eye.addEventListener('click', (event) => {
      event.stopPropagation();
      store.setVisible(ids, !visible);
    });

    const dissolve = h('button', { class: 'icon-btn', title: 'Dissoudre le groupe' }, icon('ungroup'));
    dissolve.addEventListener('click', async (event) => {
      event.stopPropagation();
      await dissolveGroup(group, ids.length);
    });

    let selectionClass = '';
    if (allSelected) selectionClass = ' sel';
    else if (someSelected) selectionClass = ' partial';
    const hiddenClass = visible || !ids.length ? '' : ' hidden-piece';
    const row = h('li', { class: 'group-row' + selectionClass + hiddenClass, draggable: 'true' },
      chevron,
      h('span', { class: 'g-swatch', style: { background: group.color } }),
      h('span', { class: 'g-name', title: group.name }, group.name),
      h('span', { class: 'g-count' }, ids.length),
      eye,
      dissolve,
    );
    row.addEventListener('click', (event) => store.select(ids, clickMode(event, 'add')));
    row.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      renameGroup(group);
    });

    // Glisser-déposer : recevoir des pièces, ou réordonner les groupes
    row.addEventListener('dragstart', (event) => {
      event.dataTransfer.setData(DRAG_GROUP, String(group.id));
      event.dataTransfer.effectAllowed = 'move';
    });
    dropTarget(row, (data) => {
      if (data.pieces) {
        store.assignGroup(data.pieces, group.id);
      } else if (data.group && data.group !== group.id) {
        store.moveGroup(data.group, store.groups.findIndex((other) => other.id === group.id));
      }
    });
    return row;
  }

  /** En-tête « Sans groupe », au-dessus des pièces qui ne sont rangées nulle part. */
  function looseHeader(pieceCount) {
    const row = h('li', { class: 'group-row loose' },
      h('span', { class: 'g-swatch empty' }),
      h('span', { class: 'g-name' }, 'Sans groupe'),
      h('span', { class: 'g-count' }, pieceCount));
    row.addEventListener('click', (event) => {
      const looseIds = store.pieces.filter((piece) => piece.groupId === null).map((piece) => piece.id);
      store.select(looseIds, clickMode(event, 'add'));
    });
    dropTarget(row, (data) => {
      if (data.pieces) store.assignGroup(data.pieces, null);
    });
    return row;
  }

  // ---------------------------------------------------------------- ligne de pièce
  /** Ligne d'une pièce : couleur, nom, dimensions, visibilité. `indent` : décalée sous un en-tête de groupe. */
  function pieceRow(piece, indent) {
    order.push(piece.id);
    const eye = h('button', { class: 'icon-btn', title: piece.visible ? 'Masquer' : 'Afficher' },
      icon(piece.visible ? 'eye' : 'eyeOff'));
    eye.addEventListener('click', (event) => {
      event.stopPropagation();
      store.setVisible([piece.id], !piece.visible);
    });
    const name = h('div', {
      class: 'p-name',
      title: piece.source ? `${piece.name}\nOrigine : ${piece.source}` : piece.name,
    }, piece.name);
    const rowClass = 'piece'
      + (indent ? ' indent' : '')
      + (store.selection.has(piece.id) ? ' sel' : '')
      + (piece.visible ? '' : ' hidden-piece');
    const row = h('li', { class: rowClass, draggable: 'true' },
      h('span', { class: 'swatch', style: { background: piece.color } }),
      h('div', { class: 'p-text' }, name, h('div', { class: 'p-sub' }, dimsText(boundsOf(piece.mesh)))),
      eye,
    );
    row.addEventListener('click', (event) => selectFromClick(piece, event));
    row.addEventListener('dblclick', () => renamePiece(piece, name));
    row.addEventListener('dragstart', (event) => {
      // On déplace toute la sélection si la pièce en fait partie
      const ids = store.selection.has(piece.id) ? [...store.selection] : [piece.id];
      event.dataTransfer.setData(DRAG_PIECES, JSON.stringify(ids));
      event.dataTransfer.effectAllowed = 'move';
      const ghost = h('div', { class: 'drag-ghost' }, ids.length > 1 ? `${ids.length} pièces` : piece.name);
      document.body.append(ghost);
      event.dataTransfer.setDragImage(ghost, DRAG_GHOST_OFFSET, DRAG_GHOST_OFFSET);
      // l'étiquette n'a besoin d'exister que le temps que le navigateur en prenne l'image
      setTimeout(() => ghost.remove(), 0);
    });
    // Déposer sur une pièce = ranger dans le même groupe qu'elle
    dropTarget(row, (data) => {
      if (data.pieces && !data.pieces.includes(piece.id)) store.assignGroup(data.pieces, piece.groupId);
    });
    return row;
  }

  /** Clic sur une pièce : Maj étend la sélection depuis la dernière pièce cliquée, Ctrl l'ajoute ou la retire. */
  function selectFromClick(piece, event) {
    if (event.shiftKey && anchor !== null) {
      const from = order.indexOf(anchor);
      const to = order.indexOf(piece.id);
      if (from >= 0 && to >= 0) {
        const range = order.slice(Math.min(from, to), Math.max(from, to) + 1);
        store.select(range, event.ctrlKey ? 'add' : 'replace');
        return;
      }
    }
    anchor = piece.id;
    store.select([piece.id], clickMode(event, 'toggle'));
  }

  // ---------------------------------------------------------------- renommer
  function renamePiece(piece, nameElement) {
    inlineEdit(nameElement, piece.name, (name) => store.updatePiece(piece.id, { name }, 'Renommer'));
  }

  async function renameGroup(group) {
    const name = await promptDialog({
      title: 'Renommer le groupe',
      label: 'Nom',
      value: group.name,
      confirmLabel: 'Renommer',
      suggestions: GROUP_SUGGESTIONS,
    });
    if (name && name !== group.name) store.updateGroup(group.id, { name }, 'Renommer le groupe');
  }

  /**
   * Remplace le contenu de `element` par un champ de saisie. Entrée ou la perte du focus valident
   * (save(texte) si le texte a changé), Échap annule ; sans changement, la liste est redessinée.
   */
  function inlineEdit(element, value, save) {
    const input = h('input', { type: 'text', value });
    element.innerHTML = '';
    element.append(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (confirmed) => {
      // une seule fois : valider retire le champ, ce qui déclenche aussi « blur »
      if (done) return;
      done = true;
      const text = input.value.trim();
      if (confirmed && text && text !== value) save(text);
      else render();
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') finish(true);
      if (event.key === 'Escape') finish(false);
      event.stopPropagation();
    });
    input.addEventListener('blur', () => finish(true));
    // les clics dans le champ ne doivent pas sélectionner la ligne
    input.addEventListener('click', (event) => event.stopPropagation());
    input.addEventListener('mousedown', (event) => event.stopPropagation());
  }

  filter.addEventListener('input', render);
  selectAll.addEventListener('click', () => {
    store.select(store.pieces.filter((piece) => piece.visible).map((piece) => piece.id));
  });
  selectNone.addEventListener('click', () => store.select([]));
  newGroupBtn.prepend(icon('folderPlus'));
  newGroupBtn.addEventListener('click', () => newGroupFromSelection());
  store.addEventListener('change', render);
  store.addEventListener('selection', render);
  render();
}

/** Dissout un groupe ; s'il contient des pièces, demande d'abord s'il faut les garder ou les supprimer. */
async function dissolveGroup(group, pieceCount) {
  if (!pieceCount) {
    store.deleteGroup(group.id);
    return;
  }
  const choice = await choiceDialog({
    title: `Dissoudre « ${group.name} »`,
    message: h('span', {},
      'Le groupe contient ',
      h('b', {}, `${pieceCount} pièce(s)`),
      '. Que faire de ces pièces ?'),
    buttons: [
      { label: 'Annuler', value: null, kind: 'ghost' },
      { label: 'Supprimer aussi les pièces', value: 'all', kind: 'danger' },
      { label: 'Garder les pièces', value: 'keep', kind: 'primary' },
    ],
  });
  if (choice) store.deleteGroup(group.id, choice === 'all');
}

/**
 * Fait de `element` une cible de dépôt pour des pièces ou un groupe glissés.
 * onDrop reçoit { pieces: [identifiants] ou null, group: identifiant ou null }.
 */
function dropTarget(element, onDrop) {
  const accepts = (event) => event.dataTransfer.types.includes(DRAG_PIECES)
    || event.dataTransfer.types.includes(DRAG_GROUP);
  element.addEventListener('dragover', (event) => {
    if (!accepts(event)) return;
    event.preventDefault();
    event.stopPropagation();
    element.classList.add('drop');
  });
  element.addEventListener('dragleave', () => element.classList.remove('drop'));
  element.addEventListener('drop', (event) => {
    if (!accepts(event)) return;
    event.preventDefault();
    event.stopPropagation();
    element.classList.remove('drop');
    const pieces = event.dataTransfer.getData(DRAG_PIECES);
    const group = event.dataTransfer.getData(DRAG_GROUP);
    onDrop({ pieces: pieces ? JSON.parse(pieces) : null, group: group ? Number(group) : null });
  });
}

/** Crée un groupe avec la sélection courante (ou vide). Exporté pour Ctrl+G et le panneau d'outils. */
export async function newGroupFromSelection() {
  const ids = [...store.selection];
  const plural = ids.length > 1 ? 's' : '';
  const name = await promptDialog({
    title: 'Nouveau groupe',
    label: ids.length
      ? `Nom du groupe (${ids.length} pièce${plural} sélectionnée${plural})`
      : 'Nom du groupe (vide pour l\'instant)',
    value: '',
    confirmLabel: 'Créer',
    suggestions: GROUP_SUGGESTIONS.filter((suggestion) => !store.groups.some((group) => group.name === suggestion)),
  });
  if (!name) return null;
  const group = store.createGroup(name, ids);
  toast(ids.length
    ? `Groupe « ${name} » créé avec ${ids.length} pièce(s).`
    : `Groupe « ${name} » créé. Glisse des pièces dessus pour les y ranger.`);
  return group;
}
