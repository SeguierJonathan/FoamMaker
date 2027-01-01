// Panneau de droite : outils de préparation appliqués à la sélection.
//
// Ce fichier assemble le panneau (en-tête de la sélection, outils dépliables, aperçu dans la vue 3D) ;
// chaque outil a son module toolsPanel<Outil>.js, et l'état commun est dans toolsPanelShared.js.
import { h, icon, dimsText } from './dom.js';
import { store } from '../core/store.js';
import * as ops from '../core/operations.js';
import { newGroupFromSelection } from './piecesPanel.js';
import { params } from './toolsPanelShared.js';
import { cutBody, cutPreviewPlanes } from './toolsPanelCut.js';
import { divideBody, dividePreviewPlanes } from './toolsPanelDivide.js';
import { sparBody, sparTubes } from './toolsPanelSpar.js';
import { blockBody, blockPreview } from './toolsPanelBlock.js';
import { entryBody, entryMarkers, stopEntryPick } from './toolsPanelEntry.js';
import { arrangeBody } from './toolsPanelArrange.js';
import { organizeBody } from './toolsPanelOrganize.js';
import { openLoftDialog } from './loftDialog.js';

/** Les plans d'aperçu dépassent de la sélection : côté = plus grande dimension × facteur + marge (mm). */
const PLANE_SIZE_FACTOR = 1.25;
const PLANE_SIZE_MARGIN = 10;

/**
 * Construit le panneau d'outils dans `root` et le tient à jour avec le projet et la sélection.
 * @param root   élément qui reçoit le panneau
 * @param viewer vue 3D (aperçu des plans de coupe, des blocs et des clés d'aile)
 * @returns { render(), openTool(id) }
 */
export function createToolsPanel(root, viewer) {
  // Signature de la sélection affichée : tant qu'elle ne change pas, seul l'aperçu est redessiné
  let lastKey = '';

  function render() {
    const selection = store.selected();
    const key = selection.map((piece) => piece.id + ':' + piece.mesh.positions.length).join(',');
    if (key === lastKey && root.childElementCount) {
      updatePreview();
      return;
    }
    lastKey = key;
    // Le panneau est reconstruit à chaque modification : on garde le champ en cours de saisie (focus, texte exact)
    const focused = focusedInput();
    build(selection);
    if (focused) restoreFocus(focused);
  }

  /** Champ du panneau en cours de saisie : { index parmi les champs, type, value }, ou null. */
  function focusedInput() {
    const active = document.activeElement;
    if (!active || active.tagName !== 'INPUT' || !root.contains(active)) return null;
    return {
      index: [...root.querySelectorAll('input')].indexOf(active),
      type: active.type,
      value: active.value,
    };
  }

  /** Rend le focus (et le texte tel qu'il était tapé) au champ de même rang du panneau reconstruit. */
  function restoreFocus(focused) {
    const input = root.querySelectorAll('input')[focused.index];
    if (!input || input.type !== focused.type) return;
    input.focus();
    if (input.type !== 'checkbox') {
      // le champ est vidé avant d'être rempli, pour retrouver exactement le texte tapé
      input.value = '';
      input.value = focused.value;
    }
  }

  /** Force la reconstruction complète du panneau. */
  function rebuild() {
    lastKey = '';
    render();
  }

  const panel = { viewer, updatePreview, rebuild };

  function build(selection) {
    root.innerHTML = '';
    viewer.clearPlanes();

    if (!selection.length) {
      stopEntryPick();
      viewer.setTubes(sparTubes());
      viewer.setMarkers(entryMarkers());
      root.append(emptyCard());
      return;
    }

    const bounds = ops.selectionBounds(selection);
    root.append(selectionHeader(selection, bounds));
    root.append(
      tool('cut', 'slice', 'Couper par un plan', cutBody(selection, bounds, panel)),
      tool('divide', 'split', 'Diviser en tronçons', divideBody(selection, bounds, panel)),
      tool('spar', 'wing', 'Clé d’aile (tube de carbone)', sparBody(selection, bounds, panel)),
      tool('entry', 'target', 'Point d’entrée du fil', entryBody(selection, panel)),
      tool('block', 'box', 'Bloc de matière', blockBody(selection)),
      tool('arrange', 'rotate', 'Orientation', arrangeBody(selection, bounds, panel)),
      tool('organize', 'layers', 'Organiser', organizeBody(selection)),
    );
    updatePreview();
  }

  /** Volet dépliable d'un outil ; un seul outil est ouvert à la fois (params.open). */
  function tool(id, iconName, label, body) {
    const details = h('details', { class: 'tool', open: params.open === id },
      h('summary', {}, icon(iconName), label),
      h('div', { class: 'tool-body' }, body));
    details.addEventListener('toggle', () => {
      // L'événement arrive en différé : si le panneau a été reconstruit entre-temps, ce volet n'est
      // plus affiché et ne doit pas refermer ceux du nouveau panneau.
      if (!details.isConnected) return;
      if (details.open) {
        params.open = id;
        root.querySelectorAll('details.tool').forEach((other) => {
          if (other !== details) other.open = false;
        });
      } else if (params.open === id) {
        params.open = null;
      }
      if (params.open !== 'entry') stopEntryPick();
      updatePreview();
    });
    return details;
  }

  /** Aperçu dans la vue 3D : clés d'aile, et plans de coupe ou blocs selon l'outil ouvert. */
  function updatePreview() {
    const selection = store.selected();
    viewer.clearPlanes();
    viewer.setTubes(sparTubes());
    viewer.setMarkers(entryMarkers());
    if (!selection.length) return;
    const bounds = ops.selectionBounds(selection);
    const planeSize = Math.max(...bounds.size) * PLANE_SIZE_FACTOR + PLANE_SIZE_MARGIN;
    if (params.open === 'cut') {
      const planes = cutPreviewPlanes(bounds, planeSize);
      if (planes) viewer.showPlanes(planes);
    } else if (params.open === 'divide') {
      viewer.showPlanes(dividePreviewPlanes(bounds, planeSize));
    } else if (params.open === 'block') {
      viewer.showBlocks(blockPreview(selection));
    }
  }

  /** Ouvre un outil (ex. « block » depuis la page Découpe). */
  function openTool(id) {
    params.open = id;
    rebuild();
  }

  store.addEventListener('change', rebuild);
  store.addEventListener('selection', () => {
    stopEntryPick(); // le point choisi irait à l'ancienne sélection
    render();
  });
  render();
  return { render, openTool };
}

