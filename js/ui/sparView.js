// Affichage 3D des clés d'aile : le tube (ou la clé carrée / rectangulaire), de la face gauche à la face droite de la pièce.
// Repère de la vue : x = X machine, y = le long du fil, z = hauteur.
import * as THREE from 'three';
import { shapeOutline } from '../cut/spars.js';

/**
 * holes : path.holes (centres A et B, section). wA, wB : positions des deux faces le long du fil.
 * La clé reste visible à travers la pièce (pas de test de profondeur).
 */
export function sparMeshes(holes, wA, wB, n = 40) {
  return (holes || []).map((hl) => {
    const sh = hl.shape || { kind: 'round', w: hl.d, h: hl.d };
    const oA = shapeOutline(hl.A, sh, 0, n), oB = shapeOutline(hl.B, sh, 0, n);
    const m = oA.length, pos = [], idx = [];
    for (const [o, w] of [[oA, wA], [oB, wB]]) for (const p of o) pos.push(p.x, w, p.y);
    for (let k = 0; k < m; k++) {
      const a = k, b = (k + 1) % m;
      idx.push(a, b, a + m, b, b + m, a + m);
    }
    if (sh.kind === 'rect') for (const off of [0, m]) idx.push(off, off + 1, off + 2, off, off + 2, off + 3); // bouts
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
