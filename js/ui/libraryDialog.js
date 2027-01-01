// Fenêtre « Bibliothèque » : projets rangés dans ce navigateur (voir io/library.js).
//
// À gauche, la liste des projets (ranger le projet ouvert, importer des fichiers .foam, chercher) ;
// à droite, le projet choisi : ses groupes et ses pièces à cocher, puis « Ajouter au projet » (copies posées
// à côté des pièces déjà là), « Ouvrir » (remplace le projet ouvert), exporter ou supprimer.
import { h, icon, toast, busy, fmt, choiceDialog, promptDialog } from './dom.js';
import { createDialogBackdrop } from './dialogBackdrop.js';
import { library } from '../io/library.js';
import { PROJECT_EXT } from '../io/project.js';
import { downloadBlob, safeFileName } from '../io/stl.js';
import { store } from '../core/store.js';

const ERROR_TOAST_MS = 7000;
const KIBIBYTE = 1024;

const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;

function formatSize(bytes) {
  if (bytes < KIBIBYTE * KIBIBYTE) return Math.max(1, Math.round(bytes / KIBIBYTE)) + ' Ko';
  return (bytes / KIBIBYTE / KIBIBYTE).toFixed(1) + ' Mo';
}

function formatDate(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('fr-FR');
}

/** Vignette (image) ou cadre vide. */
function thumbImage(src, cls) {
  return src ? h('img', { class: cls, src, alt: '' }) : h('div', { class: cls + ' empty' }, icon('box'));
}

/**
 * Ouvre la bibliothèque.
 * @param {object} project  menu Projet (createProjectMenu) : state, currentBlob, insertProject, openFile
 */
