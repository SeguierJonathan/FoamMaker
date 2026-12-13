// Outils 3D communs aux pages qui montrent la découpe sur le modèle de la machine
// (« Simulation & G-code » et « Commande ») : modèle de la machine, bloc de mousse, ménage de la scène.
// Repère de la vue : x = X machine, y = le long du fil, z = hauteur.
import * as THREE from 'three';
import { MachineModel } from '../machine/machineModel.js';

/** Fil chaud et tracé coupé. */
export const HOT_WIRE_COLOR = '#ff3b1f';
/** Fil froid (à vide, ou machine hors ligne). */
export const COLD_WIRE_COLOR = '#9aa0a6';
/** Arêtes du bloc de mousse. */
const BLOCK_EDGE_COLOR = '#7b8794';

/**
 * Garde le modèle 3D de la machine courante dans la scène du `viewer`.
 * @param {object} viewer  vue 3D de la page (Viewer)
 * @param {(model: MachineModel) => void} [onCreate]  appelé sur un modèle neuf, avant son ajout à la scène
 * @returns {{model: MachineModel|null, fitted: boolean, sync: (machine: object|null) => Promise<void>}}
 *   model : modèle affiché (null sans machine) ; fitted : faux tant que la vue n'a pas été cadrée sur ce
 *   modèle (la page le passe à vrai après son cadrage) ; sync : reconstruit le modèle si la machine a changé.
 */
export function createMachineModelSlot(viewer, onCreate) {
  let shownKey = null; // machine (et version de ses réglages) du modèle affiché

  const slot = { model: null, fitted: false, sync };

  async function sync(machine) {
    const key = machine ? machine.id + (machine.updatedAt || '') : null;
    if (key === shownKey) return;
    shownKey = key;
    if (slot.model) {
      viewer.scene.remove(slot.model.root);
      slot.model.dispose();
      slot.model = null;
    }
    if (!machine) return;
    slot.model = new MachineModel(machine);
    if (onCreate) onCreate(slot.model);
    viewer.scene.add(slot.model.root);
    await slot.model.ready;
    slot.fitted = false;
  }

  return slot;
}

/**
 * Vide un groupe et libère les géométries de ses objets.
 * Pas de material.dispose() : three.js effacerait le shader et le recompilerait
 * (plusieurs secondes sur certaines cartes).
 */
export function clearGroup(group) {
  for (const child of [...group.children]) {
    group.remove(child);
    child.traverse((object) => {
      if (object.geometry) object.geometry.dispose();
    });
  }
}

/** Centre d'un bloc { min, size } : [x, y, z]. */
export function blockCenter(block) {
  return block.min.map((v, axis) => v + block.size[axis] / 2);
}

/**
 * Bloc de mousse : volume translucide et ses arêtes.
 * @param {{min: number[], size: number[]}} block  bloc du travail (job.block)
 * @param {object} materialOptions  options du MeshStandardMaterial du volume (couleur, opacité…)
 * @returns {{mesh: THREE.Mesh, edges: THREE.LineSegments}}
 */
export function foamBlockMeshes(block, materialOptions) {
  const geometry = new THREE.BoxGeometry(...block.size);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial(materialOptions));
  mesh.position.set(...blockCenter(block));
  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(geometry),
    new THREE.LineBasicMaterial({ color: BLOCK_EDGE_COLOR }),
  );
  edges.position.copy(mesh.position);
  return { mesh, edges };
}
