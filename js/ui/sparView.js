// Affichage 3D des clés d'aile : le tube de carbone, de la face gauche à la face droite de la pièce.
// Repère de la vue : x = X machine, y = le long du fil, z = hauteur.
import * as THREE from 'three';

/**
 * holes : path.holes (centres A et B, rayon r). wA, wB : positions des deux faces le long du fil.
 * Le tube reste visible à travers la pièce (pas de test de profondeur).
 */
export function sparMeshes(holes, wA, wB, n = 40) {
  return (holes || []).map((hl) => {
    const pos = [], idx = [];
    for (const [c, w] of [[hl.A, wA], [hl.B, wB]]) {
      for (let k = 0; k < n; k++) {
        const t = (k / n) * Math.PI * 2;
        pos.push(c.x + Math.cos(t) * hl.r, w, c.y + Math.sin(t) * hl.r);
      }
    }
    for (let k = 0; k < n; k++) {
      const a = k, b = (k + 1) % n;
      idx.push(a, b, a + n, b, b + n, a + n);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
      color: '#1f2227', roughness: 0.35, metalness: 0.4, side: THREE.DoubleSide,
      transparent: true, opacity: 0.8, depthTest: false,
    }));
    mesh.renderOrder = 7;
    return mesh;
  });
}
