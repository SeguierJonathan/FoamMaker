// Affichage 3D des clés d'aile : le tube (ou la clé carrée / rectangulaire), de la face gauche à la
// face droite de la pièce.
// Repère de la vue : x = X machine, y = le long du fil, z = hauteur.
import * as THREE from 'three';
import { shapeOutline } from '../cut/spars.js';

const SPAR_COLOR = '#1f2227';   // carbone
const SPAR_OPACITY = 0.8;
const SPAR_RENDER_ORDER = 7;    // dessiné après le bloc et le tracé de la coupe

/**
 * Un maillage par clé d'aile.
 * holes : path.holes (centres A et B, section). wA, wB : positions des deux faces le long du fil.
 * segments : nombre de points du contour d'une section ronde.
 * La clé reste visible à travers la pièce (pas de test de profondeur).
 */
export function sparMeshes(holes, wA, wB, segments = 40) {
  return (holes || []).map((hole) => {
    const shape = hole.shape || { kind: 'round', w: hole.d, h: hole.d };
    const outlineA = shapeOutline(hole.A, shape, 0, segments);
    const outlineB = shapeOutline(hole.B, shape, 0, segments);
    const count = outlineA.length; // points par contour
    const positions = [];
    const indices = [];
    // Sommets : le contour de la face gauche (0 … count-1), puis celui de la face droite
    // Bloc de plusieurs pièces : chaque trou porte les faces de sa pièce
    for (const [outline, w] of [[outlineA, hole.wA ?? wA], [outlineB, hole.wB ?? wB]]) {
      for (const point of outline) positions.push(point.x, w, point.y);
    }
    // Paroi : deux triangles entre chaque couple de points voisins des deux contours
    for (let k = 0; k < count; k++) {
      const a = k;
      const b = (k + 1) % count;
      indices.push(a, b, a + count, b, b + count, a + count);
    }
    // Bouts fermés pour une clé carrée ou rectangulaire (4 coins par contour)
    if (shape.kind === 'rect') {
      for (const offset of [0, count]) {
        indices.push(offset, offset + 1, offset + 2, offset, offset + 2, offset + 3);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
      color: SPAR_COLOR,
      roughness: 0.35,
      metalness: 0.4,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: SPAR_OPACITY,
      depthTest: false,
    }));
    mesh.renderOrder = SPAR_RENDER_ORDER;
    return mesh;
  });
}
