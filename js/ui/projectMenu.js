// Nouveau / Ouvrir / Enregistrer un projet FoamMaker (.foam).
// Sous Edge / Chrome, « Enregistrer » réécrit directement le même fichier (File System Access API) ;
// ailleurs, le projet est téléchargé.
import { h, icon, toast, busy, choiceDialog } from './dom.js';
import { materials } from '../cut/materials.js';
import { store, makePiece, makeGroup } from '../core/store.js';
import { encodeProject, decodeProject, decodeBlocks, PROJECT_EXT } from '../io/project.js';
import { downloadBlob, safeFileName } from '../io/stl.js';
import { askMaterialCopies } from './materialConflicts.js';
import { selectionBounds, transformPieces, translationMatrix } from '../core/operations.js';

const FILE_TYPES = [{ description: 'Projet FoamMaker', accept: { 'application/x-foammaker': [PROJECT_EXT] } }];
/** Le navigateur sait-il écrire dans un fichier choisi par l'utilisateur ? */
const canPickSaveFile = typeof window.showSaveFilePicker === 'function';
const DEFAULT_NAME = 'Sans titre';
/** Durée d'affichage (ms) des messages d'erreur d'ouverture et d'enregistrement. */
const ERROR_TOAST_MS = 7000;
const KIBIBYTE = 1024;

/** Nom du projet d'après celui de son fichier (sans l'extension .foam). */
function nameFromFile(fileName) {
  return fileName.replace(/\.foam$/i, '');
}

/** Taille d'un fichier en clair : octets, Ko (sans décimale) ou Mo (une décimale). */
function formatSize(bytes) {
  if (bytes < KIBIBYTE) return bytes + ' o';
  if (bytes < KIBIBYTE * KIBIBYTE) return (bytes / KIBIBYTE).toFixed(0) + ' Ko';
  return (bytes / KIBIBYTE / KIBIBYTE).toFixed(1) + ' Mo';
}

/**
 * Branche les boutons Nouveau / Ouvrir / Enregistrer, les raccourcis Ctrl+S (Maj : enregistrer sous)
 * et Ctrl+O, et l'avertissement avant de quitter la page avec des modifications non enregistrées.
 *   viewer     vue 3D dont la caméra est enregistrée dans le projet
 *   nameEl     élément qui affiche le nom du projet
 *   newBtn, openBtn, saveBtn  boutons de la barre (leurs icônes sont ajoutées ici)
 *   getBounds  rend l'encombrement des pièces, pour recadrer la vue à l'ouverture
 * Rend { openFile, save, newProject, state }.
 */