export async function openLibraryDialog(project) {
  await library.load();
  // Échap ferme la bibliothèque seulement si aucune petite fenêtre (confirmation, nom) n'est ouverte par-dessus
  const isOnTop = () => [...document.querySelectorAll('.modal-backdrop')].pop() === root;
  const { root, close: closeBackdrop } = createDialogBackdrop({ canCloseOnEscape: () => isOnTop() });
  let selectedId = library.entries.length ? library.entries[0].id : null;
  let filter = '';
  /** Pièces cochées de l'entrée affichée (rangs dans le fichier). */
  let checked = new Set();

  const listEl = h('div', { class: 'lib-list' });
  const detailEl = h('div', { class: 'lib-detail' });
  const footEl = h('div', { class: 'modal-foot' });
  const search = h('input', { type: 'search', placeholder: 'Chercher un projet…' });
  search.addEventListener('input', () => {
    filter = search.value.trim().toLowerCase();
    renderList();
  });

  const storeButton = h('button', {
    class: 'btn primary',
    disabled: !store.pieces.length,
    title: store.pieces.length ? 'Copier le projet ouvert dans la bibliothèque' : 'Le projet ouvert est vide',
    onclick: storeCurrent,
  }, icon('plus'), 'Ranger le projet ouvert');
  const importButton = h('button', { class: 'btn', onclick: pickFiles, title: 'Ajouter des fichiers .foam à la bibliothèque' },
    icon('upload'), 'Importer des .foam');

  const onChange = () => {
    if (selectedId && !library.get(selectedId)) selectedId = library.entries.length ? library.entries[0].id : null;
    renderList();
  };
  library.addEventListener('change', onChange);
  const close = () => {
    library.removeEventListener('change', onChange);
    closeBackdrop();
  };

  // ---------------------------------------------------------------- liste des projets

  function renderList() {
    listEl.innerHTML = '';
    const shown = library.entries.filter((entry) => !filter || entry.name.toLowerCase().includes(filter)
      || entry.summary.pieces.some((piece) => piece.name.toLowerCase().includes(filter)));
    if (!library.entries.length) {
      listEl.append(h('p', { class: 'hint' }, 'La bibliothèque est vide. Range le projet ouvert, ou importe des fichiers .foam.'));
    } else if (!shown.length) {
      listEl.append(h('p', { class: 'hint' }, 'Aucun projet ne correspond.'));
    }
    for (const entry of shown) {
      const row = h('button', {
        class: 'lib-item' + (entry.id === selectedId ? ' on' : ''),
        onclick: () => select(entry.id),
      },
      thumbImage(entry.thumb, 'lib-thumb'),
      h('div', { class: 'lib-item-text' },
        h('b', {}, entry.name),
        h('span', { class: 'hint small' }, `${plural(entry.summary.pieces.length, 'pièce')} · ${formatDate(entry.savedAt)}`)));
      listEl.append(row);
    }
    renderDetail();
  }

  function select(id) {
    if (id === selectedId) return;
    selectedId = id;
    const entry = library.get(id);
    checked = new Set(entry ? entry.summary.pieces.map((piece) => piece.index) : []);
    renderList();
  }

  // ---------------------------------------------------------------- projet choisi

  function renderDetail() {
    detailEl.innerHTML = '';
    footEl.innerHTML = '';
    const entry = library.get(selectedId);
    if (!entry) {
      detailEl.append(h('p', { class: 'hint lib-empty' }, 'Choisis un projet à gauche.'));
      footEl.append(h('button', { class: 'btn ghost', onclick: close }, 'Fermer'));
      return;
    }
    const name = h('input', { type: 'text', value: entry.name, class: 'lib-name', title: 'Renommer' });
    name.addEventListener('change', () => library.rename(entry.id, name.value));
    detailEl.append(h('div', { class: 'lib-head' },
      thumbImage(entry.thumb, 'lib-big'),
      h('div', { class: 'lib-head-text' },
        name,
        h('div', { class: 'hint small' },
          `Enregistré le ${formatDate(entry.savedAt)} · ${formatSize(entry.size)} · ${plural(entry.summary.pieces.length, 'pièce')}`),
        h('div', { class: 'row gap' },
          h('button', { class: 'link-btn', onclick: () => setAll(true) }, 'Tout cocher'),
          h('button', { class: 'link-btn', onclick: () => setAll(false) }, 'Tout décocher')))));
    detailEl.append(pieceTree(entry));

    const count = checked.size;
    const all = count === entry.summary.pieces.length;
    const addButton = h('button', {
      class: 'btn primary',
      disabled: !count,
      onclick: () => insert(entry),
    }, icon('plus'), all ? 'Ajouter tout le projet' : `Ajouter ${plural(count, 'pièce')}`);
    footEl.append(
      h('button', { class: 'btn ghost danger', onclick: () => remove(entry), title: 'Retirer de la bibliothèque' }, icon('trash'), 'Supprimer'),
      h('button', { class: 'btn ghost', onclick: () => exportEntry(entry), title: 'Télécharger le fichier .foam' }, icon('download'), 'Exporter'),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn', onclick: () => openEntry(entry), title: 'Remplace le projet ouvert' }, icon('folder'), 'Ouvrir ce projet'),
      addButton);
  }

  function setAll(on) {
    const entry = library.get(selectedId);
    checked = new Set(on ? entry.summary.pieces.map((piece) => piece.index) : []);
    renderDetail();
  }

  /** Groupes du projet, chacun avec ses pièces ; puis les pièces sans groupe. */
  function pieceTree(entry) {
    const tree = h('div', { class: 'lib-tree' });
    const sections = entry.summary.groups.map((group) => ({
      group,
      pieces: entry.summary.pieces.filter((piece) => piece.groupId === group.id),
    }));
    const groupIds = new Set(entry.summary.groups.map((group) => group.id));
    sections.push({ group: null, pieces: entry.summary.pieces.filter((piece) => !groupIds.has(piece.groupId)) });
    for (const { group, pieces } of sections) {
      if (!pieces.length) continue;
      if (group) {
        const on = pieces.filter((piece) => checked.has(piece.index)).length;
        const box = h('input', { type: 'checkbox', checked: on === pieces.length });
        box.indeterminate = on > 0 && on < pieces.length;
        box.addEventListener('change', () => {
          for (const piece of pieces) {
            if (box.checked) checked.add(piece.index);
            else checked.delete(piece.index);
          }
          renderDetail();
        });
        tree.append(h('label', { class: 'lib-group' }, box,
          h('i', { class: 'dot', style: { background: group.color } }),
          h('b', {}, group.name), h('span', { class: 'hint small' }, plural(pieces.length, 'pièce'))));
      } else if (sections.length > 1) {
        tree.append(h('div', { class: 'lib-group plain' }, h('b', {}, 'Sans groupe')));
      }
      const grid = h('div', { class: 'lib-pieces' });
      for (const piece of pieces) {
        const box = h('input', { type: 'checkbox', checked: checked.has(piece.index) });
        box.addEventListener('change', () => {
          if (box.checked) checked.add(piece.index);
          else checked.delete(piece.index);
          renderDetail();
        });
        const size = piece.size.map((v) => fmt(v, 0)).join(' × ');
        grid.append(h('label', { class: 'lib-piece' + (checked.has(piece.index) ? ' on' : ''), title: `${piece.name}\n${size} mm` },
          box, thumbImage(piece.thumb, 'lib-piece-thumb'),
          h('div', { class: 'lib-piece-text' }, h('span', {}, piece.name), h('span', { class: 'hint small' }, size + ' mm'))));
      }
      tree.append(grid);
    }
    return tree;
  }

  // ---------------------------------------------------------------- actions

  async function storeCurrent() {
    const name = await promptDialog({
      title: 'Ranger le projet ouvert',
      label: 'Nom dans la bibliothèque',
      value: project.state.name,
      confirmLabel: 'Ranger',
    });
    if (!name) return;
    const existing = library.byName(name);
    let replaceId = null;
    if (existing) {
      const answer = await choiceDialog({
        title: 'Déjà dans la bibliothèque',
        message: h('span', {}, 'Un projet ', h('b', {}, existing.name), ' est déjà rangé. Le remplacer par le projet ouvert ?'),
        buttons: [
          { label: 'Annuler', value: null, kind: 'ghost' },
          { label: 'Garder les deux', value: 'both' },
          { label: 'Remplacer', value: 'replace', kind: 'primary' },
        ],
      });
      if (!answer) return;
      if (answer === 'replace') replaceId = existing.id;
    }
    try {
      const entry = await busy('Rangement dans la bibliothèque…', async () => library.add(name, await project.currentBlob(), replaceId));
      selectedId = entry.id;
      checked = new Set(entry.summary.pieces.map((piece) => piece.index));
      renderList();
      toast(`${entry.name} est rangé dans la bibliothèque.`);
    } catch (e) {
      console.error(e);
      toast('Rangement impossible : ' + e.message, 'error', ERROR_TOAST_MS);
    }
  }

  function pickFiles() {
    const input = h('input', { type: 'file', accept: PROJECT_EXT, multiple: true });
    input.addEventListener('change', () => addFiles([...input.files]));
    input.click();
  }

  async function addFiles(files) {
    let last = null;
    for (const file of files) {
      try {
        last = await busy(`Lecture de ${file.name}…`, () => library.add(file.name.replace(/\.foam$/i, ''), file));
      } catch (e) {
        console.error(e);
        toast(`${file.name} n’a pas été ajouté : ${e.message}`, 'error', ERROR_TOAST_MS);
      }
    }
    if (!last) return;
    selectedId = last.id;
    checked = new Set(last.summary.pieces.map((piece) => piece.index));
    renderList();
    toast(files.length > 1 ? `${files.length} fichiers lus.` : `${last.name} est rangé dans la bibliothèque.`);
  }

  async function insert(entry) {
    try {
      const other = await busy(`Lecture de ${entry.name}…`, () => library.open(entry.id));
      const all = checked.size === entry.summary.pieces.length;
      const added = await project.insertProject(other, all ? null : [...checked], entry.name);
      if (!added) return;
      close();
      toast(`${plural(added, 'pièce')} de ${entry.name} ${added > 1 ? 'ajoutées' : 'ajoutée'} au projet.`);
    } catch (e) {
      console.error(e);
      toast('Ajout impossible : ' + e.message, 'error', ERROR_TOAST_MS);
    }
  }

  async function openEntry(entry) {
    close();
    await project.openFile(new File([entry.blob], entry.name + PROJECT_EXT));
  }

  function exportEntry(entry) {
    downloadBlob(entry.blob, safeFileName(entry.name) + PROJECT_EXT);
  }

  async function remove(entry) {
    const answer = await choiceDialog({
      title: 'Supprimer de la bibliothèque',
      message: h('span', {}, 'Retirer ', h('b', {}, entry.name), ' de la bibliothèque ? Les projets qui en ont repris des pièces ne changent pas.'),
      buttons: [
        { label: 'Annuler', value: false, kind: 'ghost' },
        { label: 'Supprimer', value: true, kind: 'danger' },
      ],
    });
    if (!answer) return;
    await library.remove(entry.id);
    toast(`${entry.name} est retiré de la bibliothèque.`);
  }

  // ---------------------------------------------------------------- fenêtre

  // Fichiers .foam déposés sur la fenêtre : rangés dans la bibliothèque (et non ouverts)
  const modal = h('div', { class: 'modal library' },
    h('div', { class: 'modal-head' },
      h('h2', {}, 'Bibliothèque'),
      h('button', { class: 'icon-btn', title: 'Fermer (Échap)', onclick: close }, icon('close'))),
    h('div', { class: 'modal-body' },
      h('div', { class: 'modal-side' },
        h('div', { class: 'lib-actions' }, storeButton, importButton),
        search,
        listEl,
        h('p', { class: 'hint small' }, 'Rangée dans ce navigateur. Elle part avec la sauvegarde (Paramètres → Exporter).')),
      h('div', { class: 'modal-main lib-main' }, detailEl)),
    footEl);
  modal.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  modal.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const files = [...e.dataTransfer.files].filter((file) => /\.foam$/i.test(file.name));
    if (files.length) addFiles(files);
    else toast('Dépose ici des fichiers .foam.', 'warn');
  });
  if (selectedId) checked = new Set(library.get(selectedId).summary.pieces.map((piece) => piece.index));
  renderList();
  root.append(modal);
  document.body.append(root);
}
