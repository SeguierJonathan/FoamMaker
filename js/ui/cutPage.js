// Page « Découpe » : choix de la machine et de ce qu'on coupe (une pièce seule, ou un bloc de plusieurs
// pièces rangé dans la page Mise en bloc), réglages de coupe (panneau de droite) et vue 3D du bloc de
// mousse posé sur la machine.
//
// Le panneau de réglages est découpé en sections, une fonction par section :
//   - cutSections.js     : en-tête, matériau, broche rotative, bloc, placement, clés d'aile, vérifications…
//   - cutPathSections.js : trajectoire du fil, rotation de l'aile à plat, points de synchronisation
//   - cutScene.js        : contenu de la vue 3D (bloc, pièce, tracé de la coupe)
import * as THREE from 'three';
import { h, icon, fmt } from './dom.js';
import { createDeferredQueue, deferredDot } from './deferred.js';
import { perfTime } from '../core/perfLog.js';
import { Viewer } from '../viewer/viewer.js';
import { store } from '../core/store.js';
import { machines } from '../machine/machineStore.js';
import { MachineModel } from '../machine/machineModel.js';
import { machineSummary } from '../machine/machine.js';
import { materials } from '../cut/materials.js';
import { computePath } from '../cut/path.js';
import { current } from '../cut/current.js';
import { cutSettings, layoutJob, worstLevel } from '../cut/job.js';
import { itemById, layoutItem, itemPath, isBlock, cutItems } from '../cut/items.js';
import { blockSettings } from '../cut/blocks.js';
import {
  headerSection, materialSection, spindleSection, blockSection, placementSection, sparSection,
  simulateCard, checksSection, groupApplyCard, resetCard, emptyCard, toolSection, numberField,
} from './cutSections.js';
import {
  pathSection, rotaryPathSection, syncSection, arcField, entrySection, blockEntrySection,
} from './cutPathSections.js';
import { clearScene, addPieceToScene } from './cutScene.js';

/**
 * Construit la page « Découpe ».
 *
 * @param {object} options
 * @param {HTMLElement} options.machineEl  carte « Machine » (choix de la machine)
 * @param {HTMLElement} options.listEl     liste des pièces
 * @param {HTMLElement} options.toolsEl    panneau des réglages de la pièce choisie
 * @param {HTMLElement} options.viewEl     conteneur de la vue 3D
 * @param {Function} options.onManageMachines  ouvre la page Machine
 * @param {Function} options.onSimulate        ouvre la simulation
 * @param {Function} [options.onEditBlock]     ouvre Préparation sur le bloc de la pièce (reçoit son id)
 * @param {Function} [options.onNest]          ouvre la page Mise en bloc sur un bloc (reçoit son id) : rangement des pièces
 * @returns {{ open: Function, viewer: Viewer, setView: Function }}
 */
