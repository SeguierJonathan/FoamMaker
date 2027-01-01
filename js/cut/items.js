// Ce qu'on coupe : une pièce seule (réglages de la page Découpe) ou un bloc de plusieurs pièces (page
// Mise en bloc). Les pages Simulation et Commande passent par ici pour traiter les deux de la même façon.
import { store } from '../core/store.js';
import { layoutJob } from './job.js';
import { computePath } from './path.js';
import { materials } from './materials.js';
import { isBlock, layoutBlock } from './blocks.js';
import { buildBlockPath } from './pathBlock.js';

export { isBlock };

/** Pièce ou bloc portant cet identifiant (les blocs ont un identifiant texte « k… »), ou null. */
export function itemById(id) {
  return store.get(id) || store.block(id) || null;
}

/** Bloc ou pièce posé sur la machine (même forme que layoutJob). */
export function layoutItem(item, machine) {
  return isBlock(item) ? layoutBlock(item, machine) : layoutJob(item, machine);
}

/** Trajectoires de blocs déjà calculées : bloc -> { key, result } (un bloc modifié est un nouvel objet). */
const blockPaths = new WeakMap();

/** Trajectoire du fil d'une pièce ou d'un bloc posé (layoutItem). */
export function itemPath(item, job, machine) {
  if (!isBlock(item)) return computePath(job, machine, item.mesh);
  const material = materials.resolve(job.cut.materialId);
  // Le bloc change si l'une de ses pièces change : leurs maillages font partie de la clé
  const key = JSON.stringify([machine.id, machine.updatedAt, material, job.block.min, job.order,
    job.cut.path, job.cut.gap, job.items.map((i) => [i.piece.id, i.rotation, i.x, i.y, i.w, i.piece.sync, i.piece.spars, i.piece.entry, i.piece.cut && i.piece.cut.sparAccess])]);
  const meshes = job.items.map((i) => i.piece.mesh);
  const hit = blockPaths.get(item);
  if (hit && hit.key === key && hit.meshes.every((mesh, k) => mesh === meshes[k])) return hit.result;
  const result = buildBlockPath(job, machine, material);
  blockPaths.set(item, { key, meshes, result });
  return result;
}

/** Ce que proposent les listes des pages Simulation et Commande : les blocs, puis les pièces hors bloc. */
export function cutItems() {
  const inBlock = new Set(store.blocks.flatMap((b) => b.members.map((m) => m.id)));
  return { blocks: store.blocks, pieces: store.pieces.filter((p) => !inBlock.has(p.id)) };
}