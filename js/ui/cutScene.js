// Page « Découpe » : contenu de la vue 3D pour la pièce choisie — bloc de mousse translucide, pièce,
// tracé de la coupe sur les deux faces, clés d'aile et mouvements des chariots.
// Repère de la vue : x = X machine, y = le long du fil, z = hauteur.
import * as THREE from 'three';
import { store } from '../core/store.js';
import { materials } from '../cut/materials.js';
import { worstLevel } from '../cut/job.js';
import { layoutItem, itemPath, isBlock } from '../cut/items.js';
import { sparMeshes } from './sparView.js';

const ACCENT = '#f26b0f';            // couleur d'une pièce sans couleur propre
const CUT_COLOR = '#ff3b1f';         // tracé de la coupe et fil
const CARRIAGE_COLOR = '#8a929e';    // mouvements des points d'attache du fil
const CARRIAGE_OPACITY = 0.6;
/** Couleur des arêtes du bloc selon le pire résultat des vérifications de placement. */
const BLOCK_EDGE_COLOR = { error: '#d6364f', warn: '#c49a00', ok: '#2f6fdb' };
const BLOCK_OPACITY = 0.35;
/** Le tracé est dessiné 1 mm hors de la pièce, pour rester visible. */
const TRACE_OFFSET = 1;
const BLOCK_RENDER_ORDER = 5;
const TRACE_RENDER_ORDER = 6;

/** Vide la scène en libérant les géométries. */
export function clearScene(scene) {
  for (const object of [...scene.children]) {
    scene.remove(object);
    object.traverse((child) => {
      // pas de material.dispose() : three.js effacerait le shader et le recompilerait (plusieurs
      // secondes sur certaines cartes)
      if (child.geometry) child.geometry.dispose();
    });
  }
}

/**
 * Ajoute à la scène le bloc, la pièce et le tracé de la coupe, et place le fil du modèle de la
 * machine au point de départ de la coupe.
 *
 * @param {THREE.Group} scene
 * @param {object} context
 * @param {object} context.piece    pièce ou bloc de plusieurs pièces (cut/items.js) à afficher
 * @param {object} context.machine  machine courante
 * @param {object|null} context.model  modèle 3D de la machine (MachineModel), s'il est chargé
 */
export function addPieceToScene(scene, { piece, machine, model }) {
  const job = layoutItem(piece, machine);
  if (model && job.rotary) model.setSpindleMounted(true);
  const { block, edges } = blockMeshes(job);
  scene.add(pieceMesh(job, piece), block, edges);

  // Trajectoire : profils suivis sur les deux faces de la pièce + mouvements des chariots
  const path = itemPath(piece, job, machine);
  if (!path.frames.length) return;
  addCutTraces(scene, job, path);
  for (const mesh of sparMeshes(path.holes, path.faces.wA, path.faces.wB)) scene.add(mesh);
  // Mouvements des points d'attache du fil (côté chariots)
  addLine(scene, path.frames.map((f) => new THREE.Vector3(f.L.x, 0, f.L.y)), CARRIAGE_COLOR, CARRIAGE_OPACITY);
  addLine(scene, path.frames.map((f) => new THREE.Vector3(f.R.x, machine.span, f.R.y)),
    CARRIAGE_COLOR, CARRIAGE_OPACITY);
  // Fil au point de départ de la coupe
  const start = path.frames[path.cutStart];
  if (model) {
    model.setPose({ x: start.L.x, y: start.L.y, u: start.R.x, v: start.R.y, a: 0 });
    model.wire.material.color.set(CUT_COLOR);
  }
}

/** Bloc de mousse translucide et ses arêtes (colorées selon les vérifications de placement). */
function blockMeshes(job) {
  const { min, size } = job.block;
  const geometry = new THREE.BoxGeometry(...size);
  const block = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    color: materials.resolve(job.cut.materialId).color,
    transparent: true,
    opacity: BLOCK_OPACITY,
    depthWrite: false,
    roughness: 0.9,
  }));
  block.position.set(...min.map((v, k) => v + size[k] / 2));
  const level = worstLevel(job.checks);
  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(geometry),
    new THREE.LineBasicMaterial({ color: BLOCK_EDGE_COLOR[level] || BLOCK_EDGE_COLOR.ok }),
  );
  edges.position.copy(block.position);
  block.renderOrder = BLOCK_RENDER_ORDER;
  return { block, edges };
}

/** Maillage de la pièce orientée et placée, à facettes (normales par triangle). */
function pieceMesh(job, piece) {
  const indexed = new THREE.BufferGeometry();
  indexed.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(job.mesh.positions), 3));
  indexed.setIndex(new THREE.BufferAttribute(job.mesh.indices, 1));
  indexed.computeVertexNormals();
  const mesh = new THREE.Mesh(indexed.toNonIndexed(), new THREE.MeshStandardMaterial({
    color: (isBlock(piece) ? piece : store.group(piece.groupId) || piece).color || ACCENT,
    roughness: 0.6,
    side: THREE.DoubleSide,
  }));
  mesh.geometry.computeVertexNormals();
  indexed.dispose();
  return mesh;
}

/** Ajoute une ligne brisée à la scène ; une ligne opaque reste visible à travers les objets. */
function addLine(scene, points, color, opacity = 1) {
  const geometry = new THREE.BufferGeometry().setFromPoints(points);
  const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({
    color,
    transparent: opacity < 1,
    opacity,
    depthTest: opacity === 1,
  }));
  scene.add(line);
  return line;
}

/**
 * Tracé de la coupe sur les faces de la pièce : un tracé par cycle de chauffe (trous, puis contour).
 * Sur la table, les deux faces (a : gauche, b : droite). En broche, seule la première passe est
 * tracée, sur le côté du bloc (les autres se voient en simulation).
 */
function addCutTraces(scene, job, path) {
  const faces = job.rotary
    ? [['a', path.faces.wA - TRACE_OFFSET]]
    : [['a', path.faces.wA - TRACE_OFFSET], ['b', path.faces.wB + TRACE_OFFSET]];
  const cuts = job.rotary ? [path.cuts[0]] : path.cuts;
  for (const [side, faceW] of faces) {
    const outward = side === 'a' ? -TRACE_OFFSET : TRACE_OFFSET;
    for (const [first, last] of cuts) {
      const points = path.frames.slice(first, last + 1).map((frame) => {
        const end = frame[side];
        // position le long du fil : celle du point s'il en a une, sinon celle de la face
        return new THREE.Vector3(end.x, end.w != null ? end.w + outward : faceW, end.y);
      });
      addLine(scene, points, CUT_COLOR).renderOrder = TRACE_RENDER_ORDER;
    }
  }
}
