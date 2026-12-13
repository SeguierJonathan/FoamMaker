// Outil « Organiser » du panneau de préparation : séparer, grouper, fusionner, exporter, supprimer.
import { h, icon, toast } from './dom.js';
import { store } from '../core/store.js';
import * as ops from '../core/operations.js';
import { meshToStl, downloadBlob, safeFileName } from '../io/stl.js';
import { runTask } from './toolsPanelShared.js';

/** Délai entre deux téléchargements STL, lancés l'un après l'autre (ms). */
const DOWNLOAD_INTERVAL_MS = 250;

/**
 * Contenu de l'outil : une liste de boutons, selon ce que la sélection permet.
 * @param selection pièces sélectionnées
 */
export function organizeBody(selection) {
  const selectedIds = () => selection.map((piece) => piece.id);
  const buttons = [separateButton(selection, selectedIds)];
  // « Grouper selon le fichier » : seulement s'il reste des pièces importées sans groupe
  if (selection.some((piece) => piece.groupId === null && piece.source)) {
    buttons.push(groupBySourceButton(selectedIds));
  }
  if (selection.length > 1) buttons.push(mergeButton(selection, selectedIds));
  buttons.push(exportStlButton(selection));

  const deleteButton = h('button', { class: 'btn block danger' }, icon('trash'), 'Supprimer');
  deleteButton.addEventListener('click', () => store.removePieces(selectedIds()));
  buttons.push(deleteButton);
  return buttons;
}

function separateButton(selection, selectedIds) {
  const button = h('button', { class: 'btn block' }, icon('scatter'), 'Séparer les parties disjointes');
  button.title = 'Crée une pièce pour chaque volume qui ne touche pas les autres';
  button.addEventListener('click', () => runTask('Séparation', async () => {
    const created = ops.separatePieces(selection);
    if (created.length === selection.length) {
      toast('Aucune partie disjointe trouvée.', 'warn');
      return;
    }
    store.replacePieces(selectedIds(), created, 'Séparation');
    toast(`${created.length} pièces après séparation.`);
  }));
  return button;
}

function groupBySourceButton(selectedIds) {
  const button = h('button', { class: 'btn block' }, icon('tree'), 'Grouper selon le fichier');
  button.title
    = 'Crée un groupe par sous-ensemble du fichier STEP (ex. AILE, FUSELAGE…), pour les pièces sans groupe';
  button.addEventListener('click', () => {
    const groupCount = store.groupBySource(selectedIds());
    if (groupCount) toast(`${groupCount} groupe(s) créé(s) ou complété(s).`, 'ok');
    else toast('Rien à grouper.', 'warn');
  });
  return button;
}

function mergeButton(selection, selectedIds) {
  const button = h('button', { class: 'btn block' }, icon('merge'), `Fusionner les ${selection.length} pièces`);
  button.addEventListener('click', () => runTask('Fusion', async () => {
    const merged = ops.mergePieces(selection);
    store.replacePieces(selectedIds(), [merged], 'Fusion');
    toast('Pièces fusionnées. Renomme-la par double-clic dans la liste.');
  }));
  return button;
}

function exportStlButton(selection) {
  const label = selection.length > 1 ? `Exporter ${selection.length} STL` : 'Exporter en STL';
  const button = h('button', { class: 'btn block' }, icon('download'), label);
  button.addEventListener('click', () => {
    selection.forEach((piece, index) => {
      const download = () => downloadBlob(meshToStl(piece.mesh, piece.name), safeFileName(piece.name) + '.stl');
      setTimeout(download, index * DOWNLOAD_INTERVAL_MS);
    });
  });
  return button;
}