export function createCutPage({ machineEl, listEl, toolsEl, viewEl, onManageMachines, onSimulate, onEditBlock, onNest }) {
  const viewer = new Viewer(viewEl);
  let model = null;      // modèle 3D de la machine affichée
  let modelFor = null;   // identifiant + date de la machine affichée
  const scene = new THREE.Group(); // bloc, pièce et tracés : vidé et reconstruit à chaque changement
  viewer.scene.add(scene);
  let fitted = false;    // la vue a déjà été cadrée sur la machine

  const machine = () => machines.current;
  /** Pièce ou bloc choisi (voir cut/items.js). */
  const piece = () => itemById(current.id);

  // ---------------------------------------------------------------- machine

  /** Carte « Machine » : liste déroulante des machines, bouton « Gérer », résumé de la machine. */
  function renderMachine() {
    machineEl.innerHTML = '';
    const currentMachine = machine();
    const options = machines.machines.map((item) => h('option', {
      value: item.id,
      selected: currentMachine && item.id === currentMachine.id,
    }, item.name));
    const select = h('select', {}, ...options);
    select.addEventListener('change', () => machines.setCurrent(select.value));
    const manageButton = h('button', {
      class: 'btn',
      onclick: onManageMachines,
      title: 'Créer ou modifier une machine',
    }, 'Gérer');
    machineEl.append(h('h2', {}, 'Machine'));
    if (currentMachine) {
      machineEl.append(
        h('div', { class: 'row gap' }, h('div', { class: 'grow' }, select), manageButton),
        h('div', { class: 'p-sub' }, machineSummary(currentMachine)),
      );
    } else {
      machineEl.append(h('button', { class: 'btn primary block', onclick: onManageMachines }, 'Créer ma machine'));
    }
  }

  /** Remplace le modèle 3D de la machine quand la machine courante a changé (ou a été modifiée). */
  async function syncModel() {
    const currentMachine = machine();
    const key = currentMachine ? currentMachine.id + (currentMachine.updatedAt || '') : null;
    if (key === modelFor) return;
    modelFor = key;
    if (model) {
      viewer.scene.remove(model.root);
      model.dispose();
      model = null;
    }
    if (!currentMachine) return;
    model = new MachineModel(currentMachine);
    viewer.scene.add(model.root);
    await model.ready;
    fitted = false;
    perfTime('scène 3D de la page', renderScene);
  }

  // ---------------------------------------------------------------- liste des pièces
  const statusQueue = createDeferredQueue();

  /** Ligne d'une pièce : pastille de couleur, nom, état des réglages et pastille de placement. */
  function pieceRow(item, indent) {
    const currentMachine = machine();
    // État de chaque pièce (placement sur la machine) : calculé après l'affichage de la page
    const status = currentMachine
      ? deferredDot(statusQueue, h, () => worstLevel(layoutItem(item, currentMachine).checks))
      : '';
    const row = h('li', { class: 'piece' + (indent ? ' indent' : '') + (item.id === current.id ? ' sel' : '') },
      h('span', { class: 'swatch', style: { background: item.color } }),
      h('div', { class: 'p-text' },
        h('div', { class: 'p-name' }, item.name),
        h('div', { class: 'p-sub' }, isBlock(item)
          ? `bloc de ${item.members.length} pièce${item.members.length > 1 ? 's' : ''}`
          : item.cut ? 'réglée' : 'réglages par défaut')),
      status);
    row.addEventListener('click', () => {
      current.id = item.id;
      renderAll(); // la vue ne bouge pas
    });
    return row;
  }

  /**
   * Liste : les blocs de plusieurs pièces d'abord (leurs pièces se coupent avec eux et ne sont pas
   * proposées seules), puis les pièces rangées par groupe, puis « Sans groupe ».
   */
  function renderList() {
    listEl.innerHTML = '';
    statusQueue.reset();
    if (!store.pieces.length) {
      listEl.append(h('li', { class: 'list-empty' },
        'Aucune pièce : prépare d\'abord ton modèle dans la section 1.'));
      return;
    }
    const { blocks, pieces: free } = cutItems();
    if (blocks.length) {
      listEl.append(h('li', { class: 'group-row static' },
        h('span', { class: 'g-swatch empty' }),
        h('span', { class: 'g-name' }, 'Blocs'),
        h('span', { class: 'g-count' }, blocks.length)));
      for (const item of blocks) listEl.append(pieceRow(item, true));
    }
    const freeIds = new Set(free.map((item) => item.id));
    for (const group of store.groups) {
      const pieces = store.piecesOfGroup(group.id).filter((item) => freeIds.has(item.id));
      if (!pieces.length) continue;
      listEl.append(h('li', { class: 'group-row static' },
        h('span', { class: 'g-swatch', style: { background: group.color } }),
        h('span', { class: 'g-name' }, group.name),
        h('span', { class: 'g-count' }, pieces.length)));
      for (const item of pieces) listEl.append(pieceRow(item, true));
    }
    const loose = free.filter((item) => item.groupId === null);
    if (loose.length && (store.groups.length || blocks.length)) {
      listEl.append(h('li', { class: 'group-row static loose' },
        h('span', { class: 'g-swatch empty' }),
        h('span', { class: 'g-name' }, 'Sans groupe'),
        h('span', { class: 'g-count' }, loose.length)));
    }
    for (const item of loose) listEl.append(pieceRow(item, store.groups.length > 0 || blocks.length > 0));
  }

  // ---------------------------------------------------------------- réglages

  /**
   * Modifie les réglages de coupe de la pièce courante : `mutator` reçoit une copie des réglages et la
   * modifie en place. `label` : nom de l'action dans l'historique ; `key` : les modifications
   * successives de même clé (saisie d'un nombre chiffre par chiffre) sont regroupées en une seule.
   */
  function update(mutator, label, key) {
    const target = piece();
    const cut = structuredClone(cutSettings(target));
    mutator(cut);
    store.updatePiece(target.id, { cut }, label, key ? `cut:${target.id}:${key}` : null);
  }

  /** Reconstruit le panneau de réglages en gardant le champ en cours de saisie. */
  function renderTools() {
    // Le panneau est reconstruit à chaque modification : on garde le champ en cours de saisie
    // (focus et texte exact, ex. « 12. » ou « - ») pour pouvoir taper plusieurs chiffres.
    const active = document.activeElement;
    let keep = null;
    if (active && active.tagName === 'INPUT' && toolsEl.contains(active)) {
      keep = {
        index: [...toolsEl.querySelectorAll('input')].indexOf(active),
        type: active.type,
        value: active.value,
      };
    }
    buildTools();
    if (keep) {
      const input = toolsEl.querySelectorAll('input')[keep.index];
      if (input && input.type === keep.type) {
        input.focus();
        // Réécrire la valeur après le focus place le curseur à la fin (les champs numériques
        // n'acceptent pas setSelectionRange)
        if (input.type !== 'checkbox') {
          input.value = '';
          input.value = keep.value;
        }
      }
    }
  }

  /** Construit le panneau de réglages de la pièce courante, section par section. */
  function buildTools() {
    toolsEl.innerHTML = '';
    const target = piece();
    const currentMachine = machine();
    if (!target) {
      toolsEl.append(emptyCard('Choisis une pièce dans la liste.'));
      return;
    }
    if (!currentMachine) {
      toolsEl.append(emptyCard('Aucune machine : crée-la dans la page Machine.'));
      return;
    }
    // Bloc de plusieurs pièces (rangé dans la page Mise en bloc) : ses propres réglages de coupe
    if (isBlock(target)) {
      buildBlockTools(target, currentMachine);
      return;
    }
    const job = layoutJob(target, currentMachine);
    // Tout ce dont les sections ont besoin ; `path` est ajouté plus bas, une fois calculé
    const ctx = {
      piece: target,
      machine: currentMachine,
      job,
      cut: job.cut,
      group: store.group(target.groupId),
      path: null,
      update,
      renderTools,
      onEditBlock,
      onSimulate,
    };
    const rotary = job.rotary;

    toolsEl.append(headerSection(ctx));
    toolsEl.append(materialSection(ctx));
    // Broche rotative (machine 5 axes) : activée pièce par pièce, sinon coupe normale sur la table
    if (currentMachine.type === '5axes') toolsEl.append(spindleSection(ctx));
    toolsEl.append(blockSection(ctx));
    if (!rotary) toolsEl.append(placementSection(ctx));

    ctx.path = computePath(job, currentMachine, target.mesh);
    toolsEl.append(sparSection(ctx));
    toolsEl.append(rotary ? rotaryPathSection(ctx) : pathSection(ctx));
    if (!rotary) {
      const entry = entrySection(ctx);
      if (entry) toolsEl.append(entry);
    }
    // Points de synchronisation (4 axes) : tronçons de fuselage, couples de formes différentes
    if (!rotary && ctx.path.ends && currentMachine.type !== '2axes') toolsEl.append(syncSection(ctx));
    toolsEl.append(simulateCard(ctx));
    toolsEl.append(checksSection(ctx));
    if (ctx.group && store.piecesOfGroup(ctx.group.id).length > 1) toolsEl.append(groupApplyCard(ctx));
    if (target.cut) toolsEl.append(resetCard(ctx));
  }

  /**
   * Modifie un bloc de plusieurs pièces : `mutator` reçoit une copie du bloc, dont les réglages de coupe
   * (matériau, placement, trajectoire) sont à la racine.
   */
  function updateBlock(target, mutator, label, key) {
    const next = structuredClone(target);
    next.place = next.place || {};
    mutator(next);
    store.updateBlock(next, label, key ? `nest:${target.id}:${key}` : null);
  }

  /** Réglages de coupe d'un bloc : matériau, placement sur la table, trajectoire, vérifications. */
  function buildBlockTools(target, currentMachine) {
    const update = (mutator, label, key) => updateBlock(target, mutator, label, key);
    const settings = blockSettings(target);
    const rearrange = h('button', {
      class: 'btn',
      onclick: () => onNest && onNest(target.id),
      title: 'Pièces du bloc, taille, espace entre les pièces, ordre de coupe',
    }, icon('layers'), 'Modifier la mise en bloc');
    if (!target.members.length) {
      toolsEl.append(h('section', { class: 'card' }, h('h2', {}, target.name),
        h('p', { class: 'hint' }, 'Bloc vide : range d’abord des pièces dedans (page Mise en bloc).'), rearrange));
      return;
    }
    const job = layoutItem(target, currentMachine);
    const [depth, length, height] = job.block.size;
    const count = target.members.length;
    toolsEl.append(h('div', { class: 'tool-head' },
      h('div', { class: 'title' }, target.name),
      h('div', { class: 'dims' }, `Bloc ${fmt(length)} × ${fmt(depth)} × ${fmt(height)} mm (fil × profondeur × hauteur)`),
      h('div', { class: 'p-sub' }, `${count} pièce${count > 1 ? 's' : ''} coupée${count > 1 ? 's' : ''} à la suite`),
      rearrange));
    toolsEl.append(materialSection({ cut: settings, update }));
    toolsEl.append(placementSection({ machine: currentMachine, cut: settings, job, update }));
    const path = itemPath(target, job, currentMachine);
    toolsEl.append(toolSection('Trajectoire', 'flame',
      numberField('Distance d’entrée', settings.lead, (v) => update((next) => { next.lead = Math.max(2, v); }, 'Trajectoire', 'lead'),
        { hint: 'Le fil part de devant le bloc, à cette distance' }),
      arcField(settings.arc, (v) => update((next) => { next.arc = v; }, 'Trajectoire', 'arc')),
      h('p', { class: 'hint small' }, 'Le fil entre par l’avant, passe entre les pièces (dans l’espace laissé entre elles) jusqu’au-dessus de chacune, en fait le tour, clés d’aile comprises, puis repart par le même chemin. Dans un bloc, l’arc est limité par l’espace entre les pièces.')));
    const entry = blockEntrySection({ block: target, path, renderTools });
    if (entry) toolsEl.append(entry);
    toolsEl.append(simulateCard({ path, onSimulate }));
    toolsEl.append(checksSection({ job, path }));
  }

  // ---------------------------------------------------------------- scène : bloc + pièce

  /** Reconstruit la vue 3D : bloc de mousse, pièce et tracé de la coupe de la pièce courante. */
  function renderScene() {
    clearScene(scene);
    const target = piece();
    const currentMachine = machine();
    if (!currentMachine) return;
    if (model) model.setSpindleMounted(false);
    if (target && !(isBlock(target) && !target.members.length)) addPieceToScene(scene, { piece: target, machine: currentMachine, model });
    if (!fitted && model) {
      viewer.setView('iso', model.bounds());
      fitted = true;
    }
  }

  /** Redessine toute la page (carte machine, liste, réglages, vue 3D). */
  function renderAll() {
    // Pièce rangée dans un bloc (choisie dans Préparation) : c'est le bloc qu'on coupe
    const nest = store.get(current.id) && store.blockOf(current.id);
    if (nest) current.id = nest.id;
    if (!piece() && store.pieces.length) {
      const { blocks, pieces } = cutItems();
      current.id = (pieces[0] || blocks[0] || store.pieces[0]).id;
    }
    renderMachine();
    renderList();
    renderTools();
    perfTime('scène 3D de la page', renderScene);
  }

  // La page ne se redessine que si elle est affichée (offsetParent est nul quand elle est masquée)
  store.addEventListener('change', () => {
    if (viewEl.offsetParent) renderAll();
  });
  materials.addEventListener('change', () => {
    if (viewEl.offsetParent) renderAll();
  });
  machines.addEventListener('change', async () => {
    if (viewEl.offsetParent) {
      await syncModel();
      renderAll();
    }
  });

  /** À appeler quand la page devient visible. */
  async function open() {
    await machines.ready;
    await syncModel();
    renderAll();
  }

  /** Vues : iso / face / dessus / droite sur la machine entière, « bloc » cadre le bloc de mousse. */
  function setView(name) {
    if (!model) return;
    const target = piece();
    if (name === 'bloc' && target) {
      const block = layoutItem(target, machine()).block;
      const bounds = {
        min: block.min,
        max: block.max,
        size: block.size,
        center: block.min.map((v, k) => v + block.size[k] / 2),
      };
      viewer.setView('iso', bounds, model.bounds()); // grille à la taille de la machine
      return;
    }
    viewer.setView(name, model.bounds());
  }

  return { open, viewer, setView };
}
