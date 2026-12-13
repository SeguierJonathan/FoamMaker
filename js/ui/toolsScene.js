// Vue 3D de la page « Outils » : le bloc brut, les plans de coupe du dressage et le trajet du fil.
// Repère de la scène : X = rail X, Y = le long du fil, Z = hauteur (le Y de la machine).
import * as THREE from 'three';

/** Couleur du fil chaud et de tout ce qui est coupé. */
export const CUT_COLOR = '#ff3b1f';
const BLOCK_EDGE_COLOR = '#7b8794';
const PATH_COLOR = '#8a929e';
/** Écart (mm) entre une face du bloc et le trajet dessiné devant elle, pour qu'il reste visible. */
const PATH_FACE_OFFSET = 1;

/** Vide un groupe de la scène en libérant les géométries. */
export function clearGroup(group) {
  for (const object of [...group.children]) {
    group.remove(object);
    object.traverse((child) => {
      // Pas de material.dispose() : three.js effacerait le shader et le recompilerait
      // (plusieurs secondes sur certaines cartes).
      if (child.geometry) child.geometry.dispose();
    });
  }
}

/** Bloc de mousse translucide et ses arêtes. block : résultat de placeBlock ({ min, max, size }). */
function addBlock(group, block, color) {
  const geometry = new THREE.BoxGeometry(...block.size);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    color,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
    roughness: 1,
  }));
  mesh.position.set(...block.min.map((v, k) => v + block.size[k] / 2));
  mesh.renderOrder = 4;
  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(geometry),
    new THREE.LineBasicMaterial({ color: BLOCK_EDGE_COLOR }),
  );
  edges.position.copy(mesh.position);
  group.add(mesh, edges);
}

/**
 * Rectangle translucide d'un plan de coupe du dressage, sur toute la longueur du bloc.
 * plane : { type: 'v', x } (coupe verticale) ou { y1, y2 } (hauteurs à l'avant et à l'arrière).
 */
function cutPlaneMesh(plane, block) {
  const w0 = block.min[1];
  const w1 = block.max[1];
  const [front, , bottom] = block.min;
  const [back, , top] = block.max;
  const corners = plane.type === 'v'
    ? [[plane.x, w0, bottom], [plane.x, w1, bottom], [plane.x, w1, top], [plane.x, w0, top]]
    : [[front, w0, plane.y1], [front, w1, plane.y1], [back, w1, plane.y2], [back, w0, plane.y2]];
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(corners.flat()), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
    color: CUT_COLOR,
    transparent: true,
    opacity: 0.22,
    side: THREE.DoubleSide,
    depthWrite: false,
  }));
  mesh.renderOrder = 5;
  return mesh;
}

/**
 * Trajet du fil dessiné devant une face du bloc (à la cote `w` le long du fil) : le trajet complet en
 * gris, et par-dessus les segments coupés en rouge. Rend la ligne rouge, dont on n'affiche que le
 * début pendant la lecture.
 */
function addPathOnFace(group, frames, w) {
  const fullPath = frames.map((frame) => new THREE.Vector3(frame.a.x, w, frame.a.y));
  group.add(new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(fullPath),
    new THREE.LineBasicMaterial({ color: PATH_COLOR, transparent: true, opacity: 0.6 }),
  ));
  const cutSegments = [];
  for (let i = 1; i < frames.length; i++) {
    if (!frames[i].cut) continue;
    cutSegments.push(
      new THREE.Vector3(frames[i - 1].a.x, w, frames[i - 1].a.y),
      new THREE.Vector3(frames[i].a.x, w, frames[i].a.y),
    );
  }
  const cutLine = new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints(cutSegments),
    new THREE.LineBasicMaterial({ color: CUT_COLOR }),
  );
  cutLine.renderOrder = 6;
  group.add(cutLine);
  return cutLine;
}

/**
 * Remplit `group` avec le bloc, les plans de coupe et le trajet (sur les deux faces du bloc).
 * block : résultat de placeBlock ; path : trajet de l'outil (frames, planes).
 * Rend de quoi montrer l'avancement de la coupe :
 *   lines       les lignes rouges (une par face), à tronquer avec setDrawRange ;
 *   segmentEnds pour chaque segment rouge, l'indice de l'image (frame) où il se termine.
 */
export function buildToolScene(group, block, material, path) {
  addBlock(group, block, material.color);
  for (const plane of path.planes || []) group.add(cutPlaneMesh(plane, block));

  const frames = path.frames;
  const faces = [block.min[1] - PATH_FACE_OFFSET, block.max[1] + PATH_FACE_OFFSET];
  const lines = faces.map((w) => addPathOnFace(group, frames, w));
  const segmentEnds = [];
  for (let i = 1; i < frames.length; i++) {
    if (frames[i].cut) segmentEnds.push(i);
  }
  return { lines, segmentEnds };
}