export function createProjectMenu({ viewer, nameEl, newBtn, openBtn, saveBtn, getBounds }) {
  /**
   * name : nom affiché ; handle : fichier ouvert ou enregistré (File System Access API), null sinon ;
   * revision / savedRevision : compteur de modifications et sa valeur au dernier enregistrement ;
   * data : données annexes du projet, réécrites telles quelles à l'enregistrement.
   */
  const state = { name: DEFAULT_NAME, handle: null, revision: 0, savedRevision: 0, data: {} };
  const dirty = () => state.revision !== state.savedRevision;
  /** Y a-t-il des modifications à ne pas perdre ? (Un projet vide n'a rien à enregistrer.) */
  const hasUnsavedWork = () => dirty() && store.pieces.length > 0;

  newBtn.append(icon('filePlus'));
  openBtn.append(icon('folder'));
  saveBtn.append(icon('save'));

  /** Met à jour le nom affiché et le titre de l'onglet (marqués quand il reste à enregistrer). */
  function refresh() {
    nameEl.textContent = state.name;
    nameEl.classList.toggle('dirty', hasUnsavedWork());
    document.title = `${hasUnsavedWork() ? '• ' : ''}${state.name} — FoamMaker`;
  }

  // Toute modification des pièces compte, sauf le chargement d'un projet.
  store.addEventListener('change', (e) => {
    if (!e.detail || !e.detail.load) state.revision++;
    refresh();
  });

  /** Demande quoi faire des modifications non enregistrées. Retourne true si on peut continuer. */
  async function confirmDiscard() {
    if (!hasUnsavedWork()) return true;
    const answer = await choiceDialog({
      title: 'Modifications non enregistrées',
      message: h('span', {}, 'Le projet ', h('b', {}, state.name), ' a été modifié. Veux-tu l\'enregistrer avant de continuer ?'),
      buttons: [
        { label: 'Annuler', value: 'cancel', kind: 'ghost' },
        { label: 'Ne pas enregistrer', value: 'discard' },
        { label: 'Enregistrer', value: 'save', kind: 'primary' },
      ],
    });
    if (answer === 'save') return save();
    return answer === 'discard';
  }

  /** Repart d'un projet vide (après avoir proposé d'enregistrer le projet en cours). */
  async function newProject() {
    if (!(await confirmDiscard())) return;
    store.load([], []);
    Object.assign(state, { name: DEFAULT_NAME, handle: null, data: {} });
    state.savedRevision = state.revision;
    refresh();
  }

  /** Matériaux utilisés par les pièces (copiés dans le projet). */
  function usedMaterials() {
    const ids = new Set(store.pieces.map((piece) => materials.resolve(piece.cut && piece.cut.materialId).id));
    return materials.list.filter((material) => ids.has(material.id));
  }

  /** Le projet ouvert, prêt à écrire dans un fichier .foam (Blob). */
  function currentBlob() {
    return encodeProject({
      name: state.name,
      pieces: store.pieces,
      groups: store.groups,
      blocks: store.blocks,
      view: viewer.getCameraState(),
      data: { ...state.data, materials: usedMaterials(), defaultMaterialId: materials.defaultId },
    });
  }

  /**
   * Écrit le projet dans son fichier ; demande où l'enregistrer la première fois ou pour « enregistrer
   * sous ». Rend false si l'utilisateur annule le choix du fichier.
   */
  async function writeToPickedFile(blob, saveAs) {
    let handle = saveAs ? null : state.handle;
    if (!handle) {
      try {
        handle = await window.showSaveFilePicker({
          suggestedName: safeFileName(state.name) + PROJECT_EXT,
          types: FILE_TYPES,
        });
      } catch (e) {
        if (e.name === 'AbortError') return false;
        throw e;
      }
    }
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
    state.handle = handle;
    state.name = nameFromFile(handle.name);
    return true;
  }

  /**
   * Enregistre le projet. saveAs : redemande le fichier même si le projet en a déjà un.
   * Rend true si le projet a été enregistré.
   */
  async function save(saveAs = false) {
    if (!store.pieces.length) {
      toast('Rien à enregistrer : le projet est vide.', 'warn');
      return false;
    }
    try {
      const blob = await busy('Enregistrement…', currentBlob);
      if (canPickSaveFile) {
        if (!(await writeToPickedFile(blob, saveAs))) return false;
      } else {
        downloadBlob(blob, safeFileName(state.name) + PROJECT_EXT);
      }
      state.savedRevision = state.revision;
      refresh();
      toast(`Projet enregistré (${formatSize(blob.size)}).`);
      return true;
    } catch (e) {
      console.error(e);
      toast('Enregistrement impossible : ' + e.message, 'error', ERROR_TOAST_MS);
      return false;
    }
  }

  /** Demande un fichier .foam à l'utilisateur et l'ouvre. */
  async function open() {
    if (!(await confirmDiscard())) return;
    if (typeof window.showOpenFilePicker === 'function') {
      let handle;
      try {
        [handle] = await window.showOpenFilePicker({ types: FILE_TYPES, excludeAcceptAllOption: false });
      } catch (e) {
        if (e.name !== 'AbortError') toast(e.message, 'error');
        return;
      }
      await openFile(await handle.getFile(), handle, true);
    } else {
      const input = h('input', { type: 'file', accept: PROJECT_EXT });
      input.addEventListener('change', () => input.files[0] && openFile(input.files[0], null, true));
      input.click();
    }
  }

  /** Recrée les groupes et les pièces d'un projet lu, avec des identifiants de groupe propres à cette session. */
  function rebuildContents(project) {
    const groups = [];
    const newGroupIds = new Map(); // identifiant dans le fichier -> identifiant dans cette session
    for (const savedGroup of project.groups) {
      const group = makeGroup(savedGroup, groups);
      groups.push(group);
      newGroupIds.set(savedGroup.id, group.id);
    }
    const pieces = project.pieces.map((piece) => makePiece({
      ...piece,
      groupId: newGroupIds.has(piece.groupId) ? newGroupIds.get(piece.groupId) : null,
    }));
    const blocks = decodeBlocks(project.blocks || [], pieces.map((piece) => piece.id));
    return { pieces, groups, blocks };
  }

  /**
   * Ajoute à la bibliothèque les matériaux d'un projet et relie ses pièces aux copies éventuelles.
   * Rend false si l'utilisateur annule l'ouverture.
   */
  async function importMaterials(data, pieces, source) {
    const conflicts = materials.conflicts(data.materials, source);
    const choice = conflicts.length ? await askMaterialCopies(conflicts, source, 'Garder les miens') : 'other';
    if (!choice) return false;
    const { ids, added } = materials.importFrom(data.materials, source, choice === 'copy');
    const projectDefault = defaultMaterialOf(data, pieces);
    for (const { cut } of pieces) {
      if (!cut) continue;
      if (cut.materialId) {
        cut.materialId = ids.get(cut.materialId) || cut.materialId;
      } else if (projectDefault) {
        // Pièce au matériau par défaut : celui du projet, qui n'est pas forcément le nôtre
        const id = ids.get(projectDefault) || projectDefault;
        if (id !== materials.defaultId && materials.get(id)) cut.materialId = id;
      }
    }
    if (added.length) toast(`Ajouté à tes matériaux : ${added.join(', ')}.`, 'ok', ERROR_TOAST_MS);
    return true;
  }

  /**
   * Matériau par défaut de l'auteur du projet, ou null si on ne peut pas le savoir. Avant la 1.10.0 il
   * n'était pas noté : c'est alors le seul matériau du projet qu'aucune pièce ne désigne.
   */
  function defaultMaterialOf(data, pieces) {
    if (data.defaultMaterialId) return data.defaultMaterialId;
    const named = new Set(pieces.map((piece) => piece.cut && piece.cut.materialId));
    const others = (Array.isArray(data.materials) ? data.materials : []).filter((m) => m && !named.has(m.id));
    return others.length === 1 ? others[0].id : null;
  }

  /**
   * Ouvre un fichier .foam (aussi utilisé par le glisser-déposer).
   * handle : accès au fichier pour le réécrire ensuite ; confirmed : l'abandon des modifications en
   * cours a déjà été confirmé.
   */
  async function openFile(file, handle = null, confirmed = false) {
    if (!confirmed && !(await confirmDiscard())) return;
    try {
      const project = await busy(`Ouverture de ${file.name}…`, async () => decodeProject(await file.arrayBuffer()));
      const { pieces, groups, blocks } = rebuildContents(project);
      if (!(await importMaterials(project.data || {}, pieces, nameFromFile(file.name)))) return;
      store.load(pieces, groups, blocks);
      Object.assign(state, { name: nameFromFile(file.name) || project.name, handle, data: project.data || {} });
      state.savedRevision = state.revision;
      refresh();
      viewer.setCameraState(project.view, getBounds());
      toast(`${file.name} : ${pieces.length} pièce(s).`);
    } catch (e) {
      console.error(e);
      toast(`Ouverture de ${file.name} impossible : ${e.message}`, 'error', ERROR_TOAST_MS);
    }
  }

  /**
   * Ajoute au projet ouvert des pièces d'un autre projet (bibliothèque) : ce sont des copies, avec leurs
   * groupes, leurs réglages et leurs matériaux. Elles sont posées à côté des pièces déjà là (le long de X).
   * @param {object} other  projet lu par decodeProject
   * @param {number[]|null} indices  rangs des pièces à reprendre ; null : tout le projet
   * @param {string} source  nom du projet d'origine (copies de matériaux, historique)
   * @returns {Promise<number>}  nombre de pièces ajoutées (0 si l'utilisateur a annulé)
   */
  async function insertProject(other, indices, source) {
    const ranks = other.pieces.map((_, i) => i).filter((i) => !indices || indices.includes(i));
    let chosen = ranks.map((i) => other.pieces[i]);
    if (!chosen.length) return 0;
    chosen = chosen.map((piece) => ({ ...piece, cut: piece.cut ? structuredClone(piece.cut) : null }));
    if (!(await importMaterials(other.data || {}, chosen, source))) return 0;

    // Blocs communs : nouvel identifiant, sinon deux copies du même objet partageraient leur bloc
    const sharedIds = new Map();
    for (const { cut } of chosen) {
      const shared = cut && cut.block && cut.block.shared;
      if (!shared) continue;
      if (!sharedIds.has(shared)) sharedIds.set(shared, 'b' + Date.now().toString(36) + sharedIds.size);
      cut.block.shared = sharedIds.get(shared);
    }

    if (store.pieces.length) {
      const here = selectionBounds(store.pieces);
      const there = selectionBounds(chosen);
      const gap = Math.max(20, there.size[0] * 0.1);
      chosen = transformPieces(chosen, translationMatrix([here.max[0] + gap - there.min[0], 0, 0]));
    }

    const usedGroups = new Set(chosen.map((piece) => piece.groupId));
    const newGroups = [];
    const newGroupIds = new Map();
    for (const savedGroup of other.groups) {
      if (!usedGroups.has(savedGroup.id)) continue;
      const existing = [...store.groups, ...newGroups];
      const taken = (name) => existing.some((group) => group.name === name);
      let name = savedGroup.name;
      for (let n = 2; taken(name); n++) name = `${savedGroup.name} (${n})`;
      const group = makeGroup({ ...savedGroup, name }, existing);
      newGroups.push(group);
      newGroupIds.set(savedGroup.id, group.id);
    }
    const pieces = chosen.map((piece) => makePiece({
      ...piece,
      groupId: newGroupIds.has(piece.groupId) ? newGroupIds.get(piece.groupId) : null,
    }));
    // Blocs de plusieurs pièces : repris avec les pièces choisies (nouvel identifiant, nom libre)
    const ids = [];
    ranks.forEach((rank, k) => { ids[rank] = pieces[k].id; });
    const blocks = decodeBlocks(other.blocks || [], ids).map((block, k) => ({
      ...block,
      id: 'k' + Date.now().toString(36) + k,
      name: store.blocks.some((b) => b.name === block.name) ? `${block.name} (${source})` : block.name,
    }));
    store.addPieces(pieces, `Bibliothèque : ${source}`, newGroups, blocks);
    viewer.fit(getBounds());
    return pieces.length;
  }

  newBtn.addEventListener('click', newProject);
  openBtn.addEventListener('click', open);
  saveBtn.addEventListener('click', (e) => save(e.shiftKey));

  // Raccourcis clavier, sauf quand une fenêtre modale est ouverte.
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || document.querySelector('#modal-root > *')) return;
    const key = e.key.toLowerCase();
    if (key === 's') {
      e.preventDefault();
      save(e.shiftKey);
    } else if (key === 'o') {
      e.preventDefault();
      open();
    }
  });

  window.addEventListener('beforeunload', (e) => {
    if (hasUnsavedWork()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  refresh();
  return {
    openFile,
    save,
    currentBlob,
    insertProject,
    confirmDiscard,
    newProject,
    get state() {
      return state;
    },
  };
}