/** Carte affichée quand rien n'est sélectionné. */
function emptyCard() {
  return h('div', { class: 'card' },
    h('h2', {}, 'Outils'),
    h('p', { class: 'hint' }, store.pieces.length
      ? 'Sélectionne une ou plusieurs pièces dans la liste ou dans la vue 3D (Ctrl / Maj pour en ajouter).'
      : 'Commence par importer un modèle STEP, ou crée un volume à partir de profils DXF / DWG.'),
  );
}

/** En-tête du panneau : nom ou nombre de pièces, dimensions, avertissement « volume ouvert », groupe. */
function selectionHeader(selection, bounds) {
  const title = selection.length === 1 ? selection[0].name : `${selection.length} pièces sélectionnées`;
  const openPieces = selection.filter((piece) => !ops.isClosed(piece.mesh));
  const subject = openPieces.length === 1 && selection.length === 1
    ? 'Ce volume n\'est'
    : openPieces.length + ' volume(s) ne sont';
  return h('div', { class: 'tool-head' },
    h('div', { class: 'title', title }, title),
    h('div', { class: 'dims' }, dimsText(bounds)),
    openPieces.length
      ? h('div', { class: 'warn' }, `⚠ ${subject} pas fermé(s) : les faces de coupe risquent d'être incomplètes.`)
      : null,
    groupField(selection),
    selection.length === 1 && selection[0].loft ? loftButton(selection[0]) : null,
  );
}

/** Volume créé depuis des profils : rouvre la fenêtre des profils pour changer une corde, la longueur… */
function loftButton(piece) {
  return h('button', {
    class: 'btn block',
    title: 'Rouvre la fenêtre « Profils → 3D » avec les profils et les réglages de ce volume',
    onclick: () => openLoftDialog(null, piece),
  }, icon('wing'), 'Modifier les profils (cordes, longueur…)');
}

/** Sélecteur « Groupe » de la sélection : ranger, retirer, ou créer un nouveau groupe. */
function groupField(selection) {
  const ids = selection.map((piece) => piece.id);
  const groupIds = new Set(selection.map((piece) => piece.groupId));
  // 'mixed' : pièces de groupes différents ; 'null' : sans groupe ; sinon l'identifiant du groupe commun
  const current = groupIds.size === 1 ? String([...groupIds][0]) : 'mixed';
  const select = h('select', { title: 'Groupe de la sélection' },
    current === 'mixed'
      ? h('option', { value: 'mixed', selected: true, disabled: true }, 'Plusieurs groupes')
      : null,
    h('option', { value: 'null', selected: current === 'null' }, '— Sans groupe —'),
    ...store.groups.map((group) => (
      h('option', { value: String(group.id), selected: current === String(group.id) }, group.name)
    )),
    h('option', { value: 'new' }, '+ Nouveau groupe…'),
  );
  select.addEventListener('change', async () => {
    if (select.value === 'new') {
      const created = await newGroupFromSelection();
      if (!created) select.value = current; // annulé : le sélecteur revient à sa valeur
      return;
    }
    store.assignGroup(ids, select.value === 'null' ? null : Number(select.value));
  });
  const group = current !== 'mixed' && current !== 'null' ? store.group(Number(current)) : null;
  return h('div', { class: 'group-field' },
    h('span', { class: 'g-swatch' + (group ? '' : ' empty'), style: group ? { background: group.color } : {} }),
    select);
}
