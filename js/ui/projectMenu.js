// Nouveau / Ouvrir / Enregistrer un projet FoamMaker (.foam).
// Sous Edge / Chrome, « Enregistrer » réécrit directement le même fichier (File System Access API) ;
// ailleurs, le projet est téléchargé.
import { h, icon, toast, busy, choiceDialog } from './dom.js';
import { materials } from '../cut/materials.js';
import { store, makePiece, makeGroup } from '../core/store.js';
import { encodeProject, decodeProject, PROJECT_EXT } from '../io/project.js';
import { downloadBlob, safeFileName } from '../io/stl.js';

const FILE_TYPES = [{ description: 'Projet FoamMaker', accept: { 'application/x-foammaker': [PROJECT_EXT] } }];
const canPick = typeof window.showSaveFilePicker === 'function';

export function createProjectMenu({ viewer, nameEl, newBtn, openBtn, saveBtn, getBounds }) {
  const state = { name: 'Sans titre', handle: null, revision: 0, savedRevision: 0, data: {} };
  const dirty = () => state.revision !== state.savedRevision;

  newBtn.append(icon('filePlus'));
  openBtn.append(icon('folder'));
  saveBtn.append(icon('save'));

  function refresh() {
    nameEl.textContent = state.name;
    nameEl.classList.toggle('dirty', dirty() && store.pieces.length > 0);
    document.title = `${dirty() && store.pieces.length ? '• ' : ''}${state.name} — FoamMaker`;
  }

  store.addEventListener('change', (e) => {
    if (!e.detail || !e.detail.load) state.revision++;
    refresh();
  });

  /** Demande quoi faire des modifications non enregistrées. Retourne true si on peut continuer. */
  async function confirmDiscard() {
    if (!dirty() || !store.pieces.length) return true;
    const r = await choiceDialog({
      title: 'Modifications non enregistrées',
      message: h('span', {}, 'Le projet ', h('b', {}, state.name), ' a été modifié. Veux-tu l\'enregistrer avant de continuer ?'),
      buttons: [
        { label: 'Annuler', value: 'cancel', kind: 'ghost' },
        { label: 'Ne pas enregistrer', value: 'discard' },
        { label: 'Enregistrer', value: 'save', kind: 'primary' },
      ],
    });
    if (r === 'save') return save();
    return r === 'discard';
  }

  async function newProject() {
    if (!(await confirmDiscard())) return;
    store.load([], []);
    Object.assign(state, { name: 'Sans titre', handle: null, data: {} });
    state.savedRevision = state.revision;
    refresh();
  }

  /** Matériaux utilisés par les pièces (copiés dans le projet). */
  function usedMaterials() {
    const ids = new Set(store.pieces.map((p) => materials.resolve(p.cut && p.cut.materialId).id));
    return materials.list.filter((m) => ids.has(m.id));
  }

  async function save(saveAs = false) {
    if (!store.pieces.length) { toast('Rien à enregistrer : le projet est vide.', 'warn'); return false; }
    try {
      const blob = await busy('Enregistrement…', () => encodeProject({
        name: state.name,
        pieces: store.pieces,
        groups: store.groups,
        view: viewer.getCameraState(),
        data: { ...state.data, materials: usedMaterials() },
      }));
      if (canPick) {
        let handle = saveAs ? null : state.handle;
        if (!handle) {
          try {
            handle = await window.showSaveFilePicker({ suggestedName: safeFileName(state.name) + PROJECT_EXT, types: FILE_TYPES });
          } catch (e) {
            if (e.name === 'AbortError') return false;
            throw e;
          }
        }
        const w = await handle.createWritable();
        await w.write(blob);
        await w.close();
        state.handle = handle;
        state.name = handle.name.replace(/\.foam$/i, '');
      } else {
        downloadBlob(blob, safeFileName(state.name) + PROJECT_EXT);
      }
      state.savedRevision = state.revision;
      refresh();
      toast(`Projet enregistré (${formatSize(blob.size)}).`);
      return true;
    } catch (e) {
      console.error(e);
      toast('Enregistrement impossible : ' + e.message, 'error', 7000);
      return false;
    }
  }

  async function open() {
    if (!(await confirmDiscard())) return;
    if (typeof window.showOpenFilePicker === 'function') {
      let handle;
      try { [handle] = await window.showOpenFilePicker({ types: FILE_TYPES, excludeAcceptAllOption: false }); } catch (e) { if (e.name !== 'AbortError') toast(e.message, 'error'); return; }
      await openFile(await handle.getFile(), handle, true);
    } else {
      const input = h('input', { type: 'file', accept: PROJECT_EXT });
      input.addEventListener('change', () => input.files[0] && openFile(input.files[0], null, true));
      input.click();
    }
  }

  /** Ouvre un fichier .foam (aussi utilisé par le glisser-déposer). */
  async function openFile(file, handle = null, confirmed = false) {
    if (!confirmed && !(await confirmDiscard())) return;
    try {
      const project = await busy(`Ouverture de ${file.name}…`, async () => decodeProject(await file.arrayBuffer()));
      // Identifiants de groupe renumérotés pour cette session
      const groups = [];
      const ids = new Map();
      for (const g of project.groups) { const ng = makeGroup(g, groups); groups.push(ng); ids.set(g.id, ng.id); }
      const pieces = project.pieces.map((p) => makePiece({ ...p, groupId: ids.has(p.groupId) ? ids.get(p.groupId) : null }));
      const added = materials.mergeFromProject(project.data && project.data.materials);
      if (added) toast(`${added} matériau(x) du projet ajouté(s) à ta bibliothèque.`);
      store.load(pieces, groups);
      Object.assign(state, { name: file.name.replace(/\.foam$/i, '') || project.name, handle, data: project.data || {} });
      state.savedRevision = state.revision;
      refresh();
      viewer.setCameraState(project.view, getBounds());
      toast(`${file.name} : ${pieces.length} pièce(s).`);
    } catch (e) {
      console.error(e);
      toast(`Ouverture de ${file.name} impossible : ${e.message}`, 'error', 7000);
    }
  }

  newBtn.addEventListener('click', newProject);
  openBtn.addEventListener('click', open);
  saveBtn.addEventListener('click', (e) => save(e.shiftKey));

  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || document.querySelector('#modal-root > *')) return;
    const k = e.key.toLowerCase();
    if (k === 's') { e.preventDefault(); save(e.shiftKey); }
    else if (k === 'o') { e.preventDefault(); open(); }
  });

  window.addEventListener('beforeunload', (e) => {
    if (dirty() && store.pieces.length) { e.preventDefault(); e.returnValue = ''; }
  });

  refresh();
  return { openFile, save, newProject, get state() { return state; } };
}

function formatSize(n) {
  if (n < 1024) return n + ' o';
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' Ko';
  return (n / 1024 / 1024).toFixed(1) + ' Mo';
}
